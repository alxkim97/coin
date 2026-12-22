// Claude's command-line access to Coin, as the HELPER account saved by
// scripts/save-session.js — never the owner's login. Everything here is
// limited by the database to what Settings → Claude access allows:
//   read + suggest  while "Can read transactions and suggest" is on
//   add/edit/delete only while a direct-editing window is open
// Direct changes are logged (coin_delegate_log) and undoable in Settings.
//
// Usage:
//   node scripts/coin-claude.js status
//   node scripts/coin-claude.js list [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--q text]
//   node scripts/coin-claude.js suggest '<json>'          new transaction
//   node scripts/coin-claude.js suggest-edit <id> '<json>' changed fields only
//   node scripts/coin-claude.js suggest-delete <id> ['note']
//   node scripts/coin-claude.js add '<json>'              direct (window only)
//   node scripts/coin-claude.js edit <id> '<json>'        direct (window only)
//   node scripts/coin-claude.js delete <id>               direct (window only)
// JSON fields: type, amount, date, category, subcategory (vendor), notes,
// tags, is_credit_card, is_shopee, source_note (suggestions only).
//
// Read-only views (needs the 2026-12-22 SQL):
//   node scripts/coin-claude.js plan | budgets | goals | events
//   node scripts/coin-claude.js checkins [--n 3]           latest net-worth check-ins with accounts
//   node scripts/coin-claude.js checkin-set <YYYY-MM-DD> '{"KBANK Savings": 506001.54, ...}'
//        window only: sets accounts on that date's check-in (made if missing); the
//        category comes from the account's last check-in, or give {"value":…,"category":"cash"};
//        --id <checkinId> when the date has more than one check-in
//   node scripts/coin-claude.js bills [--all]              Remind bills (default: active only)
//   node scripts/coin-claude.js bill-paid <billId> [--date YYYY-MM-DD]
//        marks a Remind bill paid (window only); log its transaction separately with add,
//        or not at all when a statement line already logged it
//
// Claude inbox (images Alex adds on the Dashboard; needs "Can read the inbox"):
//   node scripts/coin-claude.js inbox [--all] [--out DIR]   download waiting images
//   node scripts/coin-claude.js log <inboxId> '<json>' [--suggest]
//        adds directly while an editing window is open (else suggests), with the
//        image as the receipt; run once per transaction on a multi-row screen
//   node scripts/coin-claude.js done <inboxId> [txnId…] [--note 'text']
//        nothing (more) to log, e.g. already logged; goes in Claude activity
//   node scripts/coin-claude.js note <inboxId> 'question'   ask Alex, stays waiting
// Workflow: inbox → look at each file → list --q to check it isn't logged
// already → log (date from the slip, not the upload time; shop as subcategory)
// → done after the last row of a multi-row image. Ask about anything
// unreadable with note instead of guessing.

import { createClient } from '@supabase/supabase-js'
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'fs'
import { tmpdir } from 'os'
import { fileURLToPath } from 'url'
import { dirname, join } from 'path'

const SESSION_PATH = join(dirname(fileURLToPath(import.meta.url)), '..', '.coin-session.json')
const SUPA_URL = 'https://jpsisvaprkrcyvwnmasb.supabase.co'
const SUPA_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Impwc2lzdmFwcmtyY3l2d25tYXNiIiwicm9sZSI6ImFub24iLCJpYXQiOjE3Nzc5MDM3NDgsImV4cCI6MjA5MzQ3OTc0OH0.Q7kmjiYSayzFJkjH42RoEXhbr9hjI9lXaDmX5Es4D4M'

const TXN_FIELDS = ['type', 'amount', 'date', 'category', 'subcategory', 'notes', 'tags', 'is_credit_card', 'is_shopee']
// same mapping as categories.js — kept inline so this script has no app imports
const BUDGET_TYPES = {
  Rent: 'Fixed Essential', Insurance: 'Fixed Essential', Internet: 'Fixed Essential', 'Bank/Finance': 'Fixed Essential',
  Food: 'Variable Essential', Groceries: 'Variable Essential', Transport: 'Variable Essential', Health: 'Variable Essential', Utilities: 'Variable Essential',
  Investment: 'Investment', Renovation: 'Project',
}
const budgetType = (t) => t.type === 'expense' ? (BUDGET_TYPES[t.category] || 'Discretionary') : null

