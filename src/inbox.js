// Claude inbox ("snap to log"): slips, receipts and bank screens added on the
// phone or PC wait here until Claude logs them through its helper account
// (scripts/coin-claude.js inbox / log / done). SQL: SUPABASE-SETUP.md
// 2026-12-02. Files live in the private receipts bucket at
// <user_id>/inbox/<uuid>.jpg, so a logged transaction's receipt_path is the
// same file — nothing is copied. One coin_inbox row per image.
import { supa, isInboxPath } from './supabase.js'
import { openReceiptViewer } from './receiptViewer.js'
import { escapeHtml, toast, confirmDialog, formatMoney, formatDateDMY } from './helpers.js'
import { icon, categoryIcon } from './icons.js'
import { isDesktopView } from './platform.js'

const BUCKET = 'receipts'
const MAX_EDGE = 2400 // bigger than NutriLog's 1600 px so small print on slips stays readable
const QUALITY = 0.85
const DONE_SHOWN_DAYS = 7
const NOT_SET_UP = new Set(['42P01', 'PGRST205', '42703'])

export const STATUS_LABEL = { waiting: 'Waiting', suggested: 'Suggested', done: 'Logged' }

async function userId() {
  const { data } = await supa.auth.getSession()
  const id = data.session?.user?.id
  if (!id) throw new Error('Signed out — please sign in again')
  return id
}

/* ── data ── */

// Waiting + suggested items, plus logged ones from the last 7 days, newest
// first, each with a signed URL. null = the SQL hasn't been run yet.
export async function fetchInbox() {
  const uid = await userId()
  const since = new Date(Date.now() - DONE_SHOWN_DAYS * 86400000).toISOString()
  const { data, error } = await supa.from('coin_inbox').select('*').eq('user_id', uid)
    .or(`status.neq.done,done_at.gt.${since}`).order('created_at', { ascending: false })
  if (error) {
    if (NOT_SET_UP.has(error.code)) return null
    throw error
  }
  if (!data.length) return []
  const { data: urls } = await supa.storage.from(BUCKET).createSignedUrls(data.map(i => i.path), 3600)
  const byPath = new Map((urls || []).map(u => [u.path, u.signedUrl]))
  return data.map(i => ({ ...i, url: byPath.get(i.path) || null }))
}

export async function updateInbox(id, patch) {
  const { error } = await supa.from('coin_inbox').update(patch).eq('id', id)
  if (error) throw error
}

async function inboxByPath(path) {
  const { data, error } = await supa.from('coin_inbox').select('*').eq('path', path).maybeSingle()
  if (error) throw error
  return data
}

// A transaction was logged from this image (your own Accept or "Log it myself").
export async function linkInboxTxn({ id, path }, txnId) {
  const item = id
    ? (await supa.from('coin_inbox').select('*').eq('id', id).maybeSingle()).data
    : await inboxByPath(path)
  if (!item) return
  const txn_ids = [...new Set([...(item.txn_ids || []), txnId])]
  await updateInbox(item.id, { txn_ids, status: 'done', done_at: item.done_at || new Date().toISOString() })
}

// The transaction made from this image is gone again (Undo) — back to waiting
// once nothing logged from it is left.
export async function unlinkInboxTxn(path, txnId) {
  if (!isInboxPath(path)) return
  const item = await inboxByPath(path)
  if (!item) return
  const txn_ids = (item.txn_ids || []).filter(x => x !== txnId)
  await updateInbox(item.id, txn_ids.length ? { txn_ids } : { txn_ids, status: 'waiting', done_at: null })
}

// A declined suggestion puts its image back in the queue, unless something
// was already logged from it.
export async function releaseInboxItem(id) {
  const { data: item } = await supa.from('coin_inbox').select('*').eq('id', id).maybeSingle()
  if (!item || item.status !== 'suggested') return
  const { data: others } = await supa.from('coin_suggestions').select('id').eq('inbox_id', id)
  if (others?.length) return // another suggestion from the same image is still open
  await updateInbox(id, (item.txn_ids || []).length ? { status: 'done' } : { status: 'waiting', claude_note: null })
}

