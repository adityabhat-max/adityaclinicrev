/**
 * Compare the engine against numbers copied from the Google Sheet "Daily Report".
 * Usage: npx tsx scripts/reconcile.ts
 * Snapshot: sheet as read on 2026-11-28 (Sale Dump = 1–27 Nov, comparison = 1–27 Aug, yesterday = 27 Nov).
 * Active 50/50 splits and the live roster (sales people auto-added from Zenoti) are applied, as on the dashboard.
 */
import { readFileSync } from "node:fs";
import postgres from "postgres";
import { buildReport, INTERNAL_PATTERN, type SaleRow, type SplitLine } from "../src/lib/report";
import { compatFromEnv } from "../src/lib/compat";
import { mergeRanges, type Range } from "../src/lib/dates";
import { CENTERS, type CenterId } from "../src/lib/centers";
import { buildLiveRoster } from "../src/lib/rosterCheck";

const SHEET: Record<CenterId, { current: number; comparison: number | null; yesterday: number }> = {
  VV:    { current: 12028634, comparison: 11303166, yesterday: 754527 },
  GK:    { current: 8945532,  comparison: 9352117,  yesterday: 376974 },
  MUM:   { current: 5176781,  comparison: 4183026,  yesterday: 240356 },
  DLF:   { current: 4476940,  comparison: 3198078,  yesterday: 44000 },
  KM:    { current: 3170450,  comparison: 2816076,  yesterday: 59300 },
  ND:    { current: 3794766,  comparison: 3246135,  yesterday: 213211 },
  BLR:   { current: 4344030,  comparison: 3441646,  yesterday: 297356 },
  PPB:   { current: 2198030,  comparison: 2864416,  yesterday: 46000 },
  MOH:   { current: 1155899,  comparison: 899600,   yesterday: 60000 },
  SURAT: { current: 1145791,  comparison: 920012,   yesterday: 39630 },
  HYD:   { current: 1158620,  comparison: 825817,   yesterday: 0 },
  BSSN:  { current: 549686,   comparison: 1206731,  yesterday: 0 },
  SEXT:  { current: 656300,   comparison: 707784,   yesterday: 50000 },
  M3M:   { current: 1782994,  comparison: 1189900,  yesterday: 105000 },
  GM:    { current: 433833,   comparison: 1094177,  yesterday: 59000 },
  LUH:   { current: 382074,   comparison: 97700,    yesterday: 0 },
  KKDM:  { current: 1735520,  comparison: 1735411,  yesterday: 113891 },
  CTP:   { current: 230300,   comparison: null,     yesterday: 0 },
};
const SHEET_PRODUCT_TOTAL = 1061284;

/** Differences traced to the sheet's side on 2026-11-28 (not engine logic). */
const KNOWN: Partial<Record<string, string>> = {
  "current GK":     "−49,500 refund PNB6349 (Gudiya) missing from the sheet's dump; −50,000 typed onto Sakshi by hand in the sheet",
  "current MOH":    "+50,000: the sheet takes 50,000 off Vinay by hand",
  "comparison GK":  "+158,000: Aug dump has old name 'Gudiya Gk' → sheet counts her PPB-billed sales as PPB No Sales Owner",
  "comparison PPB": "−158,000: same 'Gudiya Gk' old name (mirror of GK)",
  "comparison MUM": "−46,439 refund MUR31493 (Preeti) missing from the sheet's Aug dump",
  "comparison DLF": "−25,000 No-Sales-Owner line in the sheet's Aug dump that is no longer in Zenoti",
  // intentional: sales people auto-added from Zenoti (the sheet's roster doesn't have them)
  "current KM":     "+30,000: 'Dr Soni Ali - (CTP)' is the renamed 'Dr Soni Ali - (KM)' → credited to Khan Market (sheet: Chhatarpur No Sales Owner)",
  "current CTP":    "−30,000: same Dr Soni Ali sale (mirror of KM)",
  "current ND":     "−7,938: 'Ankit Mishra - (LUH)' (renamed) sold at Noida → credited to Ludhiana",
  "current LUH":    "+7,938: same Ankit Mishra sale (mirror of ND)",
  "yesterday ND":   "−7,938: same Ankit Mishra sale",
  "yesterday LUH":  "+17,938: Ankit Mishra's sales now counted (sheet has no Ludhiana No-Sales-Owner yesterday)",
  "comparison LUH": "+62,571: 'Priya Singh Bohra (LUH)' auto-added (sheet has no Ludhiana No-Sales-Owner comparison)",
  "comparison KKDM":"+62,571: the sheet's rule that adds Ludhiana's comparison into Karkardooma's",
};