const fail = (msg) => { console.error(msg); process.exit(1) }
const parseJson = (s) => { try { return JSON.parse(s) } catch (e) { fail('Invalid JSON: ' + e.message) } }
// --name value options; the rest are positional (flags without a value: --all, --suggest)
const VALUE_OPTS = new Set(['--from', '--to', '--q', '--out', '--note', '--n', '--date', '--id'])
const opt = (args, name) => { const i = args.indexOf('--' + name); return i >= 0 ? args[i + 1] : undefined }
const positional = (args) => args.filter((a, i) => !a.startsWith('--') && !VALUE_OPTS.has(args[i - 1]))
const only = (obj, fields) => Object.fromEntries(fields.filter(f => obj[f] !== undefined).map(f => [f, obj[f]]))

async function connect() {
  if (!existsSync(SESSION_PATH)) fail('No helper session — ask the user to run: node scripts/save-session.js')
  const saved = JSON.parse(readFileSync(SESSION_PATH, 'utf8'))
  const supa = createClient(SUPA_URL, SUPA_KEY, { auth: { persistSession: false } })
  const { data, error } = await supa.auth.setSession({ access_token: saved.access_token, refresh_token: saved.refresh_token })
  if (error) fail('Helper session expired — ask the user to re-run: node scripts/save-session.js\n' + error.message)
  writeFileSync(SESSION_PATH, JSON.stringify({ access_token: data.session.access_token, refresh_token: data.session.refresh_token, saved_at: new Date().toISOString(), email: data.user.email }, null, 2))
  const { data: grants, error: gErr } = await supa.from('coin_delegates').select('*').eq('delegate_id', data.user.id)
  if (gErr) fail(gErr.message)
  if (!grants.length) fail(`${data.user.email} isn't connected to anyone — the user enters it in Settings → Claude access.`)
  const grant = grants[0]
  return { supa, me: data.user, grant, owner: grant.owner_id, editOpen: !!grant.edit_until && new Date(grant.edit_until) > new Date(), inboxOn: !!grant.can_read_inbox }
}

async function dump(ctx, table, order) {
  const { data, error } = await order(ctx.supa.from(table).select('*').eq('user_id', ctx.owner))
  if (error) fail(error.message)
  if (!data.length) console.log(`Nothing visible in ${table} (empty, or the 2026-12-22 SQL is not run yet).`)
  else console.log(JSON.stringify(data, null, 2))
}

function requireInbox(ctx) {
  if (!('can_read_inbox' in ctx.grant)) fail('Claude inbox not set up — the user runs the 2026-12-02 SQL in SUPABASE-SETUP.md.')
  if (!ctx.inboxOn) fail('Inbox reading is off — ask the user to switch on "Can read the inbox" in Settings → Claude access.')
}

async function getInbox(ctx, id) {
  if (!id) fail('Give the inbox id')
  const { data, error } = await ctx.supa.from('coin_inbox').select('*').eq('id', id).maybeSingle()
  if (error) fail(error.message)
  if (!data) fail(`No inbox item ${id} visible to the helper.`)
  return data
}

async function setInbox(ctx, id, patch) {
  const { data, error } = await ctx.supa.from('coin_inbox').update(patch).eq('id', id).select().maybeSingle()
  if (error) fail(error.message)
  if (!data) fail(`Couldn't update inbox item ${id} — the helper needs Suggest on or an editing window.`)
  return data
}

const localStamp = (iso) => new Date(iso).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })

function requireEdit(ctx) {
  if (!ctx.editOpen) fail('Direct editing is off — ask the user to open a window in Settings → Claude access, or use suggest/suggest-edit/suggest-delete.')
}