// The file stays if a transaction still uses it as its receipt.
export async function deleteInboxItem(item, txns) {
  const inUse = (txns || []).some(t => t.receipt_path === item.path)
  if (!inUse) {
    const { error } = await supa.storage.from(BUCKET).remove([item.path])
    if (error) throw error
  }
  const { error } = await supa.from('coin_inbox').delete().eq('id', item.id)
  if (error) throw error
}

/* ── shrinking + uploading ── */

function loadImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => resolve({ img, url })
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error(`Can't read ${file.name || 'that image'}`)) }
    img.src = url
  })
}

// JPEG, long edge ≤ 2400 px. Drawing to a canvas drops all metadata (GPS
// included); browsers apply the EXIF rotation when drawing, so it's upright.
async function compressImage(file) {
  const { img, url } = await loadImage(file)
  try {
    const scale = Math.min(1, MAX_EDGE / Math.max(img.naturalWidth, img.naturalHeight))
    const w = Math.max(1, Math.round(img.naturalWidth * scale))
    const h = Math.max(1, Math.round(img.naturalHeight * scale))
    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#fff' // transparent PNG screenshots would otherwise turn black
    ctx.fillRect(0, 0, w, h)
    ctx.drawImage(img, 0, 0, w, h)
    const blob = await new Promise(r => canvas.toBlob(r, 'image/jpeg', QUALITY))
    if (!blob) throw new Error('Could not compress the image')
    return blob
  } finally {
    URL.revokeObjectURL(url)
  }
}

async function uploadOne(file) {
  const uid = await userId()
  const id = crypto.randomUUID()
  const path = `${uid}/inbox/${id}.jpg`
  const blob = await compressImage(file)
  const { error: upErr } = await supa.storage.from(BUCKET).upload(path, blob, { contentType: 'image/jpeg', upsert: false })
  if (upErr) throw upErr
  const { error } = await supa.from('coin_inbox').insert({ id, user_id: uid, path })
  if (error) {
    await supa.storage.from(BUCKET).remove([path]).catch(() => {})
    throw error
  }
}

let uploading = false
export async function uploadInboxFiles(files, onChanged) {
  const images = [...files].filter(f => f.type.startsWith('image/'))
  if (!images.length) { toast('Only images can go in the inbox'); return }
  if (uploading) { toast('Still sending the last images…'); return }
  uploading = true
  let done = 0
  const failed = []
  toast(images.length === 1 ? 'Sending to Claude…' : `Sending ${images.length} images…`)
  try {
    for (const f of images) {
      try { await uploadOne(f); done++ } catch (e) { console.warn('Inbox upload failed:', e); failed.push(e) }
    }
  } finally {
    uploading = false
  }
  if (!done) { toast(setupHint(failed[0])); return }
  toast(failed.length ? `Sent ${done}, ${failed.length} failed` : done === 1 ? 'In the inbox for Claude' : `${done} images in the inbox for Claude`)
  await onChanged?.()
}

function setupHint(e) {
  const msg = String(e?.message || e || '')
  if (/coin_inbox|does not exist|schema cache/i.test(msg)) return "Claude inbox isn't set up yet — run the 2026-12-02 SQL"
  return msg || 'Upload failed'
}

/* ── Dashboard card (phone + desktop) ── */

const whenLabel = iso => {
  const d = new Date(iso)
  const time = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
  return d.toDateString() === new Date().toDateString() ? `Today ${time}` : `${d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })} ${time}`
}

export function inboxWaitingCount(items) {
  return (items || []).filter(i => i.status === 'waiting').length
}

