// Desktop Reno — Room 806 renovation item by item: what my share is, what I
// paid, what is left, when it falls due, and the cash path against the floor.
// Items live in coin_reno_items (renoData.js does the sums); the cash line is
// the Plan's re-forecast (planData.js), which already holds the reno events.
import { formatMoney, escapeHtml, toast } from '../helpers.js'
import { addRenoItem, updateRenoItem, deleteRenoItem } from '../supabase.js'
import { icon } from '../icons.js'
import { headHtml, kpiHtml, cardHtml, barHtml, renderChart, baseOptions, chartTheme, cssVar, shortMonth, donutConfig, legendHtml, paletteColor, BAR } from './ui.js'
import { KINDS, mine, leftOf, renoSummary, byGroup, byMonth, sortedItems } from '../renoData.js'
import { planModel, addMonthsKey } from '../planData.js'

const money = n => formatMoney(Math.round(n))
const money2 = n => formatMoney(Math.round(n * 100) / 100)
const KIND_COLOR = { contract: '--accent', bought: '--gold', estimate: '--chart-7', yearly: '--chart-5' }
const kindColor = k => cssVar(KIND_COLOR[k] || '--chart-other') || cssVar('--accent')
const monthLabel = k => (k === 'unscheduled' ? 'No date' : shortMonth(k))

export function renderRenoDesktop(container, opts) {
  const { ready } = opts
  if (!ready) {
    container.innerHTML = `${headHtml('Reno')}
      ${cardHtml({ title: 'One-time setup', icon: 'settings', body: '<div class="d-note">The Reno page needs the <b>coin_reno_items</b> table. Run the "Reno page" SQL from SUPABASE-SETUP.md in Supabase, then reload.</div>' })}`
    return
  }
  const { items, plan, txns } = opts
  const cap = Number(plan?.reno_cap) || 0
  const s = renoSummary(items, { cap, txns })
  const groups = byGroup(items)
  const months = byMonth(items)
  const list = sortedItems(items)
  const paidPct = s.share ? s.paid / s.share * 100 : 0

  container.innerHTML = `
    ${headHtml('Reno', `Room 806 · my share of each item · ${cap ? `cap ${money(cap)}` : 'no cap set in Plan settings'}`,
      `<button class="d-btn-primary" id="rnAdd">${icon('plus', 12)}Add item</button>`)}

    <div class="d-kpis">
      ${kpiHtml({ kind: 'income', icon: 'checkCircle', label: 'I have paid', value: money2(s.paid), valueClass: 'pos',
        sub: `${Math.round(paidPct)}% of my ${money(s.share)}`, extra: barHtml(paidPct, 'accent') })}
      ${kpiHtml({ kind: 'expense', icon: 'receipt', label: 'Still owe, fixed', value: money2(s.oweFixed), valueClass: 'neg',
        sub: `contract + bought ${money2(s.fixedLeft)}${s.yearlyLeft ? ` · yearly fee ${money(s.yearlyLeft)}` : ''}` })}
      ${kpiHtml({ kind: 'budget', icon: 'pen', label: 'Estimates left', value: money2(s.estLeft),
        sub: `all in ${money2(s.oweAll)} still to pay` })}
      ${kpiHtml({ kind: s.headroom < 0 ? 'expense' : 'gold', icon: 'hammer', label: 'Under the cap', value: money(s.headroom), valueClass: s.headroom < 0 ? 'neg' : 'gold',
        sub: cap ? `my share ${money(s.share)} of ${money(cap)}` : 'set the reno cap in Plan settings',
        extra: cap ? barHtml(s.share / cap * 100, s.share > cap ? 'over' : 'gold') : '' })}
    </div>
    ${Math.abs(s.coinGap) >= 1 ? `<div class="card-due-banner" role="note" style="margin-top:12px">
      <div class="card-due-icon">${icon('info', 18)}</div>
      <div class="card-due-main"><div class="card-due-title">Coin and this page differ by ${money2(Math.abs(s.coinGap))}</div>
      <div class="card-due-sub">Renovation transactions in Coin: ${money2(s.coinPaid)} · "I paid" on the items below: ${money2(s.paid)}</div></div></div>` : ''}

    <div class="d-row r-21 stretch">
      ${cardHtml({ title: 'My share against the cap', sub: 'Paid, fixed still to pay, estimates, and what is left under the cap', body: '<div class="d-chart h-sm"><canvas id="rnCap"></canvas></div>' })}
      ${cardHtml({ title: 'Where it goes', sub: 'My share by group', body: groups.length ? '<div class="d-donut-split"><div class="d-chart h-sm"><canvas id="rnDonut"></canvas></div><div id="rnLegend"></div></div>' : '<div class="d-empty">No items yet.</div>' })}
    </div>

    <div class="d-row r-11 stretch">
      ${cardHtml({ title: 'What is due when', sub: 'Still to pay by month (negative = money coming back)', body: months.length ? '<div class="d-chart"><canvas id="rnMonths"></canvas></div>' : '<div class="d-empty">Nothing left to pay.</div>' })}
      ${cardHtml({ title: 'Cash against the floor', sub: plan ? `Plan re-forecast · floor ${money(Number(plan.cash_floor) || 0)}` : 'Set up the Plan first', body: plan ? '<div class="d-chart"><canvas id="rnCash"></canvas></div><div class="d-note" id="rnCashNote"></div>' : '<div class="d-empty">No plan yet.</div>' })}
    </div>

    <div class="d-table-card">
      <div class="d-toolbar"><div class="d-toolbar-title">Items</div><span class="d-list-meta">click a row to edit</span></div>
      <div class="d-table-scroll"><table class="d-table">
        <thead><tr><th>Item</th><th>Group</th><th>Paid by</th><th class="r">Total</th><th class="r">Share</th><th class="r">Mine</th><th class="r">I paid</th><th class="r">Left</th><th>Pay</th><th>Status</th><th></th></tr></thead>
        <tbody>${tableRows(list)}</tbody>
      </table></div>
    </div>`

  drawCap(container, s)
  if (groups.length) drawDonut(container, groups)
  if (months.length) drawMonths(container, months)
  if (plan) drawCash(container, opts)

  container.querySelector('#rnAdd').onclick = () => openItemDialog({ item: null, onSaved: opts.onItemsChanged })
  container.querySelectorAll('tr[data-id]').forEach(tr => {
    const it = list.find(i => i.id === tr.dataset.id)
    tr.onclick = e => { if (!e.target.closest('.rn-paid')) openItemDialog({ item: it, onSaved: opts.onItemsChanged }) }
  })
  container.querySelectorAll('.rn-paid').forEach(btn => {
    btn.onclick = async () => {
      const it = list.find(i => i.id === btn.dataset.id)
      btn.disabled = true
      try { await updateRenoItem(it.id, { i_paid: mine(it), status: 'Paid' }); toast('Marked paid'); await opts.onItemsChanged() }
      catch (e) { btn.disabled = false; toast(e.message || 'Failed to save') }
    }
  })
}

