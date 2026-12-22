// Desktop Dashboard — Ledger's layout (KPI row → Income vs Expenses +
// breakdown donut → widgets → recent transactions) with Coin's own widgets.
// Widgets can only be dragged or hidden in Customize mode (top bar toggle).
import { formatMoney, rangeLabel, rangeWindow, escapeHtml, effectiveDate, formatDateDMY, todayISO, toast, sortByDateDesc } from '../helpers.js'
import { BUDGET_TYPE_ORDER, EXPENSE_CATEGORIES, categoryBudgetType } from '../categories.js'
import { getOrder, setOrder, DEFAULT_ORDER } from '../dashboardLayout.js'
import { computeCurrentLoggingStreak, computeBudgetStreak } from '../achievements.js'
import { openNetWorthCheckins } from '../netWorthCheckins.js'
import { openGoals } from '../goalsDialog.js'
import { netWorthTimeline, goalProgress } from '../analysisData.js'
import { billsDue } from '../recurringReminders.js'
import { cardDueBannerHtml } from '../cardDueBanner.js'
import { openMarkPaidDialog } from '../markPaidDialog.js'
import { suggestionRowsHtml, wireSuggestionActions } from '../suggestions.js'
import { inboxBodyHtml, inboxWaitingCount, wireInbox } from '../inbox.js'
import { icon, categoryIcon } from '../icons.js'
import { isPrivacyMode, privacyOverlayHtml } from '../privacy.js'
import {
  headHtml, kpiHtml, barHtml, statusClass, cardHtml, emptyCardHtml, renderChart, incomeExpenseConfig,
  donutConfig, legendHtml, catColor, monthKeysEnding, shortMonth,
} from './ui.js'
import { txnTableHtml, wireTxnTable } from './history.js'

// Desktop keeps its own hidden set (the phone's collapsed set is a different
// idea — collapsed-but-visible). Category is hidden by default: the donut
// beside the trend chart already shows the same breakdown.
const HIDDEN_KEY = 'coin_dash_hidden_desktop'
const DEFAULT_HIDDEN = ['category']
function getHidden() {
  try {
    const raw = localStorage.getItem(HIDDEN_KEY)
    if (raw === null) return new Set(DEFAULT_HIDDEN)
    const v = JSON.parse(raw)
    return new Set(Array.isArray(v) ? v : [])
  } catch { return new Set(DEFAULT_HIDDEN) }
}
function setHidden(set) {
  try { localStorage.setItem(HIDDEN_KEY, JSON.stringify([...set])) } catch { /* storage unavailable — layout just won't persist */ }
}

const WIDGET_META = {
  suggestions: { title: 'Suggestions', icon: 'bulb' },
  inbox: { title: 'Claude inbox', icon: 'camera' },
  networth: { title: 'Net worth', icon: 'wallet' },
  goals: { title: 'Goals', icon: 'flag' },
  bills: { title: 'Bills due', icon: 'calendar' },
  streaks: { title: 'Streaks', icon: 'flame' },
  budget: { title: 'Budget vs actual', icon: 'budget' },
  category: { title: 'By category', icon: 'pie' },
  vendors: { title: 'Top vendors', icon: 'bag' },
}

