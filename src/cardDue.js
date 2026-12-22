// Credit-card due warning: shown on both dashboards and sent as a push
// notification by api/check-budget-alerts.js. No imports on purpose, so the
// serverless function can use the same rule as the app.
//
// Settings live on the coin_plan row: card_statement_day (10), card_due_day
// (25), card_warn_days (3). card_due_day left empty switches it all off.

const pad = n => String(n).padStart(2, '0')
const iso = (y, m, d) => `${y}-${pad(m)}-${pad(d)}` // m is 1-12
const daysInMonth = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate()
const clampDay = (y, m, d) => Math.min(d, daysInMonth(y, m))
const dayDiff = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000)
const prevMonth = (y, m) => (m === 1 ? [y - 1, 12] : [y, m - 1])
const nextMonth = (y, m) => (m === 12 ? [y + 1, 1] : [y, m + 1])

export function cardSettings(plan) {
  const due = Number(plan?.card_due_day)
  if (!(due >= 1 && due <= 31)) return null
  const statement = Number(plan?.card_statement_day) || 10
  const warn = plan?.card_warn_days == null || plan?.card_warn_days === '' ? 3 : Number(plan.card_warn_days)
  return { due, statement, warn }
}

// The next due date on or after `today`, and the statement cycle it pays for:
// from the day after the previous statement up to this month's statement day.
export function nextCardDue(plan, today) {
  const s = cardSettings(plan)
  if (!s) return null
  let [y, m] = today.slice(0, 7).split('-').map(Number)
  let dueDate = iso(y, m, clampDay(y, m, s.due))
  if (dueDate < today) { [y, m] = nextMonth(y, m); dueDate = iso(y, m, clampDay(y, m, s.due)) }
  // the statement that is paid on this due date: same month if it closes
  // before the due day (10th → 25th), otherwise the month before
  let [sy, sm] = s.statement < s.due ? [y, m] : prevMonth(y, m)
  const cycleTo = iso(sy, sm, clampDay(sy, sm, s.statement))
  const [py, pm] = prevMonth(sy, sm)
  const prevStatement = iso(py, pm, clampDay(py, pm, s.statement))
  const from = new Date(Date.parse(prevStatement + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10)
  return { dueDate, daysLeft: dayDiff(today, dueDate), cycleFrom: from, cycleTo, warnDays: s.warn }
}

// Card spending logged in Coin for that cycle: the bill estimate. Statement
// lines that are not logged (fees, interest) are not in it.
export function cardCycleTotal(txns, from, to) {
  let total = 0
  for (const t of txns || []) {
    if (!t.is_credit_card || t.date < from || t.date > to) continue
    total += (t.type === 'income' ? -1 : 1) * Number(t.amount)
  }
  return Math.round(total * 100) / 100
}

// What the dashboards show: null outside the warning window.
export function cardDueWarning(plan, txns, today) {
  const d = nextCardDue(plan, today)
  if (!d || d.daysLeft > d.warnDays) return null
  return { ...d, amount: cardCycleTotal(txns, d.cycleFrom, d.cycleTo) }
}

export function cardDueText(w) {
  const when = w.daysLeft === 0 ? 'today' : w.daysLeft === 1 ? 'tomorrow' : `in ${w.daysLeft} days`
  const [y, m, d] = w.dueDate.split('-')
  return {
    title: `Card bill due ${when} (${d}/${m}/${y.slice(2)})`,
    amount: w.amount,
    sub: `Card spending ${w.cycleFrom.slice(8)}/${w.cycleFrom.slice(5, 7)}–${w.cycleTo.slice(8)}/${w.cycleTo.slice(5, 7)} · top up the autopay account`,
  }
}
