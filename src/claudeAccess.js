import { fetchDelegates, addDelegate, updateDelegate, removeDelegate, fetchDelegateLog, markDelegateLogUndone, addTransaction, updateTransaction, deleteTransaction } from './supabase.js'
import { escapeHtml, formatMoney, formatDateDMY, toast, confirmDialog, localISO } from './helpers.js'
import { updateInbox, unlinkInboxTxn } from './inbox.js'
import { isInboxPath } from './supabase.js'

// Settings → Claude access (phone and desktop share this). Claude works
// through its own helper Coin account; the database policies (see
// SUPABASE-SETUP.md 2026-10-10) enforce what this card switches on:
//   Suggest        — read transactions, propose adds/edits/deletes
//   Direct editing — write transactions until edit_until, then refused
// Every direct change lands in coin_delegate_log via a trigger, listed here
// with Undo. Claude inbox (2026-12-02): "Can read the inbox" lets it see the
// images on the Dashboard; a logged one is an ordinary insert here (marked
// "from inbox"), and marking one done without logging is an 'inbox' entry.
const FIELDS = ['type', 'amount', 'date', 'category', 'subcategory', 'notes', 'budget_type', 'is_credit_card', 'is_shopee', 'tags', 'receipt_path']
const pick = row => Object.fromEntries(FIELDS.filter(f => row && f in row).map(f => [f, row[f]]))

export function isEditWindowOpen(d) {
  return !!d?.edit_until && new Date(d.edit_until) > new Date()
}

export function formatUntil(iso) {
  const d = new Date(iso)
  const time = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
  return d.toDateString() === new Date().toDateString() ? time : `${formatDateDMY(localISO(d))} ${time}`
}

function describe(entry) {
  if (entry.action === 'inbox') {
    const note = entry.after?.claude_note
    return `Marked an inbox image done without logging${note ? ` <span class="ca-dim">— ${escapeHtml(note)}</span>` : ''}`
  }
  const row = entry.after || entry.before || {}
  const what = `${escapeHtml(row.category || '')}${row.subcategory ? ' · ' + escapeHtml(row.subcategory) : ''} ${formatMoney(row.amount)}`
  const verb = entry.action === 'insert' ? 'Added' : entry.action === 'update' ? 'Edited' : 'Deleted'
  const fromInbox = entry.action === 'insert' && isInboxPath(row.receipt_path) ? ' <span class="ca-dim">· from inbox</span>' : ''
  return `${verb} ${what}${row.date ? ` <span class="ca-dim">(${formatDateDMY(row.date)})</span>` : ''}${fromInbox}`
}

async function undoEntry(entry) {
  if (entry.action === 'inbox') await updateInbox(entry.txn_id, { status: 'waiting', done_at: null })
  else if (entry.action === 'insert') {
    await deleteTransaction(entry.txn_id)
    // its image goes back to the inbox as waiting (the file itself is kept)
    await unlinkInboxTxn(entry.after?.receipt_path, entry.txn_id).catch(() => {})
  }
  else if (entry.action === 'update') await updateTransaction(entry.txn_id, pick(entry.before))
  else await addTransaction(pick(entry.before))
  await markDelegateLogUndone(entry.id)
}

const LOG_PAGE_SIZE = 10
let logPage = 0

