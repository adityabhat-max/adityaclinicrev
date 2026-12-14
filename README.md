# Clinic-wise Sales Dashboard

Live version of the "Daily Report" Google Sheet, built on Zenoti data in Supabase (`sales_dash.collections`, synced every 30 min).

- Calculation rules (and the sheet bugs it reproduces): [SHEET_LOGIC.md](SHEET_LOGIC.md), [src/lib/compat.ts](src/lib/compat.ts)
- Engine: [src/lib/report.ts](src/lib/report.ts) — tests in `report.test.ts`
- Centers + default targets: [src/lib/centers.ts](src/lib/centers.ts) · Sales-owner roster: [src/lib/roster.ts](src/lib/roster.ts)
- Monthly targets are saved per location in `sales_dash.targets` (sales people in `sales_dash.person_targets`); unsaved locations use the defaults.

## Logins
Three accounts, configured by environment variables (password hashes only):
- **Owner** (`OWNER_EMAIL`) — everything the admin can do, and the only one who can change targets after they are saved.
- **Admin** (`ADMIN_EMAIL`) — views everything, saves each location's targets once, adds splits.
- **Viewer** (`VIEWER_EMAIL`) — view only.

Change a password: `node scripts/hash-password.cjs "new-password"` and put the output in `OWNER_PASSWORD_HASH` / `ADMIN_PASSWORD_HASH` / `VIEWER_PASSWORD_HASH`.

## Run locally
Requires Node.js 20+.
```
cp .env.example .env.local   # fill in the values
npm install
npm test
npm start                    # http://localhost:3000  (same as npm run dev)
```
Audit against the raw Zenoti data (every rupee accounted for): `npx tsx scripts/audit.ts [curFrom curTo cmpFrom cmpTo]`

## Deploy (Vercel)
1. Import the GitHub repo in Vercel (framework: Next.js, no build settings needed).
2. Project → Settings → Environment Variables: add every variable from `.env.example`
   (`DATABASE_URL`, `AUTH_SECRET`, `OWNER_*`, `ADMIN_*`, `VIEWER_*`, optional `SHEET_COMPAT` — empty = match the sheet, `off` = independent logic) with the values from your `.env.local`.
3. Deploy.

## Database permissions
The app's Postgres role needs:
```sql
grant usage on schema sales_dash to dashboard_ro;
grant select on all tables in schema sales_dash to dashboard_ro;
grant insert on sales_dash.targets to dashboard_ro;            -- admin saves targets (once per location)
-- (update/delete for the owner login: see "Per-location targets" below)

-- record of who submitted each month's targets and when
create table if not exists sales_dash.target_submissions (
  month        date primary key,
  submitted_by text not null,
  submitted_at timestamptz not null default now()
);
grant select, insert on sales_dash.target_submissions to dashboard_ro;

-- sales-person targets use the dashboard's roster (src/lib/roster.ts), which has people that are not in
-- sales_dash.sales_owners — drop the name check so every rostered person can get a target
alter table sales_dash.targets drop constraint if exists targets_sold_by_fkey;
```

Sales-person targets are stored in the same table (`center_id` null, `sold_by` = the roster name). They are
submitted together with the center targets, each center's people must add up to exactly the center target,
and they only appear in the dashboard's drill-down rows — they never change any center or total figure.

## Cross-branch 50/50 splits (setup, once)
When a client registered at one branch buys at another, the admin records the visiting branch's invoice on the
**50/50 Splits** tab; half of every payment line of that invoice moves from its seller to the chosen person at the
client's home branch. Splits are insert-only; cancelling stamps who/when/why and keeps the record.
```sql
create table if not exists sales_dash.invoice_splits (
  id            bigserial primary key,
  invoice_no    text not null,
  client_name   text,
  from_center   text not null,          -- Zenoti center of the invoice (snapshot)
  from_seller   text,                   -- seller(s) on the invoice (snapshot)
  to_center_id  text not null references sales_dash.centers(center_id),
  to_person     text not null,          -- roster name at the home branch
  share         numeric not null default 0.5 check (share = 0.5),
  invoice_total numeric not null,       -- amount paid when split (snapshot)
  note          text,
  created_by    text not null,
  created_at    timestamptz not null default now(),
  cancelled_by  text,
  cancelled_at  timestamptz,
  cancel_reason text
);
create unique index if not exists invoice_splits_active_uq on sales_dash.invoice_splits (invoice_no) where cancelled_at is null;
grant select, insert on sales_dash.invoice_splits to dashboard_ro;
grant usage on sequence sales_dash.invoice_splits_id_seq to dashboard_ro;
grant update (cancelled_by, cancelled_at, cancel_reason) on sales_dash.invoice_splits to dashboard_ro; -- cancel only
```
Until this table exists the tab shows "not set up" and the dashboard is unaffected. With no active splits every
figure is exactly what it was before this feature.