function tableRows(list) {
  let lastKind = null, out = ''
  const totals = {}
  for (const it of list) {
    totals[it.kind] ||= { mine: 0, paid: 0, left: 0 }
    totals[it.kind].mine += mine(it); totals[it.kind].paid += Number(it.i_paid || 0); totals[it.kind].left += leftOf(it)
  }
  for (const it of list) {
    if (it.kind !== lastKind) {
      const t = totals[it.kind]
      out += `<tr class="rn-sec"><td colspan="5"><span class="rn-dot" style="background:${kindColor(it.kind)}"></span>${KINDS[it.kind]?.label || it.kind}</td>
        <td class="r mono">${money2(t.mine)}</td><td class="r mono">${money2(t.paid)}</td><td class="r mono">${money2(t.left)}</td><td colspan="3"></td></tr>`
      lastKind = it.kind
    }
    const left = leftOf(it)
    const when = it.pay_month ? `${shortMonth(String(it.pay_month).slice(0, 7))}${Number(it.spread_months) > 1 ? ` +${it.spread_months - 1} mo` : ''}` : '—'
    out += `<tr data-id="${it.id}" class="rn-row" title="${escapeHtml(it.note || '')}">
      <td>${escapeHtml(it.name)}${it.note ? `<div class="rn-note">${escapeHtml(it.note)}</div>` : ''}</td>
      <td>${escapeHtml(it.grp || '')}</td><td>${escapeHtml(it.paid_by || '')}</td>
      <td class="r mono">${money2(Number(it.total))}</td><td class="r mono">${Math.round(Number(it.share ?? 1) * 100)}%</td>
      <td class="r mono">${money2(mine(it))}</td><td class="r mono">${money2(Number(it.i_paid || 0))}</td>
      <td class="r mono ${left > 0.005 ? 'neg' : left < -0.005 ? 'pos' : ''}">${money2(left)}</td>
      <td>${when}</td><td>${escapeHtml(it.status || '')}</td>
      <td class="r">${left > 0.005 ? `<button class="d-btn rn-paid" data-id="${it.id}" title="Set I paid to my full share">Paid</button>` : ''}</td></tr>`
  }
  return out || '<tr><td colspan="11" class="d-empty">No items yet. Add the contract stages and what you bought.</td></tr>'
}

