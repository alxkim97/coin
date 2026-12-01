// Pure plan maths for the desktop Plan page and the phone "Plan this month"
// card. No network, no DOM. The plan is built from what's already in Coin:
//   income     coin_plan.monthly_income
//   living     the Budget limits (categories that take a limit)
//   bills      active Bills / auto repeats (coin_recurring, expense only)
//   events     Projection events; tag 'reno' = part of the reno cap,
//              tag 'invest' = money moved into investments (stays yours)
// Bills in the Investment category move cash into investments, like 'invest'
// events. Everything else that goes out is spent.
import { EXPENSE_CATEGORIES, UNLIMITED_TYPES, categoryBudgetType } from './categories.js'
import { advanceDate, effectiveDate } from './helpers.js'
import { netWorthTimeline } from './analysisData.js'

export const keyOf = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
export function addMonthsKey(key, n) {
  const [y, m] = key.split('-').map(Number)
  return keyOf(new Date(y, m - 1 + n, 1))
}
export const monthsBetween = (a, b) => { // b − a in months
  const [ay, am] = a.split('-').map(Number), [by, bm] = b.split('-').map(Number)
  return (by - ay) * 12 + (bm - am)
}

// Same rule the Projection page uses: once / monthly / yearly from start_month
export function eventAmountFor(ev, key) {
  const start = ev.start_month.slice(0, 7)
  const end = ev.end_month ? ev.end_month.slice(0, 7) : null
  if (key < start || (end && key > end)) return 0
  const sign = ev.kind === 'income' ? 1 : -1
  if (ev.frequency === 'once') return key === start ? sign * Number(ev.amount) : 0
  if (ev.frequency === 'monthly') return sign * Number(ev.amount)
  return monthsBetween(start, key) % 12 === 0 ? sign * Number(ev.amount) : 0
}

const STEP = { monthly: 1, quarterly: 3, annually: 12 }
const PER_MONTH = { daily: 30.4, weekly: 52 / 12 }

function stepBack(dateStr, months) {
  const d = new Date(dateStr + 'T00:00:00')
  const day = d.getDate()
  d.setDate(1)
  d.setMonth(d.getMonth() - months)
  d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()))
  return `${keyOf(d)}-${String(d.getDate()).padStart(2, '0')}`
}

// Every time a bill lands between two months (inclusive). Steps back from
// next_due too, so months of the plan already behind you keep the bills they
// had. Installment bills stop after their last payment.
export function billOccurrences(r, fromKey, toKey) {
  if (!r.active || !r.next_due || r.type !== 'expense' || r.mode === 'quick') return []
  const out = []
  const amount = Number(r.amount)
  const per = PER_MONTH[r.frequency]
  if (per) { // daily/weekly: spread as a monthly amount from next_due's month
    for (let k = r.next_due.slice(0, 7) < fromKey ? fromKey : r.next_due.slice(0, 7); k <= toKey; k = addMonthsKey(k, 1)) out.push({ key: k, date: `${k}-01`, amount: amount * per, bill: r })
    return out
  }
  const step = STEP[r.frequency] || 1
  const total = r.installments_total
  const paid = r.installments_paid || 0
  let left = total != null ? Math.max(0, total - paid) : Infinity
  for (let d = r.next_due, n = paid + 1; d.slice(0, 7) <= toKey && left > 0; d = advanceDate(d, r.frequency || 'monthly'), n++, left--) {
    if (d.slice(0, 7) >= fromKey) out.push({ key: d.slice(0, 7), date: d, amount, bill: r, n })
  }
  let back = total != null ? paid : Infinity
  for (let d = stepBack(r.next_due, step), n = paid; d.slice(0, 7) >= fromKey && back > 0; d = stepBack(d, step), n--, back--) {
    out.push({ key: d.slice(0, 7), date: d, amount, bill: r, n })
  }
  return out
}

export function livingLimits(budgets) {
  const valid = new Set(EXPENSE_CATEGORIES.filter(c => !UNLIMITED_TYPES.has(c.type) && c.type !== 'Investment').map(c => c.name))
  return (budgets || []).filter(b => Number(b.monthly_limit) > 0 && valid.has(b.category))
}

const isInvestBill = r => r.category === 'Investment'

