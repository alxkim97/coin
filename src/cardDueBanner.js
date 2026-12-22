// The card-due warning strip at the top of both dashboards (rule in cardDue.js).
import { formatMoney, escapeHtml, todayISO } from './helpers.js'
import { icon } from './icons.js'
import { cardDueWarning, cardDueText } from './cardDue.js'

export function cardDueBannerHtml(plan, txns, today = todayISO()) {
  const w = cardDueWarning(plan, txns, today)
  if (!w) return ''
  const t = cardDueText(w)
  return `
    <div class="card-due-banner ${w.daysLeft <= 1 ? 'urgent' : ''}" role="alert">
      <div class="card-due-icon">${icon('creditCard', 20)}</div>
      <div class="card-due-main">
        <div class="card-due-title">${icon('alert', 13)} ${escapeHtml(t.title)}</div>
        <div class="card-due-sub">${escapeHtml(t.sub)}</div>
      </div>
      <div class="card-due-amt">${t.amount > 0 ? formatMoney(t.amount) : '—'}</div>
    </div>`
}