export function inboxBodyHtml(items) {
  if (items === null) return `<div class="inbox-hint">Not set up yet — run the 2026-12-02 "Claude inbox" SQL from SUPABASE-SETUP.md.</div>`
  const desk = isDesktopView()
  return `
    <div class="inbox-body">
      ${items.length ? `
        <div class="inbox-strip">
          ${items.map(i => `
            <button class="inbox-tile ${i.status}" type="button" data-inbox-id="${i.id}" aria-label="${STATUS_LABEL[i.status]} image from ${escapeHtml(whenLabel(i.created_at))}">
              ${i.url ? `<img src="${escapeHtml(i.url)}" alt="" loading="lazy" />` : `<span class="inbox-missing">${icon('camera', 20)}</span>`}
              <span class="inbox-chip ${i.status}">${STATUS_LABEL[i.status]}</span>
              ${i.claude_note && i.status === 'waiting' ? `<span class="inbox-flag" title="Claude left a note">${icon('info', 12)}</span>` : ''}
            </button>`).join('')}
        </div>`
      : `<div class="inbox-hint">Snap a slip, a receipt or a bank screen — Claude logs it and keeps the image as the receipt.</div>`}
      <div class="inbox-actions">
        <button class="btn secondary inbox-add" type="button">${icon('camera', 16)} Add images</button>
        ${desk ? `<span class="inbox-tip">or drop / paste (Ctrl+V) here</span>` : ''}
      </div>
    </div>`
}

let pasteState = null // { onChanged } for the inbox card currently on screen
let pasteInstalled = false
function installPaste() {
  if (pasteInstalled) return
  pasteInstalled = true
  document.addEventListener('paste', e => {
    if (!pasteState || !document.querySelector('[data-widget="inbox"]')) return
    const el = document.activeElement
    if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) return
    const files = [...(e.clipboardData?.files || [])].filter(f => f.type.startsWith('image/'))
    if (!files.length) return
    e.preventDefault()
    uploadInboxFiles(files, pasteState.onChanged)
  })
}

export function wireInbox(root, { items, txns, onChanged, onLogMyself }) {
  const card = root.querySelector('[data-widget="inbox"]')
  if (!card || items === null) return
  card.querySelector('.inbox-add')?.addEventListener('click', e => {
    e.stopPropagation()
    pickFiles(files => uploadInboxFiles(files, onChanged))
  })
  card.querySelectorAll('.inbox-tile').forEach(tile => {
    tile.onclick = e => {
      e.stopPropagation()
      const item = items.find(i => i.id === tile.dataset.inboxId)
      if (item) openInboxSheet(item, { txns, onChanged, onLogMyself })
    }
  })
  if (isDesktopView()) {
    pasteState = { onChanged }
    installPaste()
    card.addEventListener('dragover', e => {
      if (![...(e.dataTransfer?.types || [])].includes('Files')) return
      e.preventDefault()
      card.classList.add('inbox-drop')
    })
    card.addEventListener('dragleave', e => { if (!card.contains(e.relatedTarget)) card.classList.remove('inbox-drop') })
    card.addEventListener('drop', e => {
      if (!e.dataTransfer?.files?.length) return
      e.preventDefault()
      card.classList.remove('inbox-drop')
      uploadInboxFiles(e.dataTransfer.files, onChanged)
    })
  }
}

function pickFiles(onPick) {
  const input = document.createElement('input')
  input.type = 'file'
  input.accept = 'image/*'
  input.multiple = true
  input.style.display = 'none'
  document.body.appendChild(input)
  input.onchange = () => {
    const files = [...(input.files || [])]
    input.remove()
    if (files.length) onPick(files)
  }
  input.click() // iPhone offers Take Photo / Photo Library / Choose File
}

/* ── one item ── */