export function renderDashboardDesktop(container, opts) {
  const { txns, budgets, year, month, range, networth, recurring, suggestions, inbox, goals, customizing } = opts
  const { from, to } = rangeWindow(year, month, range)
  const inRange = txns.filter(t => { const d = effectiveDate(t); return d >= from && d <= to })
  const incomeTx = inRange.filter(t => t.type === 'income')
  const expenseTx = inRange.filter(t => t.type === 'expense')
  const income = incomeTx.reduce((s, t) => s + Number(t.amount), 0)
  const expense = expenseTx.reduce((s, t) => s + Number(t.amount), 0)
  const net = income - expense

  const validCats = new Set(EXPENSE_CATEGORIES.map(c => c.name))
  const activeBudgets = budgets
    .filter(b => b.monthly_limit > 0 && validCats.has(b.category))
    .sort((a, b) => BUDGET_TYPE_ORDER.indexOf(a.budget_type) - BUDGET_TYPE_ORDER.indexOf(b.budget_type))
  const totalLimit = activeBudgets.reduce((s, b) => s + Number(b.monthly_limit), 0) * range
  // budget use counts only budgeted categories, so an unbudgeted one-off
  // (e.g. Travel) can't make the card read "over" on its own
  const budgetedCats = new Set(activeBudgets.map(b => b.category))
  const budgetedSpend = expenseTx.filter(t => budgetedCats.has(t.category)).reduce((s, t) => s + Number(t.amount), 0)
  const budgetPct = totalLimit ? budgetedSpend / totalLimit * 100 : 0

  const spentByCategory = {}
  const spentByVendor = {}
  for (const t of expenseTx) {
    spentByCategory[t.category] = (spentByCategory[t.category] || 0) + Number(t.amount)
    const vendor = (t.subcategory || '').trim()
    if (!vendor) continue
    if (!spentByVendor[vendor]) spentByVendor[vendor] = { amount: 0, count: 0 }
    spentByVendor[vendor].amount += Number(t.amount)
    spentByVendor[vendor].count += 1
  }
  const catRows = Object.entries(spentByCategory).sort((a, b) => b[1] - a[1])

  const hidden = getHidden()
  const order = getOrder()
  const widgets = buildWidgets({ txns, budgets, activeBudgets, range, spentByCategory, spentByVendor, catRows, expense, networth, recurring, suggestions, inbox, goals })
  // phone-only widgets (the phone's Plan card — the PC has the Plan page) are skipped here
  const visibleOrder = (customizing ? order : order.filter(id => !hidden.has(id))).filter(id => widgets[id])

  const periodText = rangeLabel(year, month, range)
  const recent = sortByDateDesc(txns).slice(0, 8)

  container.innerHTML = `
    ${headHtml('Dashboard', `Showing ${periodText}`)}
    ${customizing ? `
      <div class="d-customize-bar">${icon('layers', 14)}
        <span>Drag ${icon('grip', 12)} to reorder widgets, or hide the ones you don't use. Hidden widgets stay listed here, dimmed.</span>
        <button class="d-btn" id="dReset">Reset layout</button>
        <button class="d-btn-primary" id="dDone">Done</button>
      </div>` : ''}

    ${cardDueBannerHtml(opts.plan, txns)}

    <div class="d-kpis">
      ${kpiHtml({ kind: 'income', icon: 'trendingUp', label: 'Income', value: formatMoney(income), valueClass: 'pos', sub: `${incomeTx.length} transaction${incomeTx.length === 1 ? '' : 's'}` })}
      ${kpiHtml({ kind: 'expense', icon: 'trendingDown', label: 'Expenses', value: formatMoney(expense), valueClass: 'neg', sub: `${expenseTx.length} transaction${expenseTx.length === 1 ? '' : 's'}` })}
      ${kpiHtml({ kind: net >= 0 ? 'green' : 'expense', icon: 'dollar', label: 'Net balance', value: formatMoney(net), valueClass: net >= 0 ? 'pos' : 'neg', sub: income ? `${net >= 0 ? 'Surplus' : 'Deficit'} · ${Math.round(net / income * 100)}% of income saved` : (net >= 0 ? 'Surplus' : 'Deficit') })}
      ${kpiHtml({
        kind: 'budget', icon: 'budget', label: 'Budget used',
        value: totalLimit ? `${Math.round(budgetPct)}%` : '—',
        valueClass: budgetPct >= 100 ? 'neg' : budgetPct < 80 && totalLimit ? 'pos' : '',
        sub: totalLimit ? '' : 'No limits set — Budget & Limits',
        extra: totalLimit ? barHtml(budgetPct, statusClass(budgetedSpend, totalLimit), [formatMoney(Math.round(budgetedSpend)), formatMoney(totalLimit)]) : '',
      })}
    </div>

    <div class="d-row r-21 stretch">
      ${cardHtml({ title: 'Income vs expenses', sub: `12 months to ${shortMonth(monthKeysEnding(year, month, 1)[0])}`, body: '<div class="d-chart"><canvas id="dTrend"></canvas></div>' })}
      ${cardHtml({
        title: 'Breakdown', sub: `Expenses by category · ${periodText}`,
        body: catRows.length ? '<div class="d-donut-split"><div class="d-chart h-sm"><canvas id="dDonut"></canvas></div><div id="dDonutLegend"></div></div>' : '<div class="d-empty">No expenses in this period.</div>',
      })}
    </div>

    <div class="d-widgets ${customizing ? 'customizing' : ''}" id="dWidgets">
      ${visibleOrder.map(id => widgetHtml(id, widgets[id], { customizing, isHidden: hidden.has(id) })).join('')}
    </div>

    <div class="d-table-card">
      <div class="d-toolbar">
        <div class="d-toolbar-title">Recent transactions</div>
        <button class="d-btn" id="dViewAll">View all ${icon('arrowRight', 12)}</button>
      </div>
      <div id="dRecent">${txnTableHtml(recent, { groups: false })}</div>
    </div>
  `

  drawTrend(container, txns, year, month)
  if (catRows.length) drawDonut(container, catRows)

  const recentEl = container.querySelector('#dRecent')
  wireTxnTable(recentEl, recent, { onEdit: opts.onEditTxn })
  container.querySelector('#dViewAll').onclick = () => opts.onNavigate('transactions')

  const widgetsEl = container.querySelector('#dWidgets')
  wireWidgets(widgetsEl, opts)
  if (!customizing) balanceWidgets(widgetsEl)

  if (customizing) {
    container.querySelector('#dDone').onclick = opts.onDoneCustomizing
    container.querySelector('#dReset').onclick = () => {
      setOrder([...DEFAULT_ORDER])
      setHidden(new Set(DEFAULT_HIDDEN))
      renderDashboardDesktop(container, opts)
    }
    widgetsEl.querySelectorAll('.d-hide').forEach(btn => {
      btn.onclick = () => {
        const set = getHidden()
        if (set.has(btn.dataset.widget)) set.delete(btn.dataset.widget)
        else set.add(btn.dataset.widget)
        setHidden(set)
        renderDashboardDesktop(container, opts)
      }
    })
    setupDrag(widgetsEl)
  }
}