## Per-location targets and the owner login (setup, once)
Run in the Supabase SQL Editor (safe to run again):
```sql
-- sales people with targets, under a location (names typed as in Zenoti; matched without caring about case)
create table if not exists sales_dash.person_targets (
  id        bigserial primary key,
  month     date not null check (month = date_trunc('month', month)::date),
  center_id text not null references sales_dash.centers(center_id),
  name      text not null check (length(trim(name)) between 1 and 120),
  target    numeric not null check (target >= 0)
);
create unique index if not exists person_targets_uq on sales_dash.person_targets (month, lower(trim(name)));

-- who saved each location, and when (a saved location is locked for the admin)
create table if not exists sales_dash.target_location_saves (
  month     date not null,
  center_id text not null references sales_dash.centers(center_id),
  saved_by  text not null,
  saved_at  timestamptz not null default now(),
  primary key (month, center_id)
);

-- every change the owner makes to saved targets (old → new, who, when)
create table if not exists sales_dash.target_changes (
  id         bigserial primary key,
  month      date not null,
  center_id  text,
  name       text,             -- null = the location target itself
  old_target numeric,          -- null = added
  new_target numeric,          -- null = removed
  changed_by text not null,
  changed_at timestamptz not null default now()
);

grant select, insert on sales_dash.person_targets, sales_dash.target_location_saves, sales_dash.target_changes to dashboard_ro;
grant usage on sequence sales_dash.person_targets_id_seq, sales_dash.target_changes_id_seq to dashboard_ro;
-- the owner login replaces saved targets; the app only allows this for the owner, and logs it
grant update, delete on sales_dash.targets, sales_dash.person_targets to dashboard_ro;
grant update on sales_dash.target_location_saves to dashboard_ro;

-- Supabase turns on row-level security for new tables: let the app's role through (same as invoice_splits)
create policy dashboard_app on sales_dash.person_targets        for all to dashboard_ro using (true) with check (true);
create policy dashboard_app on sales_dash.target_location_saves for all to dashboard_ro using (true) with check (true);
create policy dashboard_app on sales_dash.target_changes        for all to dashboard_ro using (true) with check (true);
```
Until this is run, the Targets page still opens but saving says "not set up", and the dashboard is unaffected.

How targets work:
- Each location is saved on its own (or several at once with "Save all"). Admin: present month only, and a
  location is locked once saved.
- **Owner** (`OWNER_EMAIL`): can change any location's targets, saved or not, in any month of the present year.
  Every change is written to `sales_dash.target_changes`.
- Sales people are optional. When given, they must add up to exactly the location target. A person can only be
  under one location per month. They are display only: they never change a location's or the total's figures.

## Changing targets directly in the database
The owner login can change any target on the Targets page. If ever needed, they can also be changed in the Supabase SQL Editor, e.g.:
```sql
-- change one center
update sales_dash.targets t set target = 1000000
from sales_dash.centers c
where t.center_id = c.center_id and t.month = '2026-11-01' and c.zenoti_name = 'Ludhiana, Punjab';

-- change one sales person
update sales_dash.targets set target = 500000 where month = '2026-11-01' and sold_by = 'Vanita Pasbola - (VV)';

-- or reopen the whole month (centers AND people) so the admin can submit again
delete from sales_dash.targets where month = '2026-11-01';
delete from sales_dash.target_submissions where month = '2026-11-01';
```
The admin can only save targets for the present month.