// One row per month from startKey for n months, from the given balances.
export function projectPlan({ plan, budgets, recurring, events, startKey, months, open }) {
  const living = livingLimits(budgets).reduce((s, b) => s + Number(b.monthly_limit), 0)
  const endKey = addMonthsKey(startKey, months - 1)
  const occ = (recurring || []).flatMap(r => billOccurrences(r, startKey, endKey))
  const savRate = Number(plan.savings_rate) || 0
  const invRate = Number(plan.invest_return) || 0
  const insStep = (Number(plan.insurance_growth) || 0) / 12
  let cash = open.cash, invested = open.invested, insurance = open.insurance
  const rows = []
  for (let i = 0; i < months; i++) {
    const key = addMonthsKey(startKey, i)
    const income = Number(plan.monthly_income) || 0
    let bills = 0, investing = 0, reno = 0, other = 0
    const names = []
    for (const o of occ) {
      if (o.key !== key) continue
      if (isInvestBill(o.bill)) investing += o.amount
      else bills += o.amount
    }
    for (const ev of events || []) {
      const a = eventAmountFor(ev, key)
      if (!a) continue
      names.push(ev.name)
      if (ev.tag === 'invest') investing += -a
      else if (ev.tag === 'reno') reno += a
      else other += a
    }
    const interest = cash * savRate / 12
    cash += income - living - bills - investing + reno + other + interest
    invested = invested * (1 + invRate / 12) + investing
    insurance += insStep
    rows.push({ key, income, living, bills, investing, reno, other, interest, cash, invested, insurance, nw: cash + invested + insurance, names })
  }
  return rows
}

export function planOpen(plan) {
  return { cash: Number(plan.start_cash) || 0, invested: Number(plan.start_invested) || 0, insurance: Number(plan.start_insurance) || 0 }
}

// The plan as set at its start, plus a re-forecast from the latest check-in
// (same rules, real starting balances) so you can see where you're heading.
// The month-end a check-in stands for: one made in the first half of a month
// (e.g. 1 Dec) is really the previous month's closing balance.
export function checkinKey(date) {
  const key = date.slice(0, 7)
  return Number(date.slice(8, 10)) <= 15 ? addMonthsKey(key, -1) : key
}

export function planModel({ plan, budgets, recurring, events, networth, today = new Date() }) {
  const startKey = plan.start_month.slice(0, 7)
  const months = Number(plan.months) || 36
  const endKey = addMonthsKey(startKey, months - 1)
  const base = projectPlan({ plan, budgets, recurring, events, startKey, months, open: planOpen(plan) })
  const checkins = netWorthTimeline(networth).filter(p => checkinKey(p.date) >= addMonthsKey(startKey, -1))
  const latest = netWorthTimeline(networth).at(-1) || null
  let forecast = []
  if (latest) {
    // the check-in is the opening balance of the month after the one it closes
    const fStart = addMonthsKey(checkinKey(latest.date), 1)
    const left = monthsBetween(fStart, endKey) + 1
    if (left > 0 && fStart >= startKey) {
      forecast = projectPlan({ plan, budgets, recurring, events, startKey: fStart, months: left, open: { cash: latest.cash, invested: latest.invested, insurance: latest.insurance } })
    }
  }
  const ahead = forecast.length ? forecast : base.filter(r => r.key >= keyOf(today))
  const lowest = (ahead.length ? ahead : base).reduce((lo, r) => (r.cash < lo.cash ? r : lo))
  const open = planOpen(plan)
  // the plan's own figures for the month-end a check-in stands for
  const planAt = (date) => {
    const key = checkinKey(date)
    if (key === addMonthsKey(startKey, -1)) return { key, cash: open.cash, nw: open.cash + open.invested + open.insurance }
    return base.find(r => r.key === key) || null
  }
  return { startKey, endKey, months, open, base, forecast, checkins, latest, lowest, planAt }
}

// Plan years (12-month blocks from the plan's start)
export function planYears(rows) {
  const out = []
  for (let i = 0; i < rows.length; i += 12) {
    const blk = rows.slice(i, i + 12)
    const sum = f => blk.reduce((s, r) => s + r[f], 0)
    const last = blk.at(-1)
    out.push({ from: blk[0].key, to: last.key, income: sum('income') + Math.max(0, sum('other')), living: sum('living'), bills: sum('bills'), reno: -sum('reno'), other: sum('other'), investing: sum('investing'), cash: last.cash, invested: last.invested, nw: last.nw })
  }
  return out
}