function buildWidgets({ txns, budgets, activeBudgets, range, spentByCategory, spentByVendor, catRows, expense, networth, recurring, suggestions, inbox, goals }) {
  const w = {}

  w.suggestions = suggestions?.length
    ? { body: suggestionRowsHtml(suggestions, txns, 15, 13) }
    : { empty: 'None right now' }

  const waiting = inboxWaitingCount(inbox)
  w.inbox = { sub: waiting ? `${waiting} waiting for Claude` : '', body: inboxBodyHtml(inbox) }

  const timeline = netWorthTimeline(networth)
  const latest = timeline[timeline.length - 1]
  const prev = timeline[timeline.length - 2]
  if (!latest) w.networth = { empty: 'No check-ins yet — click to log one' }
  else {
    const delta = prev ? latest.total - prev.total : null
    w.networth = {
      privacy: true,
      body: `
        <div class="d-nw-big" title="Click for check-ins">${formatMoney(Math.round(latest.total))}</div>
        <div class="d-list-meta">${delta === null ? `as of ${formatDateDMY(latest.date)}` : `<span class="${delta >= 0 ? 'pos' : 'neg'}">${delta >= 0 ? '+' : '−'}${formatMoney(Math.abs(Math.round(delta)))}</span> since last check-in · ${formatDateDMY(latest.date)}`}</div>
        ${nwSplitHtml(latest)}`,
    }
  }

  w.goals = goals?.length
    ? { body: goals.map(g => {
        const p = goalProgress(g, networth)
        return `<div class="d-meter"><div class="d-meter-top"><span class="n">${escapeHtml(g.name)}</span><span class="v">${formatMoney(p.current)} <small>/ ${formatMoney(p.target)}</small></span></div>${barHtml(p.pct, p.pct >= 100 ? 'green' : 'gold')}</div>`
      }).join('') }
    : { empty: 'No goals yet — click to add one' }

  const due = billsDue(recurring)
  const today = todayISO()
  w.bills = due.length
    ? { body: due.map(r => {
        const overdue = r.next_due < today
        const progress = r.installments_total ? ` · ${r.installments_paid || 0}/${r.installments_total}` : ''
        return `
          <div class="bill-row">
            <div class="bill-icon">${categoryIcon(r.category, 15)}</div>
            <div class="bill-main">
              <div class="bill-name">${escapeHtml(r.subcategory || r.notes || r.category)}</div>
              <div class="bill-meta ${overdue ? 'overdue' : ''}">${overdue ? 'Overdue' : 'Due'} ${formatDateDMY(r.next_due)}${progress}</div>
            </div>
            <div class="bill-amt">${formatMoney(r.amount)}</div>
            <button class="d-btn bill-mark-paid" data-id="${r.id}">Mark paid</button>
          </div>`
      }).join('') }
    : { empty: 'Nothing due right now' }

  const logStreak = computeCurrentLoggingStreak(txns)
  const budgetStreak = computeBudgetStreak(txns, budgets)
  w.streaks = {
    body: `
      <div class="d-streaks">
        <div class="d-streak${logStreak ? '' : ' idle'}">${icon('flame', 20)}<div><div class="d-streak-val">${logStreak}</div><div class="d-streak-lbl">day${logStreak === 1 ? '' : 's'} logged in a row</div></div></div>
        <div class="d-streak${budgetStreak ? '' : ' idle'}">${icon(budgetStreak >= 3 ? 'award' : 'shield', 20)}<div><div class="d-streak-val">${budgetStreak}</div><div class="d-streak-lbl">month${budgetStreak === 1 ? '' : 's'} under budget</div></div></div>
      </div>`,
  }

  w.budget = activeBudgets.length
    ? { sub: range > 1 ? `limits × ${range} months` : '', body: activeBudgets.map(b => {
        const limit = b.monthly_limit * range
        const spent = spentByCategory[b.category] || 0
        return `<div class="d-meter"><div class="d-meter-top"><span class="n d-budget-name" style="--cat:${catColor(b.category)}">${categoryIcon(b.category, 13)}${escapeHtml(b.category)}</span><span class="v">${formatMoney(Math.round(spent))} <small>/ ${formatMoney(limit)}</small></span></div>${barHtml(spent / limit * 100, statusClass(spent, limit))}</div>`
      }).join('') }
    : { empty: 'No limits set yet' }

  w.category = catRows.length
    ? { body: catRows.map(([cat, amt]) => `<div class="d-meter"><div class="d-meter-top"><span class="n d-budget-name" style="--cat:${catColor(cat)}">${categoryIcon(cat, 13)}${escapeHtml(cat)}</span><span class="v">${formatMoney(Math.round(amt))}</span></div><div class="d-bar"><span style="width:${(expense ? amt / expense * 100 : 0).toFixed(1)}%;background:${catColor(cat)}"></span></div></div>`).join('') }
    : { empty: 'No expenses in this period' }

  const vendors = Object.entries(spentByVendor).sort((a, b) => b[1].amount - a[1].amount).slice(0, 6)
  w.vendors = vendors.length
    ? { body: vendors.map(([name, d], i) => `<div class="d-list-row"><span class="d-list-meta" style="width:14px">${i + 1}</span><span class="d-list-name">${escapeHtml(name)}</span><span class="d-list-meta">×${d.count}</span><span class="d-list-val">${formatMoney(Math.round(d.amount))}</span></div>`).join('') }
    : { empty: 'No vendor names logged in this period' }

  return w
}