const env = readFileSync(".env.local", "utf8");
const url = env.split(/\r?\n/).find((l) => l.startsWith("DATABASE_URL="))!.slice(13).trim();
const sql = postgres(url, { prepare: false, max: 1, ssl: "require" });

async function fetchRows(ranges: Range[]): Promise<SaleRow[]> {
  const out: SaleRow[] = [];
  for (const r of mergeRanges(ranges))
    out.push(...(await sql<SaleRow[]>`select item_type, sale_date::text as sale_date, center_name, sold_by,
      coalesce(collected,0)::float8 as collected, payment_type from sales_dash.collections
      where sale_date between ${r.from}::date and ${r.to}::date`));
  return out;
}

async function fetchSplits(): Promise<SplitLine[]> {
  const rows = await sql<(Omit<SplitLine, "to_center"> & { to_center_name: string })[]>`
    select s.id::int as split_id, ce.zenoti_name as to_center_name, s.to_person, s.from_seller,
      c.sale_date::text as sale_date, c.item_type, c.center_name, c.sold_by,
      (coalesce(c.payment_type,'') ~* ${INTERNAL_PATTERN}) as internal, sum(coalesce(c.collected,0))::float8 as collected
    from sales_dash.invoice_splits s join sales_dash.centers ce on ce.center_id = s.to_center_id
    join sales_dash.collections c on c.invoice_no = s.invoice_no
    where s.cancelled_at is null group by 1, 2, 3, 4, 5, 6, 7, 8, 9`;
  return rows.map((r) => ({ ...r, to_center: CENTERS.find((c) => c.zenoti.toLowerCase() === r.to_center_name.toLowerCase())!.id }));
}

const current = { from: "2026-11-01", to: "2026-11-27" };
const comparison = { from: "2026-08-01", to: "2026-08-27" };
const yesterday = "2026-11-27";

async function main() {
  const rows = await fetchRows([current, comparison]);
  const splits = await fetchSplits();
  const names = (await sql<{ sold_by: string }[]>`select distinct sold_by from sales_dash.collections where sold_by is not null`).map((r) => r.sold_by);
  const { roster, added } = buildLiveRoster(names);
  console.log(`Live roster: ${added.length} sales people auto-added from Zenoti`);
  const rep = buildReport({ rows, current, comparison, yesterday, compat: compatFromEnv(), splits, roster });
  await sql.end();

  const fmt = (n: number | null) => (n == null ? "—" : Math.round(n).toLocaleString("en-US"));
  for (const col of ["current", "comparison", "yesterday"] as const) {
    console.log(`\n=== ${col.toUpperCase()} ===`);
    let ok = 0;
    for (const c of rep.centers) {
      const want = SHEET[c.id][col];
      const got = c[col];
      const diff = Math.round((got ?? 0) - (want ?? 0));
      if (Math.abs(diff) < 1) { ok++; continue; }
      const why = KNOWN[`${col} ${c.id}`];
      console.log(`${c.name.padEnd(28)} sheet ${fmt(want).padStart(11)}  db ${fmt(got).padStart(11)}  diff ${fmt(diff)}${why ? `\n${"".padEnd(30)}known: ${why}` : "  ← UNEXPLAINED"}`);
    }
    console.log(`${ok}/${rep.centers.length} centers match`);
  }
  const product = rep.centers.reduce((s, c) => s + (c.product ?? 0), 0);
  console.log(`\nProduct total: sheet ${fmt(SHEET_PRODUCT_TOTAL)}  db ${fmt(product)}  ${Math.round(product) === SHEET_PRODUCT_TOTAL ? "match" : "DIFFERENT"}`);
}
main().catch((e) => { console.error(e); process.exit(1); });