function openInboxSheet(item, { txns, onChanged, onLogMyself }) {
  const byId = new Map((txns || []).map(t => [t.id, t]))
  const linked = (item.txn_ids || []).map(id => byId.get(id)).filter(Boolean)
  const gone = (item.txn_ids || []).length - linked.length

  const overlay = document.createElement('div')
  overlay.className = 'confirm-overlay'
  overlay.innerHTML = `
    <div class="confirm-box inbox-sheet" role="dialog" aria-modal="true" aria-label="Inbox image">
      <div class="inbox-sheet-head">
        <span class="inbox-chip ${item.status}">${STATUS_LABEL[item.status]}</span>
        <span class="inbox-dim">Added ${escapeHtml(whenLabel(item.created_at))}</span>
        <button type="button" class="inbox-close" id="ibClose" aria-label="Close">${icon('x', 18)}</button>
      </div>
      ${item.url ? `<button type="button" class="inbox-full" id="ibZoom" title="Tap to zoom"><img src="${escapeHtml(item.url)}" alt="Inbox image" /></button>` : ''}
      ${item.claude_note ? `<div class="inbox-claude">${icon('chat', 14)}<span><strong>Claude:</strong> ${escapeHtml(item.claude_note)}</span></div>` : ''}
      ${item.status === 'suggested' ? `<div class="inbox-dim inbox-line">Claude made a suggestion from this — Accept or Decline it under Suggestions.</div>` : ''}
      ${linked.length || gone ? `
        <div class="inbox-label">Logged as</div>
        <div class="inbox-linked">
          ${linked.map(t => `
            <div class="inbox-txn">${categoryIcon(t.category, 15)}<span class="inbox-txn-main">${escapeHtml(t.category)}${t.subcategory ? ' · ' + escapeHtml(t.subcategory) : ''} <span class="inbox-dim">${formatDateDMY(t.date)}</span></span><span class="inbox-txn-amt ${t.type}">${t.type === 'income' ? '+' : '−'}${formatMoney(t.amount)}</span></div>`).join('')}
          ${gone ? `<div class="inbox-dim">${gone} since deleted</div>` : ''}
        </div>` : ''}
      <div class="inbox-label">${item.claude_note && item.status === 'waiting' ? 'Reply to Claude' : 'Note for Claude'} <span class="inbox-dim">optional</span></div>
      <input type="text" id="ibNote" value="${escapeHtml(item.note || '')}" placeholder="${item.claude_note && item.status === 'waiting' ? 'e.g. ฿285, Tops Market' : 'e.g. lunch with Chet, I paid half'}" />
      <div class="inbox-sheet-actions">
        <button class="btn" id="ibLog" type="button">${icon('plus', 16)} ${linked.length ? 'Log another from it' : 'Log it myself'}</button>
        ${item.status !== 'done' ? `<button class="btn secondary" id="ibDone" type="button">${icon('check', 16)} Mark done</button>` : ''}
        <button class="btn secondary inbox-danger" id="ibDelete" type="button">${icon('trash', 16)} Delete</button>
      </div>
    </div>`
  document.body.appendChild(overlay)

  const noteEl = overlay.querySelector('#ibNote')
  // the note saves on close, so it's never lost to a stray tap
  const saveNote = async () => {
    const note = noteEl.value.trim() || null
    if (note === (item.note || null)) return false
    try { await updateInbox(item.id, { note }); return true } catch (e) { toast(e.message || "Couldn't save the note"); return false }
  }
  const close = async () => {
    overlay.remove()
    if (await saveNote()) { toast('Note saved'); onChanged?.() }
  }
  overlay.onclick = e => { if (e.target === overlay) close() }
  overlay.querySelector('#ibClose').onclick = close
  overlay.querySelector('#ibZoom')?.addEventListener('click', () => openReceiptViewer({ url: item.url, path: item.path }))
  overlay.querySelector('#ibLog').onclick = async () => {
    const noteChanged = await saveNote()
    overlay.remove()
    onLogMyself?.({ ...item, note: noteEl.value.trim() || null }, noteChanged)
  }
  overlay.querySelector('#ibDone')?.addEventListener('click', async () => {
    overlay.remove()
    await saveNote()
    try { await updateInbox(item.id, { status: 'done', done_at: new Date().toISOString() }); toast('Marked done'); onChanged?.() } catch (e) { toast(e.message || 'Failed') }
  })
  overlay.querySelector('#ibDelete').onclick = async () => {
    const used = linked.length ? ' The transactions logged from it keep it as their receipt.' : ''
    if (!(await confirmDialog(`Delete this image from the inbox?${used}`, 'Delete', true))) return
    overlay.remove()
    try { await deleteInboxItem(item, txns); toast('Deleted'); onChanged?.() } catch (e) { toast(e.message || 'Failed to delete') }
  }
}