async function getTxn(ctx, id) {
  const { data, error } = await ctx.supa.from('coin_transactions').select('*').eq('id', id).maybeSingle()
  if (error) fail(error.message)
  if (!data) fail(`No transaction ${id} visible to the helper.`)
  return data
}

const fmt = (t) => `${t.date} ${t.type === 'income' ? '+' : '-'}฿${t.amount} ${t.category}${t.subcategory ? ' / ' + t.subcategory : ''}${t.notes ? ' — ' + t.notes : ''}  [${t.id}]`

const commands = {
  async status(ctx) {
    console.log(`Helper: ${ctx.me.email}`)
    console.log(`Suggest: ${ctx.grant.can_suggest ? 'on' : 'off'}`)
    console.log(`Inbox: ${'can_read_inbox' in ctx.grant ? (ctx.inboxOn ? 'on' : 'off') : 'not set up'}`)
    console.log(`Direct editing: ${ctx.editOpen ? `on until ${new Date(ctx.grant.edit_until).toLocaleString('en-GB')}${ctx.grant.edit_note ? ' — ' + ctx.grant.edit_note : ''}` : 'off'}`)
  },

  async list(ctx, args) {
    const opt = (name) => { const i = args.indexOf('--' + name); return i >= 0 ? args[i + 1] : undefined }
    const all = []
    for (let start = 0; ; start += 1000) {
      let q = ctx.supa.from('coin_transactions').select('*').eq('user_id', ctx.owner)
        .order('date', { ascending: false }).order('id').range(start, start + 999)
      if (opt('from')) q = q.gte('date', opt('from'))
      if (opt('to')) q = q.lte('date', opt('to'))
      const { data, error } = await q
      if (error) fail(error.message)
      all.push(...data)
      if (data.length < 1000) break
    }
    const needle = opt('q')?.toLowerCase()
    const rows = needle ? all.filter(t => [t.category, t.subcategory, t.notes, ...(t.tags || [])].join(' ').toLowerCase().includes(needle)) : all
    if (args.includes('--json')) console.log(JSON.stringify(rows, null, 2))
    else { rows.forEach(t => console.log(fmt(t))); console.log(`${rows.length} transaction(s)`) }
  },

  async plan(ctx) {
    const { data, error } = await ctx.supa.from('coin_plan').select('*').eq('user_id', ctx.owner)
    if (error) fail(error.message)
    if (!data.length) fail('No plan visible — is the 2026-12-22 SQL run?')
    console.log(JSON.stringify(data[0], null, 2))
  },

  async budgets(ctx) { await dump(ctx, 'coin_budgets', q => q.order('category')) },
  async goals(ctx) { await dump(ctx, 'coin_goals', q => q.order('created_at')) },
  async events(ctx) { await dump(ctx, 'coin_projection_events', q => q.order('start_month')) },

  async checkins(ctx, args) {
    const n = Number(opt(args, 'n') || 3)
    const { data, error } = await ctx.supa.from('coin_networth').select('*, coin_networth_items(*)')
      .eq('user_id', ctx.owner).order('date', { ascending: false }).limit(n)
    if (error) fail(error.message)
    if (!data.length) fail('No check-ins visible — is the 2026-12-22 SQL run?')
    for (const c of data) {
      console.log(`${c.date}  cash ฿${c.cash}  invested ฿${c.invested}${c.notes ? '  — ' + c.notes : ''}  [${c.id}]`)
      for (const i of c.coin_networth_items || []) console.log(`    ${i.category.padEnd(9)} ${i.name}: ฿${i.value}`)
    }
  },

  async 'checkin-set'(ctx, args) {
    const [date, json] = positional(args)
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) fail('Give the date, e.g. checkin-set 2026-12-22 \'{"BBANK Savings": 56167}\'')
    if (!ctx.editOpen) fail('Direct editing is off — ask the user to open an editing window.')
    const want = parseJson(json)
    const { data: all, error } = await ctx.supa.from('coin_networth').select('*, coin_networth_items(*)')
      .eq('user_id', ctx.owner).order('date', { ascending: false })
    if (error) fail(error.message)
    const lastCat = {}
    for (const c of [...all].reverse()) for (const i of c.coin_networth_items || []) lastCat[i.name.toLowerCase()] = i.category
    const sameDay = all.filter(c => c.date === date)
    if (sameDay.length > 1 && !opt(args, 'id')) fail(`${sameDay.length} check-ins on ${date}: pick one with --id (${sameDay.map(c => c.id).join(', ')})`)
    let checkin = opt(args, 'id') ? sameDay.find(c => c.id === opt(args, 'id')) : sameDay[0]
    if (opt(args, 'id') && !checkin) fail('No check-in with that id on ' + date)
    if (!checkin) {
      const { data, error: e } = await ctx.supa.from('coin_networth').insert({ user_id: ctx.owner, date, cash: 0, invested: 0 }).select('*').single()
      if (e) fail(e.message)
      checkin = { ...data, coin_networth_items: [] }
      console.log(`New check-in ${date} [${checkin.id}]`)
    }
    for (const [name, v] of Object.entries(want)) {
      const value = Number(typeof v === 'object' ? v.value : v)
      const category = (typeof v === 'object' && v.category) || lastCat[name.toLowerCase()]
      if (!Number.isFinite(value)) fail(`${name}: not a number`)
      if (!['cash', 'invested', 'insurance'].includes(category)) fail(`${name}: unknown account — give {"value": …, "category": "cash|invested|insurance"}`)
      const have = checkin.coin_networth_items.find(i => i.name.toLowerCase() === name.toLowerCase())
      const r = have
        ? await ctx.supa.from('coin_networth_items').update({ value }).eq('id', have.id)
        : await ctx.supa.from('coin_networth_items').insert({ checkin_id: checkin.id, name, category, value })
      if (r.error) fail(`${name}: ${r.error.message}`)
      console.log(`${have ? 'Updated' : 'Added'}  ${category.padEnd(9)} ${name}: ฿${value}${have ? ` (was ฿${have.value})` : ''}`)
    }
    const { data: items, error: iErr } = await ctx.supa.from('coin_networth_items').select('category, value').eq('checkin_id', checkin.id)
    if (iErr) fail(iErr.message)
    const sum = cat => Math.round(items.filter(i => i.category === cat).reduce((s, i) => s + Number(i.value), 0) * 100) / 100
    const { error: uErr } = await ctx.supa.from('coin_networth').update({ cash: sum('cash'), invested: sum('invested') }).eq('id', checkin.id)
    if (uErr) fail(uErr.message)
    console.log(`Check-in ${date}: cash ฿${sum('cash')}  invested ฿${sum('invested')}  insurance ฿${sum('insurance')}`)
  },

  async bills(ctx, args) {
    let q = ctx.supa.from('coin_recurring').select('*').eq('user_id', ctx.owner).order('next_due')
    if (!args.includes('--all')) q = q.eq('active', true)
    const { data, error } = await q
    if (error) fail(error.message)
    for (const r of data) {
      const n = r.installments_total ? ` ${r.installments_paid || 0}/${r.installments_total}` : ''
      console.log(`${r.next_due || '—'}  ${r.mode.padEnd(6)} ${r.type === 'income' ? '+' : '-'}฿${r.amount} ${r.category}${r.subcategory ? ' / ' + r.subcategory : ''}${r.notes ? ' — ' + r.notes : ''}  (${r.frequency || 'once'}${n}${r.active ? '' : ', off'})  [${r.id}]`)
    }
    console.log(`${data.length} bill(s)`)
  },

  async 'bill-paid'(ctx, args) {
    const [id] = positional(args)
    if (!id) fail('Give the bill id (see: bills)')
    if (!ctx.editOpen) fail('Direct editing is off — ask the user to open an editing window.')
    const date = opt(args, 'date') || new Date().toLocaleDateString('sv-SE')
    const { data, error } = await ctx.supa.rpc('coin_mark_bill_paid', { bill_id: id, paid_on: date })
    if (error) fail(error.message)
    const n = data.installments_total ? ` (${data.installments_paid}/${data.installments_total})` : ''
    console.log(`Marked paid on ${date}: ${data.category}${data.subcategory ? ' / ' + data.subcategory : ''} ฿${data.amount}${n} → ${data.active ? 'next due ' + data.next_due : 'finished, switched off'}`)
  },

  async suggest(ctx, [json]) {
    const s = parseJson(json)
    for (const f of ['type', 'amount', 'date', 'category']) if (s[f] == null || s[f] === '') fail(`Missing ${f}`)
    const row = { ...only(s, [...TXN_FIELDS, 'source_note']), budget_type: budgetType(s), user_id: ctx.owner, action: 'add' }
    const { data, error } = await ctx.supa.from('coin_suggestions').insert(row).select('id').single()
    if (error) fail(error.message)
    console.log(`Suggested add: ${fmt({ ...row, id: data.id })}`)
  },

  async 'suggest-edit'(ctx, [id, json]) {
    const target = await getTxn(ctx, id)
    const merged = { ...only(target, TXN_FIELDS), ...only(parseJson(json), TXN_FIELDS) }
    const row = { ...merged, budget_type: budgetType(merged), source_note: parseJson(json).source_note, user_id: ctx.owner, action: 'edit', target_id: id }
    const { error } = await ctx.supa.from('coin_suggestions').insert(row)
    if (error) fail(error.message)
    console.log(`Suggested edit of ${fmt(target)}\n  →  ${fmt({ ...merged, id })}`)
  },

  async 'suggest-delete'(ctx, [id, note]) {
    const target = await getTxn(ctx, id)
    const row = { ...only(target, TXN_FIELDS), budget_type: target.budget_type, source_note: note || null, user_id: ctx.owner, action: 'delete', target_id: id }
    const { error } = await ctx.supa.from('coin_suggestions').insert(row)
    if (error) fail(error.message)
    console.log(`Suggested delete: ${fmt(target)}`)
  },

  async add(ctx, [json]) {
    requireEdit(ctx)
    const t = parseJson(json)
    for (const f of ['type', 'amount', 'date', 'category']) if (t[f] == null || t[f] === '') fail(`Missing ${f}`)
    const row = { ...only(t, TXN_FIELDS), budget_type: budgetType(t), user_id: ctx.owner }
    const { data, error } = await ctx.supa.from('coin_transactions').insert(row).select().single()
    if (error) fail(error.message)
    console.log(`Added: ${fmt(data)}`)
  },

  async edit(ctx, [id, json]) {
    requireEdit(ctx)
    const target = await getTxn(ctx, id)
    const patch = only(parseJson(json), TXN_FIELDS)
    if (patch.category || patch.type) patch.budget_type = budgetType({ ...target, ...patch })
    const { data, error } = await ctx.supa.from('coin_transactions').update(patch).eq('id', id).select().single()
    if (error) fail(error.message)
    console.log(`Edited: ${fmt(target)}\n    →  ${fmt(data)}`)
  },

  async delete(ctx, [id]) {
    requireEdit(ctx)
    const target = await getTxn(ctx, id)
    const { error } = await ctx.supa.from('coin_transactions').delete().eq('id', id)
    if (error) fail(error.message)
    console.log(`Deleted: ${fmt(target)}`)
  },

  async inbox(ctx, args) {
    requireInbox(ctx)
    let q = ctx.supa.from('coin_inbox').select('*').eq('user_id', ctx.owner).order('created_at')
    if (args.includes('--all')) q = q.gt('created_at', new Date(Date.now() - 14 * 86400000).toISOString())
    else q = q.eq('status', 'waiting')
    const { data, error } = await q
    if (error) fail(error.message)
    if (!data.length) { console.log('Inbox empty — nothing waiting.'); return }
    const out = opt(args, 'out') || join(tmpdir(), 'coin-inbox')
    mkdirSync(out, { recursive: true })
    for (const item of data) {
      console.log(`[${item.id}] ${item.status}  added ${localStamp(item.created_at)}${item.note ? `  note: "${item.note}"` : ''}${item.claude_note ? `  claude_note: "${item.claude_note}"` : ''}${item.txn_ids?.length ? `  txns: ${item.txn_ids.join(' ')}` : ''}`)
      const { data: blob, error: dlErr } = await ctx.supa.storage.from('receipts').download(item.path)
      if (dlErr) { console.log(`    download failed: ${dlErr.message}`); continue }
      const file = join(out, `${item.id}.jpg`)
      writeFileSync(file, Buffer.from(await blob.arrayBuffer()))
      console.log(`    ${file}`)
    }
    console.log(`${data.length} image(s). ${ctx.editOpen ? 'Editing window open: log adds directly.' : 'No editing window: log makes suggestions.'}`)
  },

  async log(ctx, args) {
    requireInbox(ctx)
    const [id, json] = positional(args)
    const item = await getInbox(ctx, id)
    const t = parseJson(json)
    for (const f of ['type', 'amount', 'date', 'category']) if (t[f] == null || t[f] === '') fail(`Missing ${f}`)
    if (ctx.editOpen && !args.includes('--suggest')) {
      const row = { ...only(t, TXN_FIELDS), budget_type: budgetType(t), user_id: ctx.owner, receipt_path: item.path }
      const { data, error } = await ctx.supa.from('coin_transactions').insert(row).select().single()
      if (error) fail(error.message)
      await setInbox(ctx, id, {
        txn_ids: [...new Set([...(item.txn_ids || []), data.id])],
        status: 'done', done_at: item.done_at || new Date().toISOString(), claude_note: null,
      })
      console.log(`Added from inbox: ${fmt(data)}`)
    } else {
      if (!ctx.grant.can_suggest) fail('Suggest is off and no editing window is open — nothing can be logged.')
      const row = { ...only(t, [...TXN_FIELDS, 'source_note']), budget_type: budgetType(t), user_id: ctx.owner, action: 'add', receipt_path: item.path, inbox_id: item.id }
      if (!row.source_note) row.source_note = 'From an inbox image'
      const { data, error } = await ctx.supa.from('coin_suggestions').insert(row).select('id').single()
      if (error) fail(error.message)
      if (item.status === 'waiting') await setInbox(ctx, id, { status: 'suggested', claude_note: null })
      console.log(`Suggested from inbox: ${fmt({ ...row, id: data.id })}`)
    }
  },

  async done(ctx, args) {
    requireInbox(ctx)
    const [id, ...txnIds] = positional(args)
    const item = await getInbox(ctx, id)
    for (const tid of txnIds) {
      const txn = await getTxn(ctx, tid)
      if (!txn.receipt_path && ctx.editOpen) {
        const { error } = await ctx.supa.from('coin_transactions').update({ receipt_path: item.path }).eq('id', tid)
        if (error) fail(error.message)
        console.log(`Attached the image as the receipt of ${fmt(txn)}`)
      }
    }
    const note = opt(args, 'note')
    const data = await setInbox(ctx, id, {
      status: 'done', done_at: item.done_at || new Date().toISOString(),
      txn_ids: [...new Set([...(item.txn_ids || []), ...txnIds])],
      ...(note !== undefined ? { claude_note: note } : {}),
    })
    console.log(`Inbox ${id} → done${data.txn_ids.length ? ` (${data.txn_ids.length} transaction(s))` : ''}${data.claude_note ? ` — ${data.claude_note}` : ''}`)
  },

  async note(ctx, [id, text]) {
    requireInbox(ctx)
    await getInbox(ctx, id)
    if (!text) fail("Give the note text, e.g. note <id> 'Which shop is this?'")
    await setInbox(ctx, id, { claude_note: text })
    console.log(`Note left on ${id}: ${text}`)
  },
}

const [cmd, ...args] = process.argv.slice(2)
if (!commands[cmd]) fail('Commands: ' + Object.keys(commands).join(', ') + ' — see the top of this file for usage.')
connect().then(ctx => commands[cmd](ctx, args)).catch(e => fail(e.message || String(e)))
