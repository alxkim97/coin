# Supabase Setup for Coin

Coin reuses the same Supabase project as Ledger and NutriLog:
- Project: **lifelog** (`jpsisvaprkrcyvwnmasb`)
- URL: `https://jpsisvaprkrcyvwnmasb.supabase.co`

Sign in with the same email/password you already use for Ledger — same `auth.users` table, no new account needed.

## One-time setup

Open the [Supabase SQL Editor](https://supabase.com/dashboard/project/jpsisvaprkrcyvwnmasb/sql/new) and run:

```sql
-- Transactions: one row per transaction (not a single JSON blob per user).
-- This avoids the "last save wins, silently overwrites the other device's edits"
-- class of bug that Ledger's full-blob-replace sync had.
create table if not exists coin_transactions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  date date not null,
  type text not null check (type in ('income','expense')),
  amount numeric not null check (amount > 0),
  category text not null,
  subcategory text,
  notes text,
  budget_type text,
  created_at timestamptz not null default now()
);
alter table coin_transactions enable row level security;
create policy "own rows" on coin_transactions for all
  using (auth.uid() = user_id) with check (auth.uid() = user_id);
create index if not exists coin_transactions_user_date_idx on coin_transactions(user_id, date desc);

-- Budgets: one row per category with a monthly limit.
create table if not exists coin_budgets (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  category text not null,
  monthly_limit numeric not null default 0,
  budget_type text,
  primary key (user_id, category)
);
alter table coin_budgets enable row level security;
create policy "own rows" on coin_budgets for all
  using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- Repeat purchases: either an auto-posting schedule (mode='auto', posts a real
-- row to coin_transactions on its own when its next_due date arrives) or a
-- quick-pick shortcut (mode='quick', just prefills the Add form — nothing
-- automatic). One table for both since they're the same shape of data.
create table if not exists coin_recurring (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  type text not null check (type in ('income','expense')),
  category text not null,
  subcategory text,
  amount numeric not null check (amount > 0),
  notes text,
  mode text not null check (mode in ('auto','quick')),
  frequency text check (frequency in ('daily','weekly','monthly','quarterly','annually')),
  next_due date,
  active boolean not null default true,
  created_at timestamptz not null default now()
);
alter table coin_recurring enable row level security;
create policy "own rows" on coin_recurring for all
  using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- Net worth check-ins: a periodic manual snapshot (cash + invested), not a
-- per-asset ledger — logged like a check-in, charted over time in Analysis.
create table if not exists coin_networth (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  date date not null,
  cash numeric not null default 0,
  invested numeric not null default 0,
  notes text,
  created_at timestamptz not null default now()
);
alter table coin_networth enable row level security;
create policy "own rows" on coin_networth for all
  using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- Per-account breakdown for a check-in (e.g. "KBANK Savings", "GLD") — the
-- checkin's cash/invested columns above stay as a computed rollup of these,
-- so nothing that reads them (the Analysis chart, Projection) has to change.
-- No user_id column here — RLS is scoped via the parent checkin row instead.
create table if not exists coin_networth_items (
  id uuid primary key default gen_random_uuid(),
  checkin_id uuid not null references coin_networth(id) on delete cascade,
  name text not null,
  category text not null check (category in ('cash', 'invested')),
  value numeric not null default 0
);
alter table coin_networth_items enable row level security;
create policy "own rows via checkin" on coin_networth_items for all
  using (exists (select 1 from coin_networth n where n.id = checkin_id and n.user_id = auth.uid()))
  with check (exists (select 1 from coin_networth n where n.id = checkin_id and n.user_id = auth.uid()));
```

## Usage

1. Run `npm run dev` (or open the deployed URL) and sign in with your existing Ledger account.
2. If it's a brand new Supabase account, "Create one" first — you'll get a confirmation email.
3. Every add/edit/delete writes straight to `coin_transactions` — no manual sync step, no local file to export.

## Adding repeat purchases (2026-08-07)

If you set up Coin before this date, run the `coin_recurring` block above once in the SQL Editor — it's additive, won't touch existing data. Manage repeat purchases from Settings → Repeat Purchases.

## Adding net worth check-ins (2026-08-10)

Run the `coin_networth` block above once — additive, won't touch existing data. Manage check-ins from Settings → Net Worth; the trend shows up under Analysis once you've logged at least one.

## Adding the Insurance net worth category (2026-08-14)

Run this once — additive, existing "cash"/"invested" rows are untouched:

```sql
alter table coin_networth_items drop constraint coin_networth_items_category_check;
alter table coin_networth_items add constraint coin_networth_items_category_check
  check (category in ('cash', 'invested', 'insurance'));
```

Adds a third net worth account category for things like an insurance policy's cash/surrender value (e.g. "Tokio Marine Cash Value") — it's real money, but it's neither spendable cash nor a market investment, so it gets its own bucket instead of being miscounted as either. Shows as its own line on the dashboard widget and its own line in the Analysis Net Worth chart once you log at least one.

## Adding multi-asset net worth (2026-08-10)

Run the `coin_networth_items` block above once — additive, won't touch existing data or the `coin_networth` table's own columns. A check-in now records a list of named accounts (e.g. "KBANK Savings", "GLD") instead of two lump sums; older check-ins made before this date have no items and keep showing their original cash/invested breakdown.

## Adding the credit-card flag (2026-08-13)

Run this once — additive, existing rows default to `false`:

```sql
alter table coin_transactions add column if not exists is_credit_card boolean not null default false;
```

Marks whether an expense was paid on a credit card, so a card's own autopay/statement entry can be told apart from purchases already logged individually. Toggle it from the "Paid via credit card" checkbox on Add/Edit Transaction; a 💳 shows next to flagged transactions in History.

## Adding the credit-card flag to repeat purchases (2026-08-14)

Run this once — additive, existing rows default to `false`:

```sql
alter table coin_recurring add column if not exists is_credit_card boolean not null default false;
```

Lets a repeat purchase (Settings → Repeat Purchases, or the checkbox on Add Transaction) carry the same flag, so transactions it auto-posts show the 💳 badge too.

## Adding the "Remind" repeat-purchase mode (2026-09-02)

Run this once — additive, existing Automatic/Quick Pick rows are untouched (`installments_paid` defaults to 0, `installments_total` to null so nothing auto-stops unless you set it):

```sql
alter table coin_recurring drop constraint coin_recurring_mode_check;
alter table coin_recurring add constraint coin_recurring_mode_check
  check (mode in ('auto', 'quick', 'remind'));
alter table coin_recurring add column if not exists installments_total integer;
alter table coin_recurring add column if not exists installments_paid integer not null default 0;
```

A third repeat-purchase mode for anything that shouldn't silently post itself (Auto) or wait to be manually picked (Quick) — a due or overdue item shows up under **Bills Due** on the Dashboard instead, where you confirm the amount and date and tap Mark Paid. Handles three cases the old modes didn't: a card autopay that can fail (so the date arriving doesn't necessarily mean it was paid), a utility bill whose due date shifts cycle to cycle (the amount/date are editable at confirm time, not locked to what was typed when the reminder was created), and a fixed-term installment like a 0%-interest purchase plan — set `installments_total` (e.g. 10) and it auto-deactivates once that many payments are confirmed, instead of reminding forever.

## Adding the Shopee flag (2026-08-18)

Run this once — additive, existing rows default to `false`:

```sql
alter table coin_transactions add column if not exists is_shopee boolean not null default false;
alter table coin_recurring add column if not exists is_shopee boolean not null default false;
```

Marks whether an expense was bought via Shopee, same pattern as the credit-card flag. Toggle it from the "Bought via Shopee" checkbox on Add/Edit Transaction and on Repeat Purchases; a 🛍️ shows next to flagged transactions in History, and a repeat purchase carries the flag through to whatever it auto-posts.

## Adding Claude-suggested transactions (2026-10-07)

Run this once — additive, new table only:

```sql
create table if not exists coin_suggestions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  type text not null check (type in ('income','expense')),
  amount numeric not null check (amount > 0),
  category text not null,
  subcategory text,
  notes text,
  date date not null,
  is_credit_card boolean not null default false,
  is_shopee boolean not null default false,
  budget_type text,
  source_note text,
  status text not null default 'pending' check (status in ('pending','accepted','declined')),
  created_at timestamptz not null default now()
);
alter table coin_suggestions enable row level security;
create policy "own rows" on coin_suggestions for all
  using (auth.uid() = user_id) with check (auth.uid() = user_id);
create index if not exists coin_suggestions_user_status_idx on coin_suggestions(user_id, status);
```

Lets Claude propose a transaction (e.g. from a bank-statement reconciliation) without ever writing to `coin_transactions` directly. Shows up as a **Suggestions** card on the Dashboard — Accept posts it as a real transaction through your own session, Decline just removes it. Claude authenticates via a session saved by `scripts/save-session.js` (you run that yourself — your password is never seen by Claude), then writes rows with `scripts/suggest.js`. That saved session technically carries the same access your login does (Supabase can't scope a session to one table), so `.coin-session.json` is gitignored and should be treated like a saved browser session — delete it any time to revoke access.

## Adding free-form tags to transactions (2026-09-27)

Run this once — additive, existing rows default to an empty array:

```sql
alter table coin_transactions add column if not exists tags text[] not null default '{}';
```

Optional free-text labels on a transaction (e.g. "reimbursable", a trip name), separate from the fixed `category`/`subcategory` fields. Collapsed behind a "+ Add tags" link on Add/Edit Transaction so it doesn't add visual weight to the common case of not using them. Searchable from Transactions' existing filter box, and included in the CSV/JSON exports.

## Adding savings goals (2026-09-27)

Run this once — a new table, doesn't touch anything existing:

```sql
create table coin_goals (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name text not null,
  target_amount numeric not null,
  target_date date,
  current_amount numeric not null default 0,
  linked_account text, -- optional: matches a net-worth item name for auto-tracked progress
  created_at timestamptz not null default now()
);
alter table coin_goals enable row level security;
create policy "own rows" on coin_goals for all
  using (auth.uid() = user_id) with check (auth.uid() = user_id);
```

Sinking funds / savings targets (Settings → Goals, and a Dashboard widget). Progress either comes from `current_amount`, which you update by hand, or — if `linked_account` names one of your net-worth accounts — from that account's latest logged value, same lookup Analysis's Net Worth section already uses.

## Adding receipt photo attachments (2026-09-27)

Run this once — a new private Storage bucket plus one new column:

```sql
insert into storage.buckets (id, name, public) values ('receipts', 'receipts', false);
create policy "own receipt files" on storage.objects for all
  using (bucket_id = 'receipts' and (storage.foldername(name))[1] = auth.uid()::text)
  with check (bucket_id = 'receipts' and (storage.foldername(name))[1] = auth.uid()::text);

alter table coin_transactions add column if not exists receipt_path text;
```

Private bucket (these are financial documents) — every object lives under `<user_id>/...`, and the policy scopes access to that folder matching `auth.uid()`, same ownership model as every table's RLS policy above but for Storage objects instead of rows. The app fetches images via a short-lived signed URL, never a public one.

## Adding budget threshold push alerts (2026-09-27)

Run this once — two new tables:

```sql
create table coin_push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  created_at timestamptz not null default now()
);
alter table coin_push_subscriptions enable row level security;
create policy "own rows" on coin_push_subscriptions for all
  using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- Written only by api/check-budget-alerts.js via the service-role key, which
-- bypasses RLS regardless — enabled with no policies so anon/authenticated
-- clients are flat-out denied instead of implicitly allowed (Supabase Studio
-- flags a table with RLS off as a warning when you run this; choose "Run and
-- enable RLS" rather than "Run without RLS").
create table coin_budget_alerts_sent (
  user_id uuid not null,
  category text not null,
  month text not null, -- 'YYYY-MM'
  sent_at timestamptz not null default now(),
  primary key (user_id, category, month)
);
alter table coin_budget_alerts_sent enable row level security;
```

A daily Vercel Cron job (`api/check-budget-alerts.js`) checks everyone's current-month spend per category against `coin_budgets.monthly_limit` and sends a push notification the first time a category crosses 90% or 100% that month — `coin_budget_alerts_sent` is just a dedupe log so it doesn't repeat.

**This needs real setup before it does anything** (same relationship the AI Q&A feature has with `OPENAI_API_KEY` — the code ships regardless, it just won't send anything until these are done):

1. Generate a VAPID key pair: `npx web-push generate-vapid-keys`
2. In Vercel (Project Settings → Environment Variables), set: `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` (e.g. `mailto:you@example.com`), `SUPABASE_SERVICE_ROLE_KEY` (Supabase dashboard → Project Settings → API → service_role key — never expose this client-side), `CRON_SECRET` (any random string — Vercel sends it back as the cron request's own Bearer token automatically once set)
3. Put the same `VAPID_PUBLIC_KEY` value into `src/views/settings.js`'s subscribe flow (it's a public key, safe client-side, but still not hardcoded there yet as of this migration — see that file)
4. Deploy — `vercel.json`'s `crons` entry picks it up automatically

## Adding projection events (2026-10-09)

Run this once — a new table, doesn't touch anything existing:

```sql
create table coin_projection_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name text not null,
  kind text not null check (kind in ('income', 'expense')),
  amount numeric not null check (amount >= 0),
  frequency text not null default 'once' check (frequency in ('once', 'monthly', 'yearly')),
  start_month date not null, -- 1st of the month the event starts
  end_month date,            -- optional last month for monthly/yearly events
  notes text,
  created_at timestamptz not null default now()
);
alter table coin_projection_events enable row level security;
create policy "own rows" on coin_projection_events for all
  using (auth.uid() = user_id) with check (auth.uid() = user_id);
```

Desktop Projection page: your own one-off or repeating money events (a renovation, rent income starting, an annual bonus) layered on top of the run-rate projection. Without this table the page still works from the run-rate alone and shows a setup note instead of the events list.

## Claude access — suggest, time-boxed editing, activity log (2026-10-10)

Paste only this block (not the sections above it). Safe to run more than once — new tables/functions plus extra policies; nothing existing is changed or removed:

```sql
-- Who may act on whose data. Claude gets its OWN Coin account (never your
-- login); this row is what lets that account see/suggest/edit your rows.
create table if not exists coin_delegates (
  owner_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  delegate_id uuid not null references auth.users(id) on delete cascade,
  delegate_email text not null,
  can_suggest boolean not null default true,
  edit_until timestamptz, -- direct editing allowed until this moment; null/past = off
  edit_note text,         -- what the window is for, e.g. "September KBank statement"
  created_at timestamptz not null default now(),
  primary key (owner_id, delegate_id)
);
alter table coin_delegates enable row level security;
drop policy if exists "owner manages" on coin_delegates;
create policy "owner manages" on coin_delegates for all
  using (auth.uid() = owner_id) with check (auth.uid() = owner_id);
drop policy if exists "delegate reads own grant" on coin_delegates;
create policy "delegate reads own grant" on coin_delegates for select
  using (auth.uid() = delegate_id);

create or replace function coin_can_read(owner uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from coin_delegates where owner_id = owner and delegate_id = auth.uid()
    and (can_suggest or edit_until > now()))
$$;
create or replace function coin_can_suggest(owner uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from coin_delegates where owner_id = owner and delegate_id = auth.uid() and can_suggest)
$$;
create or replace function coin_can_edit(owner uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from coin_delegates where owner_id = owner and delegate_id = auth.uid() and edit_until > now())
$$;

-- Connect a helper account by email (it must already be signed up).
create or replace function coin_add_delegate(helper_email text) returns uuid
language plpgsql security definer set search_path = public as $$
declare d uuid;
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;
  select id into d from auth.users where lower(email) = lower(trim(helper_email));
  if d is null then raise exception 'No Coin account with that email — create it first'; end if;
  if d = auth.uid() then raise exception 'That is your own account — use a separate one for Claude'; end if;
  insert into coin_delegates (owner_id, delegate_id, delegate_email)
    values (auth.uid(), d, lower(trim(helper_email)))
    on conflict (owner_id, delegate_id) do update set can_suggest = true;
  return d;
end $$;
revoke all on function coin_add_delegate(text) from public, anon;
grant execute on function coin_add_delegate(text) to authenticated;

-- Transactions: read while suggesting or editing; write only inside the window.
drop policy if exists "delegate read" on coin_transactions;
create policy "delegate read" on coin_transactions for select using (coin_can_read(user_id));
drop policy if exists "delegate insert" on coin_transactions;
create policy "delegate insert" on coin_transactions for insert with check (coin_can_edit(user_id));
drop policy if exists "delegate update" on coin_transactions;
create policy "delegate update" on coin_transactions for update using (coin_can_edit(user_id)) with check (coin_can_edit(user_id));
drop policy if exists "delegate delete" on coin_transactions;
create policy "delegate delete" on coin_transactions for delete using (coin_can_edit(user_id));

-- Suggestions can now propose edits and deletes, not just new entries.
alter table coin_suggestions add column if not exists action text not null default 'add'
  check (action in ('add', 'edit', 'delete'));
alter table coin_suggestions add column if not exists target_id uuid references coin_transactions(id) on delete cascade;
alter table coin_suggestions add column if not exists tags text[];
drop policy if exists "delegate suggests" on coin_suggestions;
create policy "delegate suggests" on coin_suggestions for all
  using (coin_can_suggest(user_id)) with check (coin_can_suggest(user_id));

-- Every change a helper makes to a transaction is logged automatically, so
-- it can be reviewed and undone. Helpers can't read or alter the log.
create table if not exists coin_delegate_log (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  actor_id uuid not null,
  action text not null, -- insert | update | delete
  txn_id uuid not null,
  before jsonb,
  after jsonb,
  undone_at timestamptz,
  created_at timestamptz not null default now()
);
alter table coin_delegate_log enable row level security;
drop policy if exists "owner reads" on coin_delegate_log;
create policy "owner reads" on coin_delegate_log for select using (auth.uid() = owner_id);
drop policy if exists "owner marks undone" on coin_delegate_log;
create policy "owner marks undone" on coin_delegate_log for update
  using (auth.uid() = owner_id) with check (auth.uid() = owner_id);

create or replace function coin_log_delegate_change() returns trigger
language plpgsql security definer set search_path = public as $$
declare owner uuid := coalesce(new.user_id, old.user_id);
begin
  if auth.uid() is null or auth.uid() = owner then return null; end if;
  insert into coin_delegate_log (owner_id, actor_id, action, txn_id, before, after)
  values (owner, auth.uid(), lower(tg_op), coalesce(new.id, old.id),
    case when tg_op <> 'INSERT' then to_jsonb(old) end,
    case when tg_op <> 'DELETE' then to_jsonb(new) end);
  return null;
end $$;
drop trigger if exists coin_transactions_delegate_log on coin_transactions;
create trigger coin_transactions_delegate_log after insert or update or delete on coin_transactions
  for each row execute function coin_log_delegate_change();
```

Lets Claude help log and fix transactions **through its own Coin account**, never your login. Settings → Claude access connects that account and controls it: **Suggest** (read transactions and propose adds/edits/deletes you Accept or Decline on the Dashboard) and **Direct editing** for a window you choose (1 hour, rest of today, 24 hours) — when the window ends the database itself refuses its writes. Every direct change shows in Settings → Claude activity with an Undo button. The helper account sees transactions and suggestions only — not budgets, net worth, goals, receipts, or settings (until the 2026-12-22 block below, which adds read-only access to those). Removing it in Settings revokes everything immediately.

Setup: create the helper account (sign out, "Create one", use an address like `you+claude@gmail.com`), sign back in as yourself, connect it in Settings, then run `node scripts/save-session.js` **yourself** and sign in as the helper — the script refuses to save your main account.

## One-time data migration

To bring over your existing 1,416 transactions from Ledger's `manual logs/ledger-import-all.json`, see `scripts/migrate.js` in this repo.

## Plan page (2026-12-01)

Paste once. Safe to run more than once. Adds the one-row plan settings table and a `tag` on Projection events (`reno` = counts against the reno cap, `invest` = money moved into investments, not spent):

```sql
create table if not exists coin_plan (
  user_id uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  name text not null default 'Plan',
  start_month date not null,          -- 1st of the plan's first month
  months integer not null default 36,
  monthly_income numeric not null default 0,
  cash_floor numeric not null default 0,
  reno_cap numeric,
  start_cash numeric not null default 0,
  start_invested numeric not null default 0,
  start_insurance numeric not null default 0,
  insurance_growth numeric not null default 0, -- per year, added monthly
  savings_rate numeric not null default 0,     -- 0.0125 = 1.25% a year
  invest_return numeric not null default 0.05,
  card_topup_day integer check (card_topup_day between 1 and 28),
  card_note text,
  updated_at timestamptz not null default now()
);
alter table coin_plan enable row level security;
drop policy if exists "own rows" on coin_plan;
create policy "own rows" on coin_plan for all
  using (auth.uid() = user_id) with check (auth.uid() = user_id);

alter table coin_projection_events add column if not exists tag text;
alter table coin_projection_events drop constraint if exists coin_projection_events_tag_check;
alter table coin_projection_events add constraint coin_projection_events_tag_check
  check (tag is null or tag in ('reno', 'invest'));
```

Without this the Plan page shows a setup note and everything else works as before.

## Claude inbox — snap a slip, Claude logs it (2026-12-02, v0.9.0)

Images you add on the Dashboard (slips, receipts, K PLUS or bank screens) wait in an inbox for Claude.
Files go to the existing private `receipts` bucket under `<your id>/inbox/<uuid>.jpg`, so when Claude
logs one, the transaction's `receipt_path` simply points at that file — nothing is copied.
(`sweepOrphanReceipts` lists only the top folder, so inbox files are never swept.)

Claude's helper (Settings → Claude access → **Can read the inbox**):
- may see inbox items and download their images while the switch is on;
- may change only `status` (waiting/suggested/done), `txn_ids`, `claude_note` and `done_at`, and only
  while it can suggest or has an editing window — a guard trigger refuses anything else;
- marking an item done **without** logging a transaction is written to Claude activity, with Undo.

Paste only this block. Safe to re-run. Needs the 2026-10-10 "Claude access" block and the receipts bucket first.

```sql
alter table coin_delegates add column if not exists can_read_inbox boolean not null default false;

create or replace function coin_can_read_inbox(owner uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from coin_delegates where owner_id = owner and delegate_id = auth.uid() and can_read_inbox)
$$;

create table if not exists coin_inbox (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  path text not null unique,          -- receipts bucket: <user_id>/inbox/<uuid>.jpg
  note text,                          -- yours, e.g. "lunch with Chet, I paid half"
  status text not null default 'waiting' check (status in ('waiting', 'suggested', 'done')),
  txn_ids uuid[] not null default '{}',
  claude_note text,                   -- Claude's, e.g. "already logged on 12 Nov"
  created_at timestamptz not null default now(),
  done_at timestamptz
);
create index if not exists coin_inbox_user_idx on coin_inbox (user_id, status, created_at desc);
alter table coin_inbox enable row level security;

drop policy if exists "own rows" on coin_inbox;
create policy "own rows" on coin_inbox for all to authenticated
  using (auth.uid() = user_id) with check (auth.uid() = user_id);
drop policy if exists "delegate read" on coin_inbox;
create policy "delegate read" on coin_inbox for select to authenticated
  using (coin_can_read_inbox(user_id));
drop policy if exists "delegate update" on coin_inbox;
create policy "delegate update" on coin_inbox for update to authenticated
  using (coin_can_read_inbox(user_id) and (coin_can_suggest(user_id) or coin_can_edit(user_id)))
  with check (coin_can_read_inbox(user_id) and (coin_can_suggest(user_id) or coin_can_edit(user_id)));

-- A helper may only change status, txn_ids, claude_note and done_at.
create or replace function coin_inbox_guard() returns trigger
language plpgsql as $$
begin
  if auth.uid() is distinct from old.user_id then
    if (new.id, new.user_id, new.path, new.note, new.created_at)
       is distinct from (old.id, old.user_id, old.path, old.note, old.created_at) then
      raise exception 'Only status, txn_ids, claude_note and done_at can be changed';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists coin_inbox_guard on coin_inbox;
create trigger coin_inbox_guard before update on coin_inbox
  for each row execute function coin_inbox_guard();

-- A helper marking an item done WITHOUT logging a transaction ("already
-- logged") goes to Claude activity, so it can be undone. Logging one is
-- already recorded by the coin_transactions trigger.
create or replace function coin_inbox_log_delegate() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or auth.uid() = new.user_id then return null; end if;
  if new.status = 'done' and old.status <> 'done' and new.txn_ids = old.txn_ids then
    insert into coin_delegate_log (owner_id, actor_id, action, txn_id, before, after)
    values (new.user_id, auth.uid(), 'inbox', new.id, to_jsonb(old), to_jsonb(new));
  end if;
  return null;
end $$;
drop trigger if exists coin_inbox_delegate_log on coin_inbox;
create trigger coin_inbox_delegate_log after update on coin_inbox
  for each row execute function coin_inbox_log_delegate();

-- Suggestions can carry the image they were made from.
alter table coin_suggestions add column if not exists receipt_path text;
alter table coin_suggestions add column if not exists inbox_id uuid references coin_inbox(id) on delete set null;

-- Files: your own folder is already covered by "own receipt files". The helper
-- may only download a file whose inbox row it can see.
drop policy if exists "coin inbox delegate read" on storage.objects;
create policy "coin inbox delegate read" on storage.objects for select to authenticated
  using (bucket_id = 'receipts' and exists (
    select 1 from public.coin_inbox i
    where i.path = storage.objects.name and public.coin_can_read_inbox(i.user_id)));
```

If the `storage.objects` policy fails with "must be owner of table objects", create it in
Dashboard → Storage → Policies instead (same condition).

**Check (read-only).** Expect `delegate read`, `delegate update`, `own rows`, then the storage policy.

```sql
select policyname from pg_policies where schemaname = 'public' and tablename = 'coin_inbox' order by 1;
select policyname from pg_policies where schemaname = 'storage' and policyname = 'coin inbox delegate read';
```

## Claude helper reads everything + marks bills paid (2026-12-22)

Paste only this block. Safe to re-run. Needs the 2026-10-10 "Claude access" block first.

The helper may now **read** your budgets, bills, net-worth check-ins (with their accounts), goals,
projection events and Plan, while it can suggest or has an editing window. It still cannot change
any of them. The only new write is `coin_mark_bill_paid`: inside an editing window it can mark a
Remind bill paid (due date moves on, installment count goes up, a finished installment plan
switches off), which is what it does when a statement shows the charge, e.g. J.I.B. on the card.
Push subscriptions, alert history and Claude activity stay owner-only.

```sql
drop policy if exists "delegate read" on coin_budgets;
create policy "delegate read" on coin_budgets for select using (coin_can_read(user_id));
drop policy if exists "delegate read" on coin_recurring;
create policy "delegate read" on coin_recurring for select using (coin_can_read(user_id));
drop policy if exists "delegate read" on coin_networth;
create policy "delegate read" on coin_networth for select using (coin_can_read(user_id));
drop policy if exists "delegate read" on coin_networth_items;
create policy "delegate read" on coin_networth_items for select
  using (exists (select 1 from coin_networth n where n.id = checkin_id and coin_can_read(n.user_id)));
drop policy if exists "delegate read" on coin_goals;
create policy "delegate read" on coin_goals for select using (coin_can_read(user_id));
drop policy if exists "delegate read" on coin_projection_events;
create policy "delegate read" on coin_projection_events for select using (coin_can_read(user_id));
drop policy if exists "delegate read" on coin_plan;
create policy "delegate read" on coin_plan for select using (coin_can_read(user_id));

-- Same rule as the app's Mark paid (computeMarkPaid): next due = paid date + one period,
-- clamped to month end; the transaction itself is logged separately (helper `add`).
create or replace function coin_mark_bill_paid(bill_id uuid, paid_on date) returns coin_recurring
language plpgsql security definer set search_path = public as $$
declare r coin_recurring; paid integer; step interval;
begin
  select * into r from coin_recurring where id = bill_id;
  if r.id is null then raise exception 'No such bill'; end if;
  if auth.uid() is distinct from r.user_id and not coin_can_edit(r.user_id) then
    raise exception 'No editing window open';
  end if;
  if r.mode <> 'remind' or not r.active then raise exception 'Not an active Remind bill'; end if;
  paid := coalesce(r.installments_paid, 0) + 1;
  step := case r.frequency when 'daily' then interval '1 day' when 'weekly' then interval '7 days'
    when 'quarterly' then interval '3 months' when 'annually' then interval '12 months' else interval '1 month' end;
  update coin_recurring set
    next_due = (paid_on + step)::date,
    installments_paid = paid,
    active = not (r.installments_total is not null and paid >= r.installments_total)
  where id = bill_id returning * into r;
  return r;
end $$;
revoke all on function coin_mark_bill_paid(uuid, date) from public, anon;
grant execute on function coin_mark_bill_paid(uuid, date) to authenticated;
```

Helper commands: `plan`, `checkins [--n 3]`, `bills [--all]`, `events`, `budgets`, `goals`,
`bill-paid <billId> [--date YYYY-MM-DD]`.

## Card due warning + helper fills check-ins (2026-12-22, v0.10.0)

Paste only this block. Safe to re-run. Needs the Plan page and the 2026-12-22 helper block first.

- **Card due warning:** Plan settings get *Card statement day* (10), *Card due day* (25) and *Warn days
  before due* (3). From 3 days before the due date both dashboards show a banner with the card spending
  logged for that statement cycle, and the daily cron (18:00 Bangkok) sends one push notification per
  due date. Empty *Card due day* switches it off.
- **Check-ins from statements:** inside an editing window the helper may add or change net-worth
  check-ins and their accounts (`checkin-set`), so balances read off bank statements land in Coin
  without retyping. It still cannot delete them.

```sql
alter table coin_plan add column if not exists card_statement_day integer default 10;
alter table coin_plan add column if not exists card_due_day integer default 25;
alter table coin_plan add column if not exists card_warn_days integer default 3;

drop policy if exists "delegate insert" on coin_networth;
create policy "delegate insert" on coin_networth for insert with check (coin_can_edit(user_id));
drop policy if exists "delegate update" on coin_networth;
create policy "delegate update" on coin_networth for update
  using (coin_can_edit(user_id)) with check (coin_can_edit(user_id));
drop policy if exists "delegate insert" on coin_networth_items;
create policy "delegate insert" on coin_networth_items for insert
  with check (exists (select 1 from coin_networth n where n.id = checkin_id and coin_can_edit(n.user_id)));
drop policy if exists "delegate update" on coin_networth_items;
create policy "delegate update" on coin_networth_items for update
  using (exists (select 1 from coin_networth n where n.id = checkin_id and coin_can_edit(n.user_id)))
  with check (exists (select 1 from coin_networth n where n.id = checkin_id and coin_can_edit(n.user_id)));
```

## Reno page (2026-12-22, v0.11.0)

Paste once. Safe to re-run (the starting items go in only while the table is empty). The desktop **Reno** page tracks the Room 806 renovation item by item: my share, what I paid, what is left and when, against the Plan cap and the cash floor. The helper can read and, inside an editing window, add or change items.

```sql
create table if not exists coin_reno_items (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  sort integer not null default 0,
  grp text,
  name text not null,
  kind text not null default 'bought' check (kind in ('contract', 'bought', 'estimate', 'yearly')),
  total numeric not null default 0,
  share numeric not null default 0.7 check (share > 0 and share <= 1),
  i_paid numeric not null default 0,
  paid_by text,
  status text,
  pay_month date,
  spread_months integer not null default 1 check (spread_months >= 1),
  note text,
  created_at timestamptz not null default now()
);
alter table coin_reno_items enable row level security;
drop policy if exists "own rows" on coin_reno_items;
create policy "own rows" on coin_reno_items for all
  using (auth.uid() = user_id) with check (auth.uid() = user_id);
drop policy if exists "delegate read" on coin_reno_items;
create policy "delegate read" on coin_reno_items for select using (coin_can_read(user_id));
drop policy if exists "delegate write" on coin_reno_items;
create policy "delegate write" on coin_reno_items for all
  using (coin_can_edit(user_id)) with check (coin_can_edit(user_id));

-- Starting items (22 Dec 2026), only if the table is still empty for you.
insert into coin_reno_items (user_id, sort, grp, name, kind, total, share, i_paid, paid_by, status, pay_month, spread_months, note)
select 'aeb93db9-5b0c-4cd9-aefd-1b8a4cc31248'::uuid, v.* from (values
  (1, 'Contractor (Kob)', 'Stage 1: demolition + wallpaper', 'contract', 35000, 0.7, 35000, 'Me', 'Paid', date '2027-01-01', 1, 'I paid all 35,000 (7 Oct, 9 Oct, 2 Nov); parents give back 10,500'),
  (2, 'Contractor (Kob)', 'Stage 2: walls, tiles, wiring', 'contract', 25000, 0.7, 25000, 'Me', 'Paid', date '2027-01-01', 1, 'I paid all 25,000 (12-13 Nov); parents give back 7,500'),
  (3, 'Contractor (Kob)', 'Stage 3: plumbing + paint', 'contract', 25000, 0.7, 17500, 'Me + parents', 'Paid', null, 1, 'My 17,500 on 29 Nov; parents paid 7,500 direct'),
  (4, 'Contractor (Kob)', 'Stage 4: doors', 'contract', 25000, 0.7, 0, 'Parents first', 'Repay parents', date '2026-12-01', 1, 'Part of the 43,043 repayment'),
  (5, 'Contractor (Kob)', 'Stage 5: lights + clean-up', 'contract', 20000, 0.7, 0, 'Parents first', 'Repay parents', date '2026-12-01', 1, 'Part of the 43,043 repayment'),
  (10, 'Appliances', '3 air-conditioners + fridge', 'bought', 69248, 0.7, 0, 'Mom', 'Paid Jun 2026', date '2027-01-01', 6, 'Check: my 27 Jun note says 61,698 (AC 52,978 + fridge 8,720)'),
  (11, 'Appliances', 'Ceiling and wall lights', 'bought', 6760, 0.7, 0, 'Mom', 'Paid', date '2027-01-01', 6, null),
  (12, 'Appliances', 'Teka microwave', 'bought', 1990, 0.7, 0, 'Mom', 'Paid', date '2027-01-01', 6, null),
  (13, 'Appliances', 'IKEA TILLREDA induction hob', 'bought', 3590, 0.7, 0, 'Parents first', 'Ordered', date '2026-12-01', 1, 'Fixed price; part of the 43,043 repayment'),
  (14, 'Appliances', 'Washer (max 55 cm deep)', 'bought', 12900, 0.7, 0, 'Parents first', 'Ordered', date '2026-12-01', 1, 'Placeholder price (Toshiba); part of the 43,043 repayment'),
  (15, 'Floor', 'Woodlife SPC 5507, 54 m2', 'bought', 31860, 0.7, 0, 'Mom', 'Deposit paid', date '2027-01-01', 6, 'Deposit 15,930 on 14 Nov, balance after install'),
  (16, 'Kitchen', 'Counters + hanging cabinet (Kitzcho)', 'bought', 81637, 0.7, 0, 'Mom', 'Paid', date '2027-01-01', 6, 'Includes 2,500 installation'),
  (17, 'Kitchen', 'Sink, 1 bowl', 'bought', 3790.5, 0.7, 0, 'Mom', 'Paid', date '2027-01-01', 6, null),
  (18, 'Other', 'Furniture moving and repair', 'bought', 8000, 0.7, 0, 'Mom', 'Paid', date '2027-01-01', 6, null),
  (19, 'Other', 'Wall tiles + trim', 'bought', 3897, 0.7, 0, 'Mom', 'Paid', date '2027-01-01', 6, null),
  (30, 'Bathroom', 'Toilet, basin + vanity, shower, water heater, mirror cabinet', 'estimate', 29000, 0.7, 0, null, 'Estimate', date '2027-02-01', 1, 'Works banned 1 Dec - 31 Jan'),
  (31, 'Furniture', 'Beds + mattresses (2 bedrooms)', 'estimate', 30000, 0.7, 0, null, 'Estimate', date '2027-02-01', 1, null),
  (32, 'Furniture', 'Curtains / blinds', 'estimate', 12000, 0.7, 0, null, 'Estimate', date '2027-02-01', 1, null),
  (33, 'Furniture', 'Wardrobes, sofa, dining set, TV stand', 'estimate', 40000, 0.7, 0, null, 'Estimate', date '2027-03-01', 1, null),
  (34, 'Kitchen', 'Cooker hood + counter wall panel', 'estimate', 9000, 0.7, 0, null, 'Estimate', date '2027-02-01', 1, null),
  (35, 'Kitchen', 'Kitchenware + extra lamps', 'estimate', 9000, 0.7, 0, null, 'Estimate', date '2027-03-01', 1, null),
  (36, 'Contingency', 'Left under the 500,000 cap', 'estimate', 17327.5, 0.7, 0, null, 'Reserve', date '2027-03-01', 1, null),
  (50, 'Condo', 'Condo yearly fee (806, 102, 103, 104)', 'yearly', 30000, 1, 0, 'Me', 'Amount to be agreed', date '2026-12-01', 1, 'I pay all of it, no 70/30; Mom asked 22 Dec, early January')
) as v(sort, grp, name, kind, total, share, i_paid, paid_by, status, pay_month, spread_months, note)
where not exists (select 1 from coin_reno_items where user_id = 'aeb93db9-5b0c-4cd9-aefd-1b8a4cc31248'::uuid);
```
