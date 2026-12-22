// Reno page numbers (desktop/reno.js). Pure: no DOM, no network.
//
// One coin_reno_items row per contract stage, bought item, estimate or yearly
// fee. mine = total × share; left = mine − i_paid (negative = money coming back,
// e.g. stages I paid in full). Yearly fees sit outside the reno cap.

export const KINDS = {
  contract: { label: 'Contract', order: 1 },
  bought: { label: 'Bought / ordered', order: 2 },
  estimate: { label: 'Estimate', order: 3 },
  yearly: { label: 'Yearly fee', order: 4 },
}

const round2 = n => Math.round(n * 100) / 100
export const mine = it => round2(Number(it.total || 0) * Number(it.share ?? 1))
export const leftOf = it => round2(mine(it) - Number(it.i_paid || 0))

const addMonths = (key, n) => {
  const [y, m] = key.split('-').map(Number)
  const d = new Date(Date.UTC(y, m - 1 + n, 1))
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`
}

export function renoSummary(items, { cap = 0, txns = [] } = {}) {
  const all = items || []
  const inCap = all.filter(i => i.kind !== 'yearly')
  const sum = (list, f) => round2(list.reduce((s, i) => s + f(i), 0))
  const of = k => all.filter(i => i.kind === k)
  const share = sum(inCap, mine)
  const paid = sum(inCap, i => Number(i.i_paid || 0))
  const fixed = [...of('contract'), ...of('bought')]
  const fixedLeft = sum(fixed, leftOf)
  const estLeft = sum(of('estimate'), leftOf)
  const yearlyLeft = sum(of('yearly'), leftOf)
  const coinPaid = round2((txns || []).filter(t => t.type === 'expense' && t.category === 'Renovation').reduce((s, t) => s + Number(t.amount), 0))
  return {
    share, paid, fixedLeft, estLeft, yearlyLeft,
    fixedShare: sum(fixed, mine), estShare: sum(of('estimate'), mine),
    oweFixed: round2(fixedLeft + yearlyLeft), oweAll: round2(fixedLeft + estLeft + yearlyLeft),
    cap, headroom: round2(cap - share), coinPaid, coinGap: round2(coinPaid - paid),
  }
}

// my share per group, biggest first
export function byGroup(items) {
  const m = new Map()
  for (const i of items || []) {
    if (i.kind === 'yearly') continue
    m.set(i.grp || 'Other', (m.get(i.grp || 'Other') || 0) + mine(i))
  }
  return [...m].map(([label, amount]) => ({ label, amount: round2(amount) })).sort((a, b) => b.amount - a.amount)
}

// What is left, month by month: an item's left amount is spread evenly over
// spread_months from its pay_month. No pay_month = "Unscheduled".
export function byMonth(items) {
  const rows = new Map()
  const add = (key, kind, v) => {
    if (!rows.has(key)) rows.set(key, { key, contract: 0, bought: 0, estimate: 0, yearly: 0 })
    rows.get(key)[kind] += v
  }
  for (const i of items || []) {
    const left = leftOf(i)
    if (Math.abs(left) < 0.005) continue
    const kind = KINDS[i.kind] ? i.kind : 'bought'
    if (!i.pay_month) { add('unscheduled', kind, left); continue }
    const n = Math.max(1, Number(i.spread_months) || 1)
    const start = String(i.pay_month).slice(0, 7)
    for (let k = 0; k < n; k++) add(addMonths(start, k), kind, left / n)
  }
  return [...rows.values()]
    .map(r => ({ ...r, total: round2(r.contract + r.bought + r.estimate + r.yearly) }))
    .sort((a, b) => (a.key === 'unscheduled') - (b.key === 'unscheduled') || a.key.localeCompare(b.key))
}

export function sortedItems(items) {
  return [...(items || [])].sort((a, b) =>
    (KINDS[a.kind]?.order || 9) - (KINDS[b.kind]?.order || 9) || (a.sort || 0) - (b.sort || 0) || String(a.name).localeCompare(String(b.name)))
}