// one slim bar for the cash / invested / insurance mix — amounts on hover,
// so the total stays the only big number in the card
function nwSplitHtml(n) {
  const parts = [['Cash', n.cash, 'var(--blue)'], ['Invested', n.invested, 'var(--emerald)'], ['Insurance', n.insurance, 'var(--gold)']].filter(([, v]) => v > 0)
  const total = parts.reduce((s, [, v]) => s + v, 0)
  if (!total) return ''
  return `
    <div class="d-nw-split">${parts.map(([l, v, c]) => `<span style="flex:${v};background:${c}" title="${l}: ${formatMoney(Math.round(v))}"></span>`).join('')}</div>
    <div class="d-nw-legend">${parts.map(([l, v, c]) => `<span title="${formatMoney(Math.round(v))}"><i style="background:${c}"></i>${l} ${Math.round(v / total * 100)}%</span>`).join('')}</div>`
}

function widgetHtml(id, def, { customizing, isHidden }) {
  const meta = WIDGET_META[id]
  if (!meta || !def) return ''
  const ctrls = `
    <div class="d-widget-ctrls">
      <button class="d-btn icon-only d-hide" data-widget="${id}" title="${isHidden ? 'Show on dashboard' : 'Hide from dashboard'}">${icon(isHidden ? 'eye' : 'eyeOff', 13)}</button>
      <button class="d-btn icon-only d-drag" data-widget="${id}" title="Drag to reorder" aria-label="Drag to reorder">${icon('grip', 13)}</button>
    </div>`
  let inner
  if (def.empty && !customizing) {
    inner = emptyCardHtml(meta.title, def.empty, meta.icon)
  } else {
    const body = def.empty ? `<div class="d-note">${def.empty}</div>` : def.body
    inner = cardHtml({ title: meta.title, sub: def.sub || '', icon: meta.icon, actions: customizing ? ctrls : '', body })
  }
  const privacyOn = def.privacy && isPrivacyMode()
  return `<div class="d-widget${isHidden ? ' is-hidden' : ''}" data-widget="${id}">${def.privacy ? `<div class="privacy-wrap${privacyOn ? ' active' : ''}">${inner}${privacyOverlayHtml()}</div>` : inner}</div>`
}

