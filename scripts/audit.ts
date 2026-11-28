/**
 * Independent audit: checks the dashboard's figures against the raw Zenoti data in sales_dash.collections.
 * No Google Sheet involved. Every rupee must be accounted for.
 *
 * Usage: npx tsx scripts/audit.ts                       (the dashboard's default period)
 *        npx tsx scripts/audit.ts 2026-11-01 2026-11-27 2026-10-01 2026-10-27
 */
import { readFileSync } from "node:fs";
import postgres from "postgres";
import { buildReport, INTERNAL_PATTERN, isSplittableType, type SaleRow, type SplitLine } from "../src/lib/report";
import { compatFromEnv, FIXED } from "../src/lib/compat";
import { defaultPeriods, mergeRanges, yesterdayFor, type Range } from "../src/lib/dates";
import { CENTERS } from "../src/lib/centers";
import { buildLiveRoster, unplacedSellers } from "../src/lib/rosterCheck";

const env = readFileSync(".env.local", "utf8");
const url = env.split(/\r?\n/).find((l) => l.startsWith("DATABASE_URL="))!.slice(13).trim();
const sql = postgres(url, { prepare: false, max: 1, ssl: "require" });

const [a1, a2, a3, a4] = process.argv.slice(2);
const d = defaultPeriods();
const current: Range = a1 && a2 ? { from: a1, to: a2 } : d.current;
const comparison: Range = a3 && a4 ? { from: a3, to: a4 } : d.comparison;
const yesterday = yesterdayFor(current.to);

const fmt = (n: number | null | undefined) => Math.round(n ?? 0).toLocaleString("en-IN");
let failures = 0;
const check = (label: string, want: number, got: number | null) => {
  const ok = Math.round(want) === Math.round(got ?? 0);
  if (!ok) failures++;
  console.log(`${ok ? "OK  " : "FAIL"} ${label.padEnd(44)} Zenoti ${fmt(want).padStart(14)}  dashboard ${fmt(got).padStart(14)}`);
};

