import { addTransaction, updateTransaction, deleteTransaction, deleteSuggestion } from './supabase.js'
import { categoryBudgetType } from './categories.js'
import { escapeHtml, formatMoney, formatDateDMY, toast } from './helpers.js'
import { icon, categoryIcon } from './icons.js'
import { openReceiptViewer } from './receiptViewer.js'
import { linkInboxTxn, releaseInboxItem } from './inbox.js'

// Suggestions come from Claude's helper account (scripts/coin-claude.js) and
// never change anything until Accept, which runs through YOUR session.
// action 'add' proposes a new transaction; 'edit' carries the full proposed
// values for target_id; 'delete' proposes removing target_id.
// A suggestion made from a Claude inbox image carries receipt_path + inbox_id:
// Accept attaches the image as the receipt and marks the item logged,
// Decline puts the image back in the inbox as waiting.
const FIELDS = ['type', 'amount', 'date', 'category', 'subcategory', 'notes', 'is_credit_card', 'is_shopee']

function proposedRow(s) {
  return {
    type: s.type,
    amount: s.amount,
    date: s.date,
    category: s.category,
    subcategory: s.subcategory || null,
    notes: s.notes || null,
    budget_type: s.type === 'expense' ? categoryBudgetType(s.category) : null,
    is_credit_card: s.is_credit_card || false,
    is_shopee: s.is_shopee || false,
    ...(s.tags ? { tags: s.tags } : {}),
    ...(s.receipt_path ? { receipt_path: s.receipt_path } : {}),
  }
}

const LABELS = { type: 'type', amount: 'amount', date: 'date', category: 'category', subcategory: 'vendor', notes: 'note', is_credit_card: 'credit card', is_shopee: 'Shopee' }
function show(field, v) {
  if (field === 'amount') return formatMoney(v)
  if (field === 'date') return formatDateDMY(v)
  if (typeof v === 'boolean') return v ? 'yes' : 'no'
  return v == null || v === '' ? '—' : String(v)
}

// "amount ฿39 → ฿45 · category Food → Groceries"
function editSummary(s, target) {
  if (!target) return 'Transaction no longer exists'
  // compare normalized: '' and null are the same "empty", null flags are false
  const norm = (f, v) => f === 'amount' ? Number(v) : f.startsWith('is_') ? !!v : (v ?? '') === '' ? null : v
  const changes = FIELDS.filter(f => norm(f, target[f]) !== norm(f, s[f])).map(f => `${LABELS[f]} ${escapeHtml(show(f, target[f]))} → ${escapeHtml(show(f, s[f]))}`)
  return changes.length ? changes.join(' · ') : 'No changes'
}

export function suggestionRowsHtml(suggestions, txns, iconSize = 18, btnIconSize = 15) {
  if (!suggestions?.length) return '<div class="empty-state">No suggestions right now.</div>'
  const byId = new Map((txns || []).map(t => [t.id, t]))
  return suggestions.map(s => {
    const action = s.action || 'add'
    const target = s.target_id ? byId.get(s.target_id) : null
    // edit/delete cards show the entry as it is now; the change line below says what would differ
    const shown = action !== 'add' && target ? target : s
    const badge = action === 'edit' ? '<span class="suggestion-kind edit">Edit</span>' : action === 'delete' ? '<span class="suggestion-kind delete">Delete</span>' : ''
    return `
    <div class="suggestion-row">
      <div class="suggestion-icon">${categoryIcon(shown.category, iconSize)}</div>
      <div class="suggestion-main">
        <div class="suggestion-top">
          <span class="suggestion-cat">${badge}${escapeHtml(shown.category)}${shown.subcategory ? ' · ' + escapeHtml(shown.subcategory) : ''}</span>
          <span class="suggestion-amt ${shown.type}">${shown.type === 'income' ? '+' : '−'}${formatMoney(shown.amount)}</span>
        </div>
        <div class="suggestion-date">${formatDateDMY(shown.date)}${shown.notes ? ' · ' + escapeHtml(shown.notes) : ''}</div>
        ${action === 'edit' ? `<div class="suggestion-change">${editSummary(s, target)}</div>` : ''}
        ${s.source_note ? `<div class="suggestion-source">${escapeHtml(s.source_note)}</div>` : ''}
        ${s.receipt_path ? `<button type="button" class="suggestion-image" data-path="${escapeHtml(s.receipt_path)}">${icon('paperclip', 12)} View image</button>` : ''}
      </div>
      <div class="suggestion-actions">
        <button class="suggestion-decline" data-id="${s.id}" aria-label="Decline">${icon('x', btnIconSize)}</button>
        <button class="suggestion-accept" data-id="${s.id}" aria-label="Accept">${icon('check', btnIconSize)}</button>
      </div>
    </div>`
  }).join('')
}

async function accept(s) {
  const action = s.action || 'add'
  if (action === 'edit') await updateTransaction(s.target_id, proposedRow(s))
  else if (action === 'delete') await deleteTransaction(s.target_id)
  else {
    const txn = await addTransaction(proposedRow(s))
    // the transaction is saved; a failed link only leaves the image "Suggested"
    if (s.inbox_id) await linkInboxTxn({ id: s.inbox_id }, txn.id).catch(e => console.warn('Inbox not marked logged:', e))
  }
  await deleteSuggestion(s.id)
  return action === 'edit' ? 'Updated' : action === 'delete' ? 'Deleted' : 'Added'
}

export function wireSuggestionActions(root, { suggestions, onSuggestionsChanged }) {
  root.querySelectorAll('.suggestion-image').forEach(btn => {
    btn.addEventListener('click', e => { e.stopPropagation(); openReceiptViewer({ path: btn.dataset.path }) })
  })
  root.querySelectorAll('.suggestion-accept').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation()
      const s = (suggestions || []).find(x => x.id === btn.dataset.id)
      if (!s) return
      btn.disabled = true
      try {
        toast(await accept(s))
        await onSuggestionsChanged()
      } catch (err) {
        btn.disabled = false
        toast(err.message || 'Failed to accept suggestion')
      }
    })
  })
  root.querySelectorAll('.suggestion-decline').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation()
      btn.disabled = true
      try {
        await deleteSuggestion(btn.dataset.id)
        const s = (suggestions || []).find(x => x.id === btn.dataset.id)
        if (s?.inbox_id) await releaseInboxItem(s.inbox_id).catch(() => {})
        toast(s?.inbox_id ? 'Declined — the image is back in the inbox' : 'Declined')
        await onSuggestionsChanged()
      } catch (err) {
        btn.disabled = false
        toast(err.message || 'Failed to decline suggestion')
      }
    })
  })
}