function wireWidgets(el, opts) {
  const { txns, networth, onNetWorthChanged, goals, onGoalsChanged, recurring, onBillsChanged, suggestions, onSuggestionsChanged, inbox, onInboxChanged, onLogFromInbox, customizing } = opts
  if (!customizing) {
    el.querySelector('[data-widget="networth"] .d-card')?.addEventListener('click', () => openNetWorthCheckins({ networth, onNetWorthChanged }))
    el.querySelector('[data-widget="goals"] .d-card')?.addEventListener('click', () => openGoals({ goals: goals || [], networth, onGoalsChanged }))
  }
  el.querySelectorAll('.bill-mark-paid').forEach(btn => {
    btn.onclick = (e) => {
      e.stopPropagation()
      const item = (recurring || []).find(r => r.id === btn.dataset.id)
      if (item) openMarkPaidDialog({ item, onSaved: onBillsChanged })
    }
  })
  wireSuggestionActions(el, { suggestions, onSuggestionsChanged })
  if (!customizing) wireInbox(el, { items: inbox, txns, onChanged: onInboxChanged, onLogMyself: onLogFromInbox })
}

// CSS columns can't split one tall card (Budget vs actual), so they left big
// gaps under the shorter columns. Instead: measure each widget at column
// width, try every way to deal them into the columns that keeps the saved
// order inside each column, and take the one whose tallest column is
// shortest (ties → the most even). CSS then stretches each column's last
// card so all columns end level. Customize mode keeps plain CSS columns,
// which its drag-to-reorder relies on.
const COL_MIN = 300
const COL_GAP = 14
let balanced = null // the widgets element currently on screen
function balanceWidgets(el) {
  balanced = el
  const widgets = [...el.querySelectorAll('.d-widget')]
  if (el.dataset.indexed) widgets.sort((a, b) => a.dataset.i - b.dataset.i)
  else { widgets.forEach((w, i) => { w.dataset.i = i }); el.dataset.indexed = '1' }
  // back to plain CSS columns, in saved order, to measure
  el.classList.remove('balanced')
  widgets.forEach(w => el.appendChild(w))
  el.querySelectorAll('.d-col').forEach(c => c.remove())
  const cols = Math.min(3, Math.floor((el.clientWidth + COL_GAP) / (COL_MIN + COL_GAP)))
  if (cols < 2 || widgets.length < 2) return
  const heights = widgets.map(w => w.offsetHeight + COL_GAP)
  // a one-line "nothing here" card can't stretch, so a column ending in one
  // keeps its gap — that gap counts against the split
  const fixed = widgets.map(w => !!w.querySelector('.d-card-empty'))

  let best = null
  const sums = new Array(cols).fill(0)
  const last = new Array(cols).fill(-1)
  const pick = new Array(widgets.length)
  ;(function place(i, used) {
    if (i === widgets.length) {
      const max = Math.max(...sums)
      const gaps = sums.reduce((g, h, c) => g + (last[c] === -1 || fixed[last[c]] ? max - h : 0), 0)
      const cost = max + gaps
      const spread = sums.reduce((s, h) => s + h * h, 0)
      if (!best || cost < best.cost - 0.5 || (Math.abs(cost - best.cost) <= 0.5 && spread < best.spread)) best = { cost, spread, pick: [...pick] }
      return
    }
    // a column is only opened after the ones left of it (skips mirror-image splits)
    for (let c = 0; c <= Math.min(used, cols - 1); c++) {
      if (best && sums[c] + heights[i] > best.cost + 0.5) continue
      const prevLast = last[c]
      sums[c] += heights[i]; pick[i] = c; last[c] = i
      place(i + 1, Math.max(used, c + 1))
      last[c] = prevLast
      sums[c] -= heights[i]
    }
  })(0, 0)

  const colEls = Array.from({ length: cols }, () => { const d = document.createElement('div'); d.className = 'd-col'; return d })
  widgets.forEach((w, i) => colEls[best.pick[i]].appendChild(w))
  colEls.forEach(c => el.appendChild(c))
  el.classList.add('balanced')
}
let balanceTimer = null
window.addEventListener('resize', () => {
  clearTimeout(balanceTimer)
  balanceTimer = setTimeout(() => { if (balanced?.isConnected) balanceWidgets(balanced) }, 150)
})
// web fonts landing after the first layout change card heights
document.fonts?.ready.then(() => { if (balanced?.isConnected) balanceWidgets(balanced) })