// Reno against its cap: paid = Renovation transactions; still to come =
// reno events from this month on.
export function renoStatus({ plan, txns, events, recurring, today = new Date() }) {
  const paid = (txns || []).filter(t => t.type === 'expense' && t.category === 'Renovation').reduce((s, t) => s + Number(t.amount), 0)
  const fromKey = keyOf(today)
  const endKey = addMonthsKey(plan.start_month.slice(0, 7), (Number(plan.months) || 36) - 1)
  const sumRange = (ev, a, b) => { let s = 0; for (let k = a; k <= b; k = addMonthsKey(k, 1)) s += eventAmountFor(ev, k); return s }
  const steps = (events || []).filter(e => e.tag === 'reno')
    .map(ev => ({ ev, planned: -sumRange(ev, ev.start_month.slice(0, 7), endKey), toCome: -sumRange(ev, fromKey, endKey) }))
  // Renovation bills still to pay (e.g. paying parents back) count against the cap
  // too; once marked paid they show up in `paid` as Renovation transactions.
  for (const r of (recurring || []).filter(b => b.category === 'Renovation')) {
    const occ = billOccurrences(r, fromKey, endKey).filter(o => o.date >= r.next_due)
    if (!occ.length) continue
    const sum = occ.reduce((s, o) => s + o.amount, 0)
    steps.push({ ev: { name: r.subcategory || 'Renovation bill', start_month: occ[0].date, frequency: 'once' }, planned: sum, toCome: sum })
  }
  steps.sort((x, y) => x.ev.start_month.localeCompare(y.ev.start_month))
  const toCome = steps.reduce((s, x) => s + x.toCome, 0)
  const cap = Number(plan.reno_cap) || 0
  return { paid, toCome, cap, total: paid + toCome, headroom: cap - paid - toCome, steps }
}

// Living spend in one month against the limits
export function livingMonth(budgets, txns, key) {
  const limits = livingLimits(budgets)
  const spent = {}
  for (const t of txns || []) {
    if (t.type !== 'expense' || effectiveDate(t).slice(0, 7) !== key) continue
    spent[t.category] = (spent[t.category] || 0) + Number(t.amount)
  }
  const rows = EXPENSE_CATEGORIES.filter(c => limits.some(b => b.category === c.name))
    .map(c => { const limit = Number(limits.find(b => b.category === c.name).monthly_limit); return { category: c.name, limit, spent: spent[c.name] || 0 } })
  const limit = rows.reduce((s, r) => s + r.limit, 0)
  const total = rows.reduce((s, r) => s + r.spent, 0)
  // spending that month in categories with no limit (reno, investing, insurance…)
  const outside = Object.entries(spent).filter(([c]) => !rows.some(r => r.category === c))
    .map(([category, amount]) => ({ category, amount })).sort((a, b) => b.amount - a.amount)
  return { rows, limit, spent: total, outside }
}

// What's coming in the next `days`: bills on their dates, events in their
// month, and the card top-up reminder.
export function upcoming({ plan, recurring, events, today = new Date(), days = 60 }) {
  const iso = d => `${keyOf(d)}-${String(d.getDate()).padStart(2, '0')}`
  const from = iso(today)
  const toD = new Date(today); toD.setDate(toD.getDate() + days)
  const to = iso(toD)
  const items = []
  for (const r of recurring || []) {
    for (const o of billOccurrences(r, from.slice(0, 7), to.slice(0, 7))) {
      if (o.date < from || o.date > to || o.date < r.next_due) continue
      const label = (r.subcategory || r.category) + (r.installments_total ? ` ${o.n}/${r.installments_total}` : '')
      items.push({ date: o.date, label, amount: -o.amount, kind: isInvestBill(r) ? 'invest' : 'bill' })
    }
  }
  for (const ev of events || []) {
    // events are monthly, so they sort before the dated items of their month
    for (let k = from.slice(0, 7); k <= to.slice(0, 7); k = addMonthsKey(k, 1)) {
      const a = eventAmountFor(ev, k)
      if (a) items.push({ date: `${k}-00`, label: ev.name, amount: a, kind: ev.tag || 'event' })
    }
  }
  const day = Number(plan?.card_topup_day)
  if (day >= 1 && day <= 28) {
    for (let k = from.slice(0, 7); k <= to.slice(0, 7); k = addMonthsKey(k, 1)) {
      const d = `${k}-${String(day).padStart(2, '0')}`
      if (d >= from && d <= to) items.push({ date: d, label: plan.card_note || 'Top up the card autopay account to the full bill', amount: null, kind: 'check' })
    }
  }
  return items.sort((a, b) => a.date.localeCompare(b.date))
}