async function main() {
  if (compatFromEnv() !== FIXED) console.log("NOTE: the dashboard currently runs the sheet-compatible rules; this audit checks the independent logic (SHEET_COMPAT=off).\n");
  const rows: SaleRow[] = [];
  for (const r of mergeRanges([current, comparison, { from: yesterday, to: yesterday }]))
    rows.push(...(await sql<SaleRow[]>`select sale_date::text as sale_date, item_type, center_name, sold_by,
      (coalesce(payment_type,'') ~* ${INTERNAL_PATTERN}) as internal, sum(coalesce(collected,0))::float8 as collected
      from sales_dash.collections where sale_date between ${r.from}::date and ${r.to}::date group by 1,2,3,4,5`));
  const names = (await sql<{ sold_by: string }[]>`select distinct sold_by from sales_dash.collections where sold_by is not null`)
    .map((r) => r.sold_by);
  const splitRows = await sql<(Omit<SplitLine, "to_center"> & { to_center_name: string })[]>`
    select s.id::int as split_id, ce.zenoti_name as to_center_name, s.to_person, s.from_seller,
      c.sale_date::text as sale_date, c.item_type, c.center_name, c.sold_by,
      (coalesce(c.payment_type,'') ~* ${INTERNAL_PATTERN}) as internal, sum(coalesce(c.collected,0))::float8 as collected
    from sales_dash.invoice_splits s join sales_dash.centers ce on ce.center_id = s.to_center_id
    join sales_dash.collections c on c.invoice_no = s.invoice_no where s.cancelled_at is null group by 1,2,3,4,5,6,7,8,9`;
  const unknownCenters = await sql<{ center_name: string }[]>`select distinct center_name from sales_dash.collections
    where sale_date between ${comparison.from < current.from ? comparison.from : current.from}::date and ${current.to}::date`;
  await sql.end();

  const splits = splitRows.map((r) => ({ ...r, to_center: CENTERS.find((c) => c.zenoti.toLowerCase() === r.to_center_name.toLowerCase())!.id }));
  const { roster, added } = buildLiveRoster(names);
  const rep = buildReport({ rows, current, comparison, yesterday, compat: FIXED, splits, roster });

  console.log(`Current ${current.from}..${current.to} · comparison ${comparison.from}..${comparison.to} · yesterday ${yesterday}`);
  console.log(`Roster: ${Object.values(roster).flat().length} sales people (${added.length} auto-added from Zenoti) · ${new Set(splits.map((s) => s.split_id)).size} active split(s)\n`);

  // 1. clinics: every Zenoti center must be one of ours
  const known = new Set(CENTERS.map((c) => c.zenoti.toLowerCase()));
  const stray = unknownCenters.filter((r) => !known.has((r.center_name ?? "").toLowerCase()));
  check("Sales at clinics the dashboard doesn't know", 0, stray.length);
  for (const s of stray) console.log(`       unknown clinic: ${s.center_name}`);

  // 2. totals: dashboard = raw Zenoti (sales types / products), internal adjustments excluded
  const inR = (r: Range) => (x: SaleRow) => x.sale_date >= r.from && x.sale_date <= r.to;
  const sum = (f: (x: SaleRow) => boolean) => rows.filter((x) => !x.internal && f(x)).reduce((s, x) => s + x.collected, 0);
  const isSale = (x: SaleRow) => isSplittableType(x.item_type);
  const isProduct = (x: SaleRow) => (x.item_type ?? "").toLowerCase() === "product";
  check("Current (packages, services, pre-paid, gift)", sum((x) => isSale(x) && inR(current)(x)), rep.total.current);
  check("Comparison", sum((x) => isSale(x) && inR(comparison)(x)), rep.total.comparison);
  check("Yesterday", sum((x) => isSale(x) && x.sale_date === yesterday), rep.total.yesterday);
  check("Product", sum((x) => isProduct(x) && inR(current)(x)), rep.total.product);
  const other = rows.filter((x) => !x.internal && !isSale(x) && !isProduct(x) && inR(current)(x));
  check("Item types the dashboard doesn't count", 0, other.length);

  // 3. each clinic adds up: people + No Sales Owner + split adjustment
  let badCenters = 0;
  for (const c of rep.centers)
    for (const k of ["current", "comparison", "yesterday"] as const) {
      const parts = c.owners.reduce((s, o) => s + (o[k] ?? 0), 0) + (c.noSalesOwner[k] ?? 0) + (c.splitAdjustment[k] ?? 0);
      if (Math.round(parts) !== Math.round(c[k] ?? 0)) { badCenters++; console.log(`       ${c.name} ${k}: parts ${fmt(parts)} ≠ ${fmt(c[k])}`); }
    }
  check("Clinic rows that don't add up", 0, badCenters);

  // 4. what is excluded on purpose, and where money moved between clinics
  const internal = rows.filter((x) => x.internal && inR(current)(x)).reduce((s, x) => s + x.collected, 0);
  console.log(`\nExcluded on purpose (internal package transfers / internal refunds, not new money): ${fmt(internal)}`);
  console.log("\nClinic        billed here   credited here   difference (sales people from other clinics, splits)");
  for (const c of rep.centers) {
    const billed = sum((x) => isSale(x) && inR(current)(x) && (x.center_name ?? "").toLowerCase() === CENTERS.find((y) => y.id === c.id)!.zenoti.toLowerCase());
    console.log(`${c.id.padEnd(8)} ${fmt(billed).padStart(16)} ${fmt(c.current).padStart(15)} ${fmt(c.current - billed).padStart(12)}`);
  }
  const unplaced = unplacedSellers(rows, current, roster);
  if (unplaced.length) {
    console.log("\nSellers with no clinic code (counted as No Sales Owner at the billing clinic):");
    for (const u of unplaced) console.log(`  ${u.name.padEnd(36)} ${fmt(u.amount).padStart(12)}  ${u.center ?? ""}`);
  }
  console.log(failures ? `\n${failures} CHECK(S) FAILED` : "\nALL CHECKS PASSED — every rupee in Zenoti is accounted for");
  process.exit(failures ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