// Multi-column layout, so "where to drop" comes from the widget under the
// pointer (top half → before it, bottom half → after it), not a single
// vertical list of midpoints.
function setupDrag(el) {
  el.querySelectorAll('.d-drag').forEach(handle => {
    handle.addEventListener('pointerdown', e => {
      const dragging = handle.closest('.d-widget')
      if (!dragging) return
      e.preventDefault()
      dragging.classList.add('dragging')
      const onMove = ev => {
        const target = document.elementFromPoint(ev.clientX, ev.clientY)?.closest('.d-widget')
        if (!target || target === dragging || !el.contains(target)) return
        const r = target.getBoundingClientRect()
        el.insertBefore(dragging, ev.clientY < r.top + r.height / 2 ? target : target.nextSibling)
      }
      const onUp = () => {
        dragging.classList.remove('dragging')
        document.removeEventListener('pointermove', onMove)
        document.removeEventListener('pointerup', onUp)
        setOrder([...el.querySelectorAll('.d-widget')].map(w => w.dataset.widget))
      }
      document.addEventListener('pointermove', onMove)
      document.addEventListener('pointerup', onUp)
    })
  })
}

function drawTrend(container, txns, year, month) {
  const keys = monthKeysEnding(year, month, 12)
  const idx = Object.fromEntries(keys.map((k, i) => [k, i]))
  const inc = keys.map(() => 0), exp = keys.map(() => 0)
  for (const t of txns) {
    const i = idx[effectiveDate(t).slice(0, 7)]
    if (i === undefined) continue
    if (t.type === 'income') inc[i] += Number(t.amount)
    else exp[i] += Number(t.amount)
  }
  renderChart('dash-trend', container.querySelector('#dTrend'), incomeExpenseConfig(keys.map(shortMonth), inc, exp))
}

function drawDonut(container, catRows) {
  const top = catRows.slice(0, 7).map(([label, amount]) => ({ label, amount }))
  const rest = catRows.slice(7).reduce((s, [, v]) => s + v, 0)
  if (rest > 0) top.push({ label: 'Other', amount: rest })
  const colors = top.map(r => catColor(r.label))
  renderChart('dash-donut', container.querySelector('#dDonut'), donutConfig(top.map(r => r.label), top.map(r => r.amount), colors))
  container.querySelector('#dDonutLegend').innerHTML = legendHtml(top, colors)
}