function drawCap(container, s) {
  const t = chartTheme()
  const parts = [
    { label: 'Paid', v: s.paid, c: t.green },
    { label: 'Fixed still to pay', v: Math.max(0, s.fixedLeft), c: cssVar('--gold') || t.amber },
    { label: 'Estimates', v: Math.max(0, s.estLeft), c: kindColor('estimate') },
    { label: 'Under the cap', v: Math.max(0, s.headroom), c: cssVar('--border-2') },
  ]
  const o = baseOptions({ stacked: true })
  o.indexAxis = 'y'
  o.interaction = { mode: 'nearest', intersect: true }
  o.scales.x = { ...o.scales.y, stacked: true, max: Math.max(s.cap, s.share, s.paid + s.fixedLeft + s.estLeft) || undefined }
  o.scales.y = { stacked: true, display: false }
  o.plugins.tooltip.callbacks = { label: ctx => ` ${ctx.dataset.label}: ${formatMoney(Math.round(ctx.parsed.x))}` }
  renderChart('rn-cap', container.querySelector('#rnCap'), {
    type: 'bar',
    data: { labels: ['My share'], datasets: parts.map(p => ({ label: p.label, data: [Math.round(p.v)], backgroundColor: p.c, borderRadius: 4, borderSkipped: false, barPercentage: 0.6, categoryPercentage: 1 })) },
    options: o,
  })
}

function drawDonut(container, groups) {
  const colors = groups.map((g, i) => paletteColor(i, g.label))
  renderChart('rn-donut', container.querySelector('#rnDonut'), donutConfig(groups.map(g => g.label), groups.map(g => Math.round(g.amount)), colors))
  container.querySelector('#rnLegend').innerHTML = legendHtml(groups, colors)
}

function drawMonths(container, months) {
  const o = baseOptions({ stacked: true })
  o.plugins.tooltip.callbacks = { label: ctx => ctx.parsed.y ? ` ${ctx.dataset.label}: ${formatMoney(Math.round(ctx.parsed.y))}` : '' }
  o.plugins.tooltip.filter = ctx => !!ctx.parsed.y
  renderChart('rn-months', container.querySelector('#rnMonths'), {
    type: 'bar',
    data: {
      labels: months.map(m => monthLabel(m.key)),
      datasets: ['contract', 'bought', 'estimate', 'yearly'].map(k => ({ label: KINDS[k].label, data: months.map(m => Math.round(m[k])), backgroundColor: kindColor(k), ...BAR })),
    },
    options: o,
  })
}

function drawCash(container, opts) {
  const { plan, budgets, recurring, events, networth } = opts
  const t = chartTheme()
  const m = planModel({ plan, budgets, recurring, events, networth, today: new Date() })
  const rows = (m.forecast.length ? m.forecast : m.base).slice(0, 12)
  if (!rows.length) return
  const floor = Number(plan.cash_floor) || 0
  const startKey = addMonthsKey(rows[0].key, -1)
  const keys = [startKey, ...rows.map(r => r.key)]
  const startCash = m.forecast.length && m.latest ? m.latest.cash : m.open.cash
  const cash = [startCash, ...rows.map(r => r.cash)].map(Math.round)
  const lo = rows.reduce((a, r) => (r.cash < a.cash ? r : a))
  const o = baseOptions()
  o.plugins.tooltip.callbacks = { label: ctx => ` ${ctx.dataset.label}: ${formatMoney(Math.round(ctx.parsed.y))}` }
  renderChart('rn-cash', container.querySelector('#rnCash'), {
    type: 'line',
    data: {
      labels: keys.map(shortMonth),
      datasets: [
        { label: 'Cash', data: cash, borderColor: t.accent, backgroundColor: t.accent + '1a', fill: true, borderWidth: 2.2, tension: 0.15, pointRadius: 2 },
        { label: 'Floor', data: keys.map(() => floor), borderColor: t.red, borderDash: [6, 5], borderWidth: 1.2, pointRadius: 0, fill: false },
      ],
    },
    options: o,
  })
  const note = container.querySelector('#rnCashNote')
  if (note) note.innerHTML = `Lowest in the next 12 months: <b>${money(lo.cash)}</b> in ${shortMonth(lo.key)} (${lo.cash >= floor ? `${money(lo.cash - floor)} above` : `<span class="neg">${money(floor - lo.cash)} below</span>`} the floor). Uses the Plan's reno events and bills, not the items above.`
}

