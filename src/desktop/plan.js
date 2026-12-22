// Desktop Plan — your multi-year plan inside Coin: the planned cash path
// against your check-ins and the cash floor, what's coming up, living spend
// against the limits, and the reno against its cap. Built from the Budget
// limits, Bills, Projection events and the one coin_plan row (planData.js).
import { formatMoney, escapeHtml, toast } from '../helpers.js'
import { savePlan } from '../supabase.js'
import { netWorthTimeline } from '../analysisData.js'
import { icon } from '../icons.js'
import { headHtml, kpiHtml, cardHtml, segHtml, wireSeg, barHtml, statusClass, renderChart, baseOptions, chartTheme, cssVar, shortMonth, catBadge } from './ui.js'
import { planModel, planYears, renoStatus, livingMonth, upcoming, keyOf, addMonthsKey, monthsBetween, checkinKey } from '../planData.js'

let livingWhich = 'this' // 'this' | 'last'
let editing = false

const money = n => formatMoney(Math.round(n))
const signed = n => (n < 0 ? '−' : '+') + formatMoney(Math.abs(Math.round(n)))
const monthName = k => new Date(k + '-01T00:00:00').toLocaleDateString('en-US', { month: 'short', year: 'numeric' })
const KIND = { bill: ['info', 'Bill'], invest: ['ok', 'Investing'], reno: ['warn', 'Reno'], check: ['warn', 'Check'], event: ['', 'Event'] }

export function renderPlanDesktop(container, opts) {
  const { plan, planReady } = opts
  if (!planReady) {
    container.innerHTML = `${headHtml('Plan')}
      ${cardHtml({ title: 'One-time setup', icon: 'settings', body: '<div class="d-note">The Plan page needs the <b>coin_plan</b> table. Run the "Plan page" SQL from SUPABASE-SETUP.md in Supabase, then reload.</div>' })}`
    return
  }
  if (!plan || editing) { renderSettings(container, opts); return }
  renderPlan(container, opts)
}