export async function renderClaudeAccess(el, { onChanged }) {
  el.innerHTML = '<div class="ca-dim">Loading…</div>'
  let delegates, log
  try {
    ;[delegates, log] = await Promise.all([fetchDelegates(), fetchDelegateLog(300)])
  } catch {
    el.innerHTML = `<div class="ca-dim">Not set up yet — run the "Claude access" SQL from SUPABASE-SETUP.md in Supabase first.</div>`
    return
  }
  const rerender = () => renderClaudeAccess(el, { onChanged })
  const d = delegates[0]

  if (!d) {
    el.innerHTML = `
      <div class="ca-text">Let Claude help log and fix transactions through its <strong>own</strong> Coin account — never your login. You choose whether it can only suggest (you approve each one) or edit directly for a set time.</div>
      <ol class="ca-steps">
        <li>Sign out, tap <em>Create one</em>, and make a helper account — e.g. <span class="mono">you+claude@gmail.com</span>.</li>
        <li>Sign back in as yourself and enter that email below.</li>
        <li>On your PC, run <span class="mono">node scripts/save-session.js</span> yourself and sign in as the helper.</li>
      </ol>
      <div class="ca-row"><input type="email" id="caEmail" placeholder="helper account email" /><button class="btn secondary ca-btn" id="caConnect">Connect</button></div>
    `
    el.querySelector('#caConnect').onclick = async (e) => {
      const email = el.querySelector('#caEmail').value.trim()
      if (!email.includes('@')) { toast('Enter the helper account email'); return }
      e.currentTarget.disabled = true
      try { await addDelegate(email); toast('Helper connected — it can suggest now'); await onChanged?.(); if (el.isConnected) rerender() } catch (err) { toast(err.message || 'Failed to connect'); e.currentTarget.disabled = false }
    }
    return
  }

  const open = isEditWindowOpen(d)
  const pageCount = Math.max(1, Math.ceil(log.length / LOG_PAGE_SIZE))
  logPage = Math.min(logPage, pageCount - 1)
  const pageRows = log.slice(logPage * LOG_PAGE_SIZE, (logPage + 1) * LOG_PAGE_SIZE)
  el.innerHTML = `
    <div class="ca-head"><div><div class="ca-label">Helper account</div><div class="ca-strong">${escapeHtml(d.delegate_email)}</div></div>
      <button class="btn danger ca-btn" id="caRemove">Disconnect</button></div>

    <label class="checkbox-row ca-check"><input type="checkbox" id="caSuggest" ${d.can_suggest ? 'checked' : ''} />
      <span>Can read transactions and suggest changes <span class="ca-dim">— nothing changes until you Accept on the Dashboard</span></span></label>
    <label class="checkbox-row ca-check"><input type="checkbox" id="caInbox" ${d.can_read_inbox ? 'checked' : ''} ${'can_read_inbox' in d ? '' : 'disabled'} />
      <span>Can read the inbox <span class="ca-dim">— ${'can_read_inbox' in d ? 'the images you add on the Dashboard, to log them' : 'run the 2026-12-02 "Claude inbox" SQL first'}</span></span></label>

    <div class="ca-label" style="margin-top:14px">Direct editing</div>
    ${open
      ? `<div class="ca-status on">On until <strong>${formatUntil(d.edit_until)}</strong>${d.edit_note ? ` — ${escapeHtml(d.edit_note)}` : ''}</div>
         <div class="ca-row"><button class="btn secondary ca-btn" id="caStop">Stop now</button></div>`
      : `<div class="ca-status">Off — Claude can only suggest.</div>
         <input type="text" id="caNote" placeholder="What for? e.g. September KBank statement (optional)" />
         <div class="ca-row">
           <button class="btn secondary ca-btn" data-window="1h">1 hour</button>
           <button class="btn secondary ca-btn" data-window="today">Rest of today</button>
           <button class="btn secondary ca-btn" data-window="24h">24 hours</button>
         </div>`}

    <div class="ca-label" style="margin-top:16px">Claude activity</div>
    ${log.length ? `<div class="ca-log">${pageRows.map(entry => `
      <div class="ca-log-row">
        <div class="ca-log-main"><div>${describe(entry)}</div><div class="ca-dim">${new Date(entry.created_at).toLocaleString('en-GB', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}</div></div>
        ${entry.undone_at ? '<span class="ca-dim">Undone</span>' : `<button class="btn secondary ca-btn ca-undo" data-id="${entry.id}">Undo</button>`}
      </div>`).join('')}</div>
      ${pageCount > 1 ? `<div class="ca-pager">
        <button class="btn secondary ca-btn" id="caNewer" ${logPage === 0 ? 'disabled' : ''}>Newer</button>
        <span class="ca-dim">Page ${logPage + 1} of ${pageCount}</span>
        <button class="btn secondary ca-btn" id="caOlder" ${logPage >= pageCount - 1 ? 'disabled' : ''}>Older</button>
      </div>` : ''}` : '<div class="ca-dim">No direct changes yet.</div>'}
  `

  el.querySelector('#caNewer')?.addEventListener('click', () => { logPage--; rerender() })
  el.querySelector('#caOlder')?.addEventListener('click', () => { logPage++; rerender() })

  el.querySelector('#caRemove').onclick = async () => {
    if (!(await confirmDialog(`Disconnect ${d.delegate_email}? It loses all access immediately. Its activity log stays here.`, 'Disconnect', true))) return
    try { await removeDelegate(d.delegate_id); toast('Helper disconnected'); await onChanged?.(); if (el.isConnected) rerender() } catch (err) { toast(err.message || 'Failed') }
  }
  el.querySelector('#caSuggest').onchange = async (e) => {
    try { await updateDelegate(d.delegate_id, { can_suggest: e.target.checked }); toast(e.target.checked ? 'Suggestions on' : 'Suggestions off'); await onChanged?.() } catch (err) { toast(err.message || 'Failed'); rerender() }
  }
  el.querySelector('#caInbox').onchange = async (e) => {
    try { await updateDelegate(d.delegate_id, { can_read_inbox: e.target.checked }); toast(e.target.checked ? 'Claude can read the inbox' : 'Inbox hidden from Claude'); await onChanged?.() } catch (err) { toast(err.message || 'Failed'); rerender() }
  }
  el.querySelector('#caStop')?.addEventListener('click', async () => {
    try { await updateDelegate(d.delegate_id, { edit_until: null, edit_note: null }); toast('Direct editing stopped'); await onChanged?.(); if (el.isConnected) rerender() } catch (err) { toast(err.message || 'Failed') }
  })
  el.querySelectorAll('[data-window]').forEach(btn => {
    btn.onclick = async () => {
      const now = new Date()
      const until = btn.dataset.window === '1h' ? new Date(now.getTime() + 60 * 60 * 1000)
        : btn.dataset.window === '24h' ? new Date(now.getTime() + 24 * 60 * 60 * 1000)
        : new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59)
      const note = el.querySelector('#caNote')?.value.trim() || null
      if (!(await confirmDialog(`Let Claude add, edit and delete transactions until ${formatUntil(until.toISOString())}? Every change is logged here with Undo.`, 'Allow'))) return
      try { await updateDelegate(d.delegate_id, { edit_until: until.toISOString(), edit_note: note }); toast('Direct editing on'); await onChanged?.(); if (el.isConnected) rerender() } catch (err) { toast(err.message || 'Failed') }
    }
  })
  el.querySelectorAll('.ca-undo').forEach(btn => {
    btn.onclick = async () => {
      const entry = log.find(x => x.id === btn.dataset.id)
      btn.disabled = true
      try { await undoEntry(entry); toast('Undone'); await onChanged?.(); if (el.isConnected) rerender() } catch (err) { btn.disabled = false; toast(err.message || 'Undo failed — the transaction may have changed since') }
    }
  })
}