/* ── Add / edit dialog ── */
function openItemDialog({ item, onSaved }) {
  const f = item ? { ...item, pay_month: item.pay_month ? String(item.pay_month).slice(0, 7) : '' } :
    { name: '', grp: '', kind: 'bought', total: '', share: 0.7, i_paid: 0, paid_by: '', status: '', pay_month: '', spread_months: 1, note: '' }
  const overlay = document.createElement('div')
  overlay.className = 'confirm-overlay'
  document.body.appendChild(overlay)
  const close = () => overlay.remove()
  const field = (id, label, value, type = 'text', extra = '') =>
    `<div class="d-field"><label for="${id}">${label}</label><input id="${id}" type="${type}" ${extra} value="${escapeHtml(value == null ? '' : String(value))}" /></div>`
  overlay.innerHTML = `
    <div class="confirm-box rn-dialog">
      <div class="nwq-title">${item ? 'Edit item' : 'Add item'}</div>
      <div class="d-fields" style="margin-top:10px">
        ${field('riName', 'Item', f.name)}
        ${field('riGrp', 'Group', f.grp)}
        <div class="d-field"><label for="riKind">Type</label><select id="riKind">${Object.entries(KINDS).map(([k, v]) => `<option value="${k}" ${f.kind === k ? 'selected' : ''}>${v.label}</option>`).join('')}</select></div>
        ${field('riPaidBy', 'Paid by', f.paid_by)}
        ${field('riTotal', 'Total price', f.total, 'number', 'step="0.01"')}
        ${field('riShare', 'My share %', Math.round(Number(f.share ?? 1) * 100), 'number', 'step="1"')}
        ${field('riPaid', 'I paid so far', f.i_paid, 'number', 'step="0.01"')}
        ${field('riStatus', 'Status', f.status)}
        ${field('riMonth', 'Pay from (month)', f.pay_month, 'month')}
        ${field('riSpread', 'Spread over (months)', f.spread_months || 1, 'number', 'step="1" min="1"')}
      </div>
      <div class="d-field" style="margin-top:12px"><label for="riNote">Note</label><input id="riNote" type="text" value="${escapeHtml(f.note || '')}" /></div>
      <div class="confirm-actions" style="margin-top:16px">
        ${item ? '<button class="btn secondary" id="riDelete" style="margin-right:auto">Delete</button>' : ''}
        <button class="btn secondary" id="riCancel">Cancel</button>
        <button class="btn" id="riSave">Save</button>
      </div>
    </div>`
  overlay.onclick = e => { if (e.target === overlay) close() }
  overlay.querySelector('#riCancel').onclick = close
  overlay.querySelector('#riSave').onclick = async (e) => {
    const v = id => overlay.querySelector('#' + id).value.trim()
    const row = {
      name: v('riName'), grp: v('riGrp') || null, kind: v('riKind'), paid_by: v('riPaidBy') || null,
      total: Number(v('riTotal')), share: Number(v('riShare')) / 100, i_paid: Number(v('riPaid') || 0),
      status: v('riStatus') || null, pay_month: v('riMonth') ? v('riMonth') + '-01' : null,
      spread_months: Math.max(1, Math.round(Number(v('riSpread')) || 1)), note: v('riNote') || null,
    }
    if (!row.name) { toast('Give the item a name'); return }
    if (!Number.isFinite(row.total) || row.total < 0) { toast('Enter the total price'); return }
    if (!(row.share > 0 && row.share <= 1)) { toast('Share must be 1 to 100%'); return }
    e.currentTarget.disabled = true
    try {
      if (item) await updateRenoItem(item.id, row)
      else await addRenoItem(row)
      close(); toast('Saved'); await onSaved()
    } catch (err) { e.currentTarget.disabled = false; toast(err.message || 'Failed to save') }
  }
  overlay.querySelector('#riDelete')?.addEventListener('click', async () => {
    if (!confirm(`Delete "${item.name}"?`)) return
    try { await deleteRenoItem(item.id); close(); toast('Deleted'); await onSaved() }
    catch (err) { toast(err.message || 'Failed to delete') }
  })
}