function renderPlan(container, opts) {
  const { plan, budgets, recurring, events, networth, txns } = opts
  const today = new Date()
  const m = planModel({ plan, budgets, recurring, events, networth, today })
  const years = planYears(m.base)
  const reno = renoStatus({ plan, txns, events, recurring, today })
  const thisKey = keyOf(today)
  const livingKey = livingWhich === 'last' ? addMonthsKey(thisKey, -1) : thisKey
  const living = livingMonth(budgets, txns, livingKey)
  const soonAll = upcoming({ plan, recurring, events, today, days: 60 })
  const soon = soonAll.slice(0, SOON_MAX)
  const invest = investingStatus({ plan, recurring, events, txns, model: m, today })
  const floor = Number(plan.cash_floor) || 0
  const monthNo = Math.min(m.months, Math.max(0, monthsBetween(m.startKey, thisKey) + 1))
  const latest = m.latest
  const planAtLatest = latest ? m.planAt(latest.date) : null
  const endRow = m.base.at(-1)

  container.innerHTML = `
    ${headHtml('Plan', `${escapeHtml(plan.name || 'Plan')} · ${monthName(m.startKey)} – ${monthName(m.endKey)} · month ${monthNo} of ${m.months}`,
      `<span class="d-list-meta">Living spend</span>${segHtml('plLiving', [{ v: 'last', label: shortMonth(addMonthsKey(thisKey, -1)) }, { v: 'this', label: shortMonth(thisKey) }], livingWhich)}
       <button class="d-btn" id="plEdit" style="margin-left:6px">${icon('settings', 12)}Plan settings</button>`)}

    <div class="d-kpis">
      ${kpiHtml({ kind: 'net', icon: 'wallet', label: `Living spend · ${shortMonth(livingKey)}`, value: money(living.spent), valueClass: living.spent > living.limit ? 'neg' : '',
        sub: living.limit ? `of ${money(living.limit)} limits · ${living.spent <= living.limit ? `<span class="pos">${money(living.limit - living.spent)} under</span>` : `<span class="neg">${money(living.spent - living.limit)} over</span>`}` : 'no limits set on Budget',
        extra: living.limit ? barHtml(living.spent / living.limit * 100, statusClass(living.spent, living.limit) || 'accent') : '' })}
      ${reno.cap ? kpiHtml({ kind: 'gold', icon: 'hammer', label: 'Reno · your share', value: money(reno.paid), valueClass: 'gold',
        sub: `paid of ${money(reno.cap)} cap · ${money(reno.toCome)} planned to come${reno.headroom < -0.5 ? ` · <span class="neg">${money(-reno.headroom)} over</span>` : ''}`,
        extra: barHtml(reno.paid / reno.cap * 100, 'gold') }) : kpiHtml({ kind: 'gold', icon: 'hammer', label: 'Reno', value: money(reno.paid), sub: 'no cap set in Plan settings' })}
      ${latest ? kpiHtml({ kind: latest.cash >= floor ? 'green' : 'expense', icon: 'shield', label: `Cash vs ${money(floor)} floor`, value: signed(latest.cash - floor), valueClass: latest.cash >= floor ? 'pos' : 'neg',
        sub: `Lowest ahead: <span class="${m.lowest.cash < floor ? 'neg' : ''}">${money(m.lowest.cash)} in ${monthName(m.lowest.key)}</span>` })
        : kpiHtml({ kind: 'info', icon: 'shield', label: 'Cash vs floor', value: '—', sub: 'log a net-worth check-in' })}
      ${kpiHtml({ kind: 'info', icon: 'flag', label: 'Net worth vs plan', value: latest ? money(latest.total) : '—',
        sub: planAtLatest ? `${Math.abs(latest.total - planAtLatest.nw) < 1 ? 'On plan' : signed(latest.total - planAtLatest.nw) + ' vs plan'} for ${shortMonth(planAtLatest.key)} · ${monthName(m.endKey)}: ${money(endRow.nw)}` : `Plan for ${monthName(m.endKey)}: ${money(endRow.nw)}` })}
    </div>

    <div class="d-row r-21 stretch">
      ${cardHtml({ title: 'Month-end cash', sub: 'Line = plan · dashed = re-forecast from your latest check-in · dots = check-ins · red = floor',
        body: `<div class="d-chart h-lg" style="height:320px"><canvas id="plChart"></canvas></div>
          <div class="d-table-scroll" style="margin-top:14px"><table class="d-table pl-years">
            <thead><tr><th>Plan year</th><th class="r">Money in</th><th class="r">Living</th><th class="r">Bills</th><th class="r">Reno</th><th class="r">Investing</th><th class="r">Cash at end</th><th class="r">Net worth</th></tr></thead>
            <tbody>${years.map(y => `<tr>
              <td class="mono">${shortMonth(y.from)} – ${shortMonth(y.to)}</td>
              <td class="r mono pos">${money(y.income)}</td>
              <td class="r mono">${money(y.living)}</td>
              <td class="r mono">${money(y.bills)}</td>
              <td class="r mono">${y.reno > 0.5 ? money(y.reno) : '—'}</td>
              <td class="r mono">${money(y.investing)}</td>
              <td class="r mono ${y.cash < floor ? 'neg' : ''}">${money(y.cash)}</td>
              <td class="r mono gold">${money(y.nw)}</td></tr>`).join('')}</tbody>
          </table></div>` })}
      ${cardHtml({ title: 'Next 60 days', sub: 'Bills, plan events and reminders',
        body: soon.length ? `<div class="pl-up">${soon.map(i => {
          const [cls, lab] = KIND[i.kind] || KIND.event
          const d = i.date.endsWith('-00') ? shortMonth(i.date.slice(0, 7)).split(' ')[0] : new Date(i.date + 'T00:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
          return `<div class="pl-up-row"><span class="d">${d}</span><span class="n">${escapeHtml(i.label)} <span class="d-pill ${cls}">${lab}</span></span><span class="a mono ${i.amount > 0 ? 'pos' : ''}">${i.amount == null ? '—' : signed(i.amount)}</span></div>`
        }).join('')}</div>${soonAll.length > soon.length ? `<div class="d-note" style="margin-top:8px">+ ${soonAll.length - soon.length} more by ${new Date(soonAll.at(-1).date.replace(/-00$/, '-01') + 'T00:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}</div>` : ''}` : '<div class="d-note">Nothing planned in the next 60 days.</div>' })}
    </div>

    <div class="d-row">
      ${cardHtml({ title: `Living limits · ${monthName(livingKey)}`, sub: 'Same limits as Budget & Limits',
        body: living.rows.length ? `<table class="d-table pl-tight">
          <thead><tr><th>Category</th><th class="r">Limit</th><th class="r">Spent</th><th class="r">Left</th><th style="width:90px"></th></tr></thead>
          <tbody>${living.rows.map(r => `<tr>
            <td>${catBadge(r.category)}</td>
            <td class="r mono">${money(r.limit)}</td>
            <td class="r mono">${money(r.spent)}</td>
            <td class="r mono ${r.spent > r.limit ? 'neg' : ''}">${signed(r.limit - r.spent).replace('+', '')}</td>
            <td>${barHtml(r.spent / r.limit * 100, statusClass(r.spent, r.limit))}</td></tr>`).join('')}
            <tr class="pl-total"><td>Total</td><td class="r mono">${money(living.limit)}</td><td class="r mono">${money(living.spent)}</td><td class="r mono ${living.spent > living.limit ? 'neg' : ''}">${signed(living.limit - living.spent).replace('+', '')}</td><td></td></tr>
          </tbody></table>
          <div class="d-label" style="margin:16px 0 4px">Outside the limits · ${shortMonth(livingKey)}</div>
          ${living.outside.length ? living.outside.map(o => `<div class="d-res-row"><span class="l">${catBadge(o.category)}</span><span class="v">${money(o.amount)}</span></div>`).join('')
            : '<div class="d-note">Nothing outside the limits this month.</div>'}` : '<div class="d-note">Set monthly limits on Budget & Limits.</div>' })}
      <div class="pl-stack">
      ${cardHtml({ title: reno.cap ? `Reno, ${money(reno.cap)} cap` : 'Reno', sub: 'Paid = Renovation entries · to come = reno events',
        body: `
          <div class="pl-reno-track">
            <span style="width:${pct(reno.paid, reno.cap)}%;background:var(--gold)"></span>
            <span style="width:${pct(reno.toCome, reno.cap)}%;background:color-mix(in srgb, var(--gold) 38%, transparent)"></span>
          </div>
          <div class="pl-legend"><span style="--c:var(--gold)">Paid ${money(reno.paid)}</span><span style="--c:color-mix(in srgb, var(--gold) 38%, transparent)">To come ${money(reno.toCome)}</span><span style="--c:var(--surface-3)">${reno.headroom >= -0.5 ? `Room left ${money(Math.max(0, reno.headroom))}` : `<span class="neg">Over by ${money(-reno.headroom)}</span>`}</span></div>
          <table class="d-table pl-tight" style="margin-top:10px">
            <thead><tr><th>Step</th><th>When</th><th class="r">Planned</th><th class="r">To come</th></tr></thead>
            <tbody>
              <tr><td>Paid so far</td><td class="dim mono">to date</td><td class="r mono">—</td><td class="r mono gold">${money(reno.paid)}</td></tr>
              ${reno.steps.map(s => `<tr>
                <td>${escapeHtml(s.ev.name)}</td>
                <td class="dim mono">${shortMonth(s.ev.start_month.slice(0, 7))}${s.ev.frequency === 'monthly' && s.ev.end_month ? `–${shortMonth(s.ev.end_month.slice(0, 7)).split(' ')[0]}` : ''}</td>
                <td class="r mono ${s.planned < 0 ? 'pos' : ''}">${s.planned < 0 ? signed(-s.planned) : money(s.planned)}</td>
                <td class="r mono ${s.toCome < 0 ? 'pos' : ''}">${Math.abs(s.toCome) < 0.5 ? '—' : s.toCome < 0 ? signed(-s.toCome) : money(s.toCome)}</td></tr>`).join('')}
              <tr class="pl-total"><td>Your share</td><td></td><td></td><td class="r mono">${money(reno.total)}</td></tr>
            </tbody></table>` })}
      ${cardHtml({ title: 'Investing & insurance', sub: 'Money that stays yours: monthly investing, funds, the Tokio Marine cash value',
        body: `
          <div class="d-res-row"><span class="l">Monthly investing now</span><span class="v">${money(invest.now)}/mo</span></div>
          ${invest.steps.map(s => `<div class="d-res-row"><span class="l">From ${monthName(s.key)}</span><span class="v">${money(s.total)}/mo <span class="d-list-meta">(+${money(s.add)})</span></span></div>`).join('')}
          <div class="d-res-row"><span class="l">Last investment logged</span><span class="v ${invest.stale ? 'warn' : ''}">${invest.last ? `${new Date(invest.last.date + 'T00:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })} · ${money(invest.last.amount)}` : 'none yet'}</span></div>
          <div class="d-res-row"><span class="l">Invested · now → ${shortMonth(m.endKey)}</span><span class="v">${latest ? money(latest.invested) : '—'} → <span class="gold">${money(endRow.invested)}</span></span></div>
          <div class="d-res-row"><span class="l">Insurance value · now → ${shortMonth(m.endKey)}</span><span class="v">${latest ? money(latest.insurance) : '—'} → <span class="gold">${money(endRow.insurance)}</span></span></div>
          ${invest.onHold ? `<div class="d-note" style="margin-top:8px">Investing is on hold: no monthly debit and no step-up in the plan. Add an Investment bill when you restart.</div>` : invest.stale ? `<div class="d-note" style="margin-top:8px">No investment logged for ${invest.days} days. Restart the monthly debits, or log the ones that ran.</div>` : ''}` })}
      </div>
    </div>
  `

  wireSeg(container, 'plLiving', v => { livingWhich = v; renderPlan(container, opts) })
  container.querySelector('#plEdit').onclick = () => { editing = true; renderPlanDesktop(container, opts) }
  drawChart(container, m, floor)
}

const SOON_MAX = 10

// Monthly investing now (Investment bills), step-ups from 'invest' events,
// and the last Investment entry actually logged
function investingStatus({ recurring, events, txns, model, today }) {
  const now = (recurring || []).filter(r => r.active && r.type === 'expense' && r.category === 'Investment' && r.mode !== 'quick' && (!r.frequency || r.frequency === 'monthly'))
    .reduce((s, r) => s + Number(r.amount), 0)
  let total = now
  const steps = (events || []).filter(e => e.tag === 'invest' && e.frequency === 'monthly' && e.kind === 'expense')
    .sort((a, b) => a.start_month.localeCompare(b.start_month))
    .map(e => { total += Number(e.amount); return { key: e.start_month.slice(0, 7), add: Number(e.amount), total } })
  const inv = (txns || []).filter(t => t.type === 'expense' && t.category === 'Investment').sort((a, b) => b.date.localeCompare(a.date))
  const last = inv[0] || null
  const days = last ? Math.floor((today - new Date(last.date + 'T00:00:00')) / 86400000) : null
  const onHold = now === 0 && !steps.length
  return { now, steps, last, days, onHold, stale: !onHold && days != null && days > 40, model }
}

const pct = (v, cap) => cap ? Math.max(0, Math.min(100, v / cap * 100)).toFixed(1) : 0

function drawChart(container, m, floor) {
  const t = chartTheme()
  const openKey = addMonthsKey(m.startKey, -1)
  const keys = [openKey, ...m.base.map(r => r.key)]
  const idx = k => keys.indexOf(k)
  const planLine = [m.open.cash, ...m.base.map(r => r.cash)]
  const fc = keys.map(() => null)
  if (m.forecast.length && m.latest) {
    const i0 = idx(addMonthsKey(m.forecast[0].key, -1))
    if (i0 >= 0) fc[i0] = m.latest.cash
    for (const r of m.forecast) { const i = idx(r.key); if (i >= 0) fc[i] = r.cash }
  }
  const dots = keys.map(() => null)
  for (const c of m.checkins) { const i = idx(checkinKey(c.date)); if (i >= 0) dots[i] = c.cash }
  const accent = cssVar('--accent'), gold = cssVar('--gold')
  const o = baseOptions()
  o.plugins.tooltip.callbacks = { label: ctx => ctx.parsed.y == null ? '' : ` ${ctx.dataset.label}: ${formatMoney(Math.round(ctx.parsed.y))}` }
  renderChart('pl-cash', container.querySelector('#plChart'), {
    type: 'line',
    data: {
      labels: keys.map(shortMonth),
      datasets: [
        { label: 'Plan', data: planLine.map(Math.round), borderColor: accent, backgroundColor: accent + '1a', fill: true, borderWidth: 2.2, tension: 0.15, pointRadius: 0 },
        { label: 'Re-forecast', data: fc.map(v => v == null ? null : Math.round(v)), borderColor: t.text2, borderDash: [5, 4], borderWidth: 1.5, pointRadius: 0, fill: false, spanGaps: true },
        { label: 'Check-in', data: dots.map(v => v == null ? null : Math.round(v)), showLine: false, pointRadius: 5, pointHoverRadius: 6, pointBackgroundColor: gold, pointBorderColor: gold },
        { label: 'Floor', data: keys.map(() => floor), borderColor: t.red, borderDash: [6, 5], borderWidth: 1.2, pointRadius: 0, fill: false },
      ],
    },
    options: o,
  })
}

/* ── Plan settings ── */
const ALL_FIELDS = [
  { k: 'name', label: 'Plan name', type: 'text' },
  { k: 'start_month', label: 'First month', type: 'month' },
  { k: 'months', label: 'Months', type: 'number', step: 1 },
  { k: 'monthly_income', label: 'Monthly take-home', type: 'number', step: 100 },
  { k: 'cash_floor', label: 'Cash floor', type: 'number', step: 1000, hint: 'Cash should not drop below this' },
  { k: 'reno_cap', label: 'Reno cap (your share)', type: 'number', step: 1000 },
  { k: 'start_cash', label: 'Cash at the start', type: 'number', step: 0.01 },
  { k: 'start_invested', label: 'Invested at the start', type: 'number', step: 0.01 },
  { k: 'start_insurance', label: 'Insurance value at the start', type: 'number', step: 0.01 },
  { k: 'insurance_growth', label: 'Insurance value added / year', type: 'number', step: 100 },
  { k: 'savings_rate', label: 'Savings interest % / year', type: 'number', step: 0.05, pctField: true },
  { k: 'invest_return', label: 'Investment growth % / year', type: 'number', step: 0.5, pctField: true },
  { k: 'card_topup_day', label: 'Card top-up reminder (day)', type: 'number', step: 1, hint: 'Blank = no reminder' },
  { k: 'card_note', label: 'Reminder text', type: 'text' },
  { k: 'card_statement_day', label: 'Card statement day', type: 'number', step: 1, hint: 'KBank closes on the 10th', needs: 'card_due_day' },
  { k: 'card_due_day', label: 'Card due day', type: 'number', step: 1, hint: 'Blank = no due warning', needs: 'card_due_day' },
  { k: 'card_warn_days', label: 'Warn days before due', type: 'number', step: 1, hint: 'Dashboard + notification', needs: 'card_due_day' },
]

function renderSettings(container, opts) {
  const { plan, networth, onPlanChanged } = opts
  // card-due fields need the 2026-12-22 SQL; hide them until the columns exist
  const FIELDS = ALL_FIELDS.filter(f => !f.needs || !plan || f.needs in plan)
  const latest = netWorthTimeline(networth).at(-1)
  const p = plan || {
    name: 'Plan', start_month: keyOf(new Date()) + '-01', months: 36, monthly_income: 0, cash_floor: 0, reno_cap: null,
    start_cash: latest?.cash || 0, start_invested: latest?.invested || 0, start_insurance: latest?.insurance || 0,
    insurance_growth: 0, savings_rate: 0, invest_return: 0.05, card_topup_day: null, card_note: null,
  }
  const val = f => {
    const v = p[f.k]
    if (v == null) return ''
    if (f.type === 'month') return String(v).slice(0, 7)
    if (f.pctField) return String(+(Number(v) * 100).toFixed(4))
    return String(v)
  }
  container.innerHTML = `
    ${headHtml('Plan', plan ? 'Plan settings' : 'Set up your plan')}
    ${cardHtml({ title: 'Plan settings', icon: 'settings',
      sub: 'Limits come from Budget & Limits, bills from Bills, and one-offs from Projection events (tag them reno or investing there).',
      body: `<div class="d-fields f-4">${FIELDS.map(f => `
        <div class="d-field"><label for="pf_${f.k}">${f.label}</label>
          <input id="pf_${f.k}" class="${f.type === 'number' ? 'mono' : ''}" type="${f.type}" ${f.step ? `step="${f.step}"` : ''} value="${escapeHtml(val(f))}" />
          ${f.hint ? `<span class="hint">${f.hint}</span>` : ''}</div>`).join('')}</div>
        <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:16px">
          ${plan ? '<button class="d-btn" id="pfCancel">Cancel</button>' : ''}
          <button class="d-btn-primary" id="pfSave">${plan ? 'Save' : 'Create plan'}</button>
        </div>` })}`
  container.querySelector('#pfCancel')?.addEventListener('click', () => { editing = false; renderPlanDesktop(container, opts) })
  container.querySelector('#pfSave').onclick = async (e) => {
    const row = {}
    for (const f of FIELDS) {
      const raw = container.querySelector(`#pf_${f.k}`).value.trim()
      if (f.type === 'number') row[f.k] = raw === '' ? null : (f.pctField ? Number(raw) / 100 : Number(raw))
      else if (f.type === 'month') row[f.k] = raw ? raw + '-01' : null
      else row[f.k] = raw || null
    }
    if (!row.start_month) { toast('Pick the first month'); return }
    if (!(row.months >= 1 && row.months <= 120)) { toast('Months must be 1 to 120'); return }
    for (const k of ['monthly_income', 'cash_floor', 'start_cash', 'start_invested', 'start_insurance', 'insurance_growth', 'savings_rate', 'invest_return']) row[k] ??= 0
    row.name ||= 'Plan'
    if (row.card_topup_day != null && !(row.card_topup_day >= 1 && row.card_topup_day <= 28)) { toast('Reminder day must be 1 to 28'); return }
    for (const k of ['card_statement_day', 'card_due_day']) if (row[k] != null && !(row[k] >= 1 && row[k] <= 31)) { toast('Card days must be 1 to 31'); return }
    if (row.card_warn_days != null && !(row.card_warn_days >= 0 && row.card_warn_days <= 14)) { toast('Warn days must be 0 to 14'); return }
    e.currentTarget.disabled = true
    try {
      await savePlan(row)
      editing = false
      toast('Plan saved')
      await onPlanChanged()
    } catch (err) {
      e.currentTarget.disabled = false
      toast(err.message || 'Failed to save the plan')
    }
  }
}
