import { describe, expect, it } from "vitest";
import { buildReport, type SaleRow, type SplitLine } from "./report";
import { FIXED, SHEET } from "./compat";
import type { CenterId } from "./centers";
import { defaultPeriods, yesterdayFor, mergeRanges, editableMonths } from "./dates";
import { buildLiveRoster, unplacedSellers } from "./rosterCheck";
import { ROSTER } from "./roster";

const NOV = { from: "2026-11-01", to: "2026-11-16" };
const OCT = { from: "2026-10-01", to: "2026-10-16" };
const Y = "2026-11-15";
const row = (p: Partial<SaleRow>): SaleRow =>
  ({ item_type: "Service", sale_date: "2026-11-05", center_name: "Noida", sold_by: null, collected: 0, ...p });
const run = (rows: SaleRow[], compat = SHEET) =>
  buildReport({ rows, current: NOV, comparison: OCT, yesterday: Y, compat });
const line = (r: ReturnType<typeof run>, id: string) => r.centers.find((c) => c.id === id)!;

describe("dates", () => {
  it("defaults to 1st→yesterday vs 1st→same day last month", () => {
    expect(defaultPeriods("2026-11-17")).toEqual({ current: NOV, comparison: OCT });
    expect(defaultPeriods("2026-11-18")).toEqual({
      current: { from: "2026-11-01", to: "2026-11-17" }, comparison: { from: "2026-10-01", to: "2026-10-17" } });
  });
  it("on the 1st of a month, opens on the whole previous month", () => {
    expect(defaultPeriods("2026-12-01")).toEqual({
      current: { from: "2026-11-01", to: "2026-11-30" }, comparison: { from: "2026-10-01", to: "2026-10-30" } });
    expect(defaultPeriods("2027-01-01")).toEqual({
      current: { from: "2026-12-01", to: "2026-12-31" }, comparison: { from: "2026-11-01", to: "2026-11-30" } });
    expect(defaultPeriods("2026-03-01")).toEqual({
      current: { from: "2026-02-01", to: "2026-02-28" }, comparison: { from: "2026-01-01", to: "2026-01-28" } });
  });
  it("clamps to the end of a shorter previous month", () => {
    expect(defaultPeriods("2026-04-01").comparison).toEqual({ from: "2026-02-01", to: "2026-02-28" }); // 31 Mar → Feb
    expect(defaultPeriods("2026-01-11").comparison).toEqual({ from: "2025-12-01", to: "2025-12-10" });
  });
  it("yesterday = today-1, or the range end when the range is in the past", () => {
    expect(yesterdayFor("2026-11-16", "2026-11-16")).toBe("2026-11-15");
    expect(yesterdayFor("2026-10-31", "2026-11-16")).toBe("2026-10-31");
  });
  it("admin can submit targets for the present month only", () => {
    expect(editableMonths("2026-11-17")).toEqual(["2026-11"]);
    expect(editableMonths("2026-12-31")).toEqual(["2026-12"]);
  });
  it("merges overlapping ranges", () => {
    expect(mergeRanges([NOV, OCT, { from: "2026-11-15", to: "2026-11-15" }])).toEqual([OCT, NOV]);
  });
});

describe("attribution", () => {
  it("credits rostered owners to their roster center, wherever the invoice was raised", () => {
    const r = run([row({ sold_by: "priyanka a - (blr)", center_name: "Bangalore (Sadashiva)", collected: 100 })]);
    expect(line(r, "BLR").current).toBe(100);
    expect(line(r, "BSSN").current).toBe(0);
  });
  it("credits unknown sellers (No Sales Owner) to the invoice center", () => {
    const r = run([row({ sold_by: "Someone New", center_name: "Noida", collected: 50 })]);
    expect(line(r, "ND").current).toBe(50);
  });
  it("keeps products out of achieved and in the product column", () => {
    const r = run([row({ item_type: "Product", center_name: "Noida", collected: 70 })]);
    expect(line(r, "ND").current).toBe(0);
    expect(line(r, "ND").product).toBe(70);
  });
  it("computes %, difference, 80% and deficit", () => {
    const r = run([row({ sold_by: "Nidhi Soni (ND)", collected: 450_000 }),
                   row({ sold_by: "Nidhi Soni (ND)", sale_date: "2026-10-03", collected: 100_000 })]);
    const nd = line(r, "ND");
    expect(nd.achievedPct).toBeCloseTo(0.1);
    expect(nd.difference).toBe(350_000);
    expect(nd.deficit80).toBe(4_500_000 * 0.8 - 450_000);
  });
});

describe("sheet quirks (reproduced by default, fixed with FIXED)", () => {
  const oct = (p: Partial<SaleRow>) => row({ sale_date: "2026-10-05", ...p });

  it("Karkardooma comparison includes Ludhiana", () => {
    const rows = [oct({ sold_by: "Neetu Singh (LUH)", collected: 93_000 }),
                  oct({ sold_by: "Durgesh Choudhary - (KKDM)", collected: 32_300 })];
    expect(line(run(rows), "KKDM").comparison).toBe(125_300);
    expect(line(run(rows, FIXED), "KKDM").comparison).toBe(32_300);
  });
  it("Bagu Bai's comparison sales are dropped", () => {
    const rows = [oct({ sold_by: "Bagu Bai Kokare (BSSN)", collected: 10 })];
    expect(line(run(rows), "BSSN").comparison).toBe(0);
    expect(line(run(rows, FIXED), "BSSN").comparison).toBe(10);
  });
  it("comparison excludes Gift card for owners but not for No Sales Owner", () => {
    const rows = [oct({ item_type: "Gift card", sold_by: "Nidhi Soni (ND)", collected: 5 }),
                  oct({ item_type: "Gift card", sold_by: "x", center_name: "Noida", collected: 7 })];
    expect(line(run(rows), "ND").comparison).toBe(7);
    expect(line(run(rows, FIXED), "ND").comparison).toBe(12);
  });
  it("Chhatarpur comparison is blank", () => {
    expect(line(run([]), "CTP").comparison).toBeNull();
  });
  it("M3M yesterday uses Mohali's No-Sales-Owner figure", () => {
    const rows = [row({ sale_date: Y, center_name: "Mohali, Punjab", sold_by: "x", collected: 9 }),
                  row({ sale_date: Y, center_name: "Gurgaon -(M3M)", sold_by: "x", collected: 4 })];
    expect(line(run(rows), "M3M").yesterday).toBe(9);
    expect(line(run(rows), "MOH").yesterday).toBe(9);
    expect(line(run(rows, FIXED), "M3M").yesterday).toBe(4);
  });
  it("only the first 12 centers (A→Z) get No-Sales-Owner current sales", () => {
    const names = ["Bangalore", "Bangalore (Sadashiva)", "Chhatarpur,New Delhi", "Greater Kailash, New Delhi",
      "Gurgaon - (DLF)", "Gurgaon -(Galleria)", "Gurgaon -(M3M)", "Hyderabad", "Karkardooma,New Delhi",
      "Khan Market, New Delhi", "Ludhiana, Punjab", "Mohali, Punjab", "Noida"];
    const rows = names.map((n) => row({ center_name: n, sold_by: "x", collected: 1 }));
    expect(line(run(rows), "MOH").current).toBe(1);   // 12th
    expect(line(run(rows), "ND").current).toBe(0);    // 13th — dropped like the sheet
    expect(line(run(rows, FIXED), "ND").current).toBe(1);
  });
});

describe("data rules matching the sheet's Zenoti export", () => {
  it("skips internal refunds and package transfers (whole row)", () => {
    const rows = [
      row({ sold_by: "Mansi Gupta - (DLF)", item_type: "Package", collected: -100_000, payment_type: "Custom - Refund - Internal" }),
      row({ sold_by: null, item_type: "Pre-paid card", center_name: "Gurgaon - (DLF)", collected: 100_000, payment_type: "Custom - Refund - Internal" }),
      row({ sold_by: "Vanita Pasbola - (VV)", item_type: "Package", collected: 190_000, payment_type: "Cash, Custom - Package Transfer" }),
      row({ sold_by: "Mansi Gupta - (DLF)", item_type: "Package", collected: 5_000, payment_type: "Card" }),
    ];
    expect(line(run(rows), "DLF").current).toBe(5_000);
    expect(line(run(rows), "VV").current).toBe(0);
  });
  it("drops blank-seller rows (sheet) but counts them as No Sales Owner when fixed", () => {
    const rows = [row({ sold_by: null, center_name: "Noida", collected: 40 })];
    expect(line(run(rows), "ND").current).toBe(0);
    expect(line(run(rows, FIXED), "ND").current).toBe(40);
  });
  it("zero-value No-Sales-Owner rows don't take one of the 12 slots", () => {
    const names = ["Bangalore", "Bangalore (Sadashiva)", "Chhatarpur,New Delhi", "Greater Kailash, New Delhi",
      "Gurgaon - (DLF)", "Gurgaon -(Galleria)", "Gurgaon -(M3M)", "Hyderabad", "Karkardooma,New Delhi",
      "Khan Market, New Delhi", "Ludhiana, Punjab", "Mohali, Punjab"];
    const rows = [...names.map((n) => row({ center_name: n, sold_by: "x", collected: 0 })),
                  row({ center_name: "Noida", sold_by: "x", collected: 9 })];
    expect(line(run(rows), "ND").current).toBe(9);
  });
});

describe("filters", () => {
  it("owner filter shows only that owner's sales", () => {
    const rows = [row({ sold_by: "Nidhi Soni (ND)", collected: 10 }), row({ sold_by: "x", collected: 99 })];
    const r = buildReport({ rows, current: NOV, comparison: OCT, yesterday: Y, owners: ["Nidhi Soni (ND)"] });
    expect(line(r, "ND").current).toBe(10);
  });
  it("center filter limits rows and totals", () => {
    const r = buildReport({ rows: [row({ sold_by: "x", collected: 5 })], current: NOV, comparison: OCT,
      yesterday: Y, centers: ["ND"] });
    expect(r.centers).toHaveLength(1);
    expect(r.total.target).toBe(4_500_000);
  });
});

describe("cross-branch 50/50 splits", () => {
  // A Khan Market client billed at Vasant Vihar; the seller is their primary employee from Khan Market,
  // so without a split the whole invoice is credited to Khan Market. Half goes to a VV person.
  const sale = row({ sold_by: "Meena Sharma - (KM)", center_name: "Vasant Vihar, New Delhi", collected: 100_000 });
  const split = (p: Partial<SplitLine> = {}): SplitLine =>
    ({ ...sale, split_id: 1, to_center: "VV", to_person: "Vanita Pasbola - (VV)", from_seller: p.sold_by ?? sale.sold_by, ...p });
  const runS = (rows: SaleRow[], splits: SplitLine[], extra = {}) =>
    buildReport({ rows, current: NOV, comparison: OCT, yesterday: Y, compat: SHEET, splits, ...extra });
  const person = (r: ReturnType<typeof runS>, c: CenterId, p: string) => line(r, c).owners.find((o) => o.name.startsWith(p))!;

  it("changes nothing when there are no splits", () => {
    expect(JSON.stringify(runS([sale], []))).toBe(JSON.stringify(run([sale])));
  });
  it("without a split the invoice is credited to the seller's own clinic", () => {
    const r = runS([sale], []);
    expect(line(r, "KM").current).toBe(100_000);
    expect(line(r, "VV").current).toBe(0);
  });
  it("moves exactly half from the seller to the person at the billing clinic; grand total unchanged", () => {
    const r = runS([sale], [split()]);
    expect(line(r, "KM").current).toBe(50_000);
    expect(line(r, "VV").current).toBe(50_000);
    expect(person(r, "KM", "Meena").current).toBe(50_000);
    expect(person(r, "VV", "Vanita").current).toBe(50_000);
    expect(line(r, "VV").yesterday).toBe(0);
    expect(r.total.current).toBe(run([sale]).total.current);
  });
  it("splits each payment on its own date (a last-month part payment lands in comparison)", () => {
    const old = { ...sale, sale_date: "2026-10-05", collected: 40_000 };
    const r = runS([sale, old], [split(), split({ sale_date: "2026-10-05", collected: 40_000 })]);
    expect(line(r, "KM").comparison).toBe(20_000);
    expect(line(r, "VV").comparison).toBe(20_000);
    expect(r.total.comparison).toBe(runS([sale, old], []).total.comparison);
  });
  it("splits yesterday's payments in the yesterday column", () => {
    const y = { ...sale, sale_date: Y };
    const r = runS([y], [split({ sale_date: Y })]);
    expect(line(r, "KM").yesterday).toBe(50_000);
    expect(line(r, "VV").yesterday).toBe(50_000);
  });
  it("never splits products", () => {
    const p = { ...sale, item_type: "Product", collected: 2_000 };
    const r = runS([sale, p], [split(), split({ item_type: "Product", collected: 2_000 })]);
    const before = runS([sale, p], []);
    for (const c of ["KM", "VV"] as CenterId[]) expect(line(r, c).product).toBe(line(before, c).product);
    expect(person(r, "KM", "Meena").product).toBe(person(before, "KM", "Meena").product);
  });
  it("same clinic: splits a VV seller's invoice with another VV person (centre total unchanged)", () => {
    const own = row({ sold_by: "Shivani Bhandari - (VV)", center_name: "Vasant Vihar, New Delhi", collected: 30_000 });
    const r = runS([own], [split({ sold_by: "Shivani Bhandari - (VV)", collected: 30_000 })]);
    expect(person(r, "VV", "Shivani").current).toBe(15_000);
    expect(person(r, "VV", "Vanita").current).toBe(15_000);
    expect(line(r, "VV").current).toBe(30_000);
  });
  it("same clinic: a VV seller's invoice can go half to a person anywhere (e.g. GK)", () => {
    const own = row({ sold_by: "Shivani Bhandari - (VV)", center_name: "Vasant Vihar, New Delhi", collected: 30_000 });
    const r = runS([own], [split({ sold_by: "Shivani Bhandari - (VV)", collected: 30_000, to_center: "GK", to_person: "Sakshi Chhabra - (GK)" })]);
    expect(line(r, "VV").current).toBe(15_000);
    expect(line(r, "GK").current).toBe(15_000);
  });
  it("only the split's seller is split — other sellers' lines on the invoice stay as they are", () => {
    const other = row({ sold_by: "Shivani Bhandari - (VV)", center_name: "Vasant Vihar, New Delhi", collected: 30_000 });
    const r = runS([sale, other], [split(), split({ sold_by: "Shivani Bhandari - (VV)", from_seller: "Meena Sharma - (KM)", collected: 30_000 })]);
    expect(person(r, "VV", "Shivani").current).toBe(30_000);
    expect(person(r, "KM", "Meena").current).toBe(50_000);
  });
  it("never splits to the seller themself", () => {
    const r = runS([sale], [split({ to_center: "KM", to_person: "Meena Sharma - (KM)" })]);
    expect(JSON.stringify(r)).toBe(JSON.stringify(runS([sale], [])));
  });
  it("does not split lines whose seller isn't on the roster", () => {
    const walkIn = row({ sold_by: "Someone New", center_name: "Vasant Vihar, New Delhi", collected: 10_000 });
    const r = runS([walkIn], [split({ sold_by: "Someone New", collected: 10_000 })]);
    expect(JSON.stringify(r)).toBe(JSON.stringify(runS([walkIn], [])));
  });
  it("ignores internal refund/transfer lines", () => {
    const r = runS([sale], [split({ payment_type: "Custom - Refund - Internal", collected: -50_000 })]);
    expect(JSON.stringify(r)).toBe(JSON.stringify(runS([sale], [])));
  });
  it("with a sales-owner filter, each person sees only their own half", () => {
    expect(line(runS([sale], [split()], { owners: ["Vanita Pasbola - (VV)"] }), "VV").current).toBe(50_000);
    expect(line(runS([sale], [split()], { owners: ["Meena Sharma - (KM)"] }), "KM").current).toBe(50_000);
  });
});

describe("live roster (sales people auto-added from Zenoti)", () => {
  it("adds a seller with a clinic code to that clinic", () => {
    const { roster, added } = buildLiveRoster(["Bheemavarapu Srujana (HYD)", "Farheen Khan - (KKDM)"]);
    expect(roster.HYD).toContain("Bheemavarapu Srujana (HYD)");
    expect(roster.KKDM).toContain("Farheen Khan - (KKDM)");
    expect(added.map((a) => a.reason)).toEqual(["code", "code"]);
  });
  it("a renamed roster person joins their listed clinic, not the code in the new name", () => {
    const { roster, added } = buildLiveRoster(["Ankit Mishra - (LUH)", "Dr Soni Ali - (CTP)"]);
    expect(roster.LUH).toContain("Ankit Mishra - (LUH)");
    expect(roster.KM).toContain("Dr Soni Ali - (CTP)");
    expect(roster.CTP).not.toContain("Dr Soni Ali - (CTP)");
    expect(added.every((a) => a.reason === "renamed")).toBe(true);
  });
  it("keeps everyone already listed where they are, and leaves names without a code as No Sales Owner", () => {
    const { roster, added } = buildLiveRoster(["Gayarti Sahu - (VV)", "nidhi soni (nd)", "Mohd Faisal Salmani",
      "Dr Diksha Sharma  (Reg. No. 2837)", "Sapna GK", "", null]);
    expect(added).toEqual([]);
    expect(roster).toEqual(Object.fromEntries(Object.entries(ROSTER)));
  });
  it("a lone first name never matches a roster person", () => {
    expect(buildLiveRoster(["Pallavi (GK)"]).added).toEqual([{ name: "Pallavi (GK)", center: "GK", reason: "code" }]);
  });
  it("credits the auto-added person at their clinic; with no new names the report is unchanged", () => {
    const rows = [row({ sold_by: "Farheen Khan - (KKDM)", center_name: "Noida", item_type: "Package", collected: 60_000 })];
    expect(JSON.stringify(buildReport({ rows, current: NOV, comparison: OCT, yesterday: Y, compat: SHEET, roster: buildLiveRoster([]).roster })))
      .toBe(JSON.stringify(run(rows)));
    const r = buildReport({ rows, current: NOV, comparison: OCT, yesterday: Y, compat: SHEET, roster: buildLiveRoster(["Farheen Khan - (KKDM)"]).roster });
    expect(line(r, "KKDM").current).toBe(60_000);
    expect(line(r, "ND").current).toBe(0);
  });
  it("lists big sellers it could not place", () => {
    const rows = [row({ sold_by: "Mohd Faisal Salmani", item_type: "Package", collected: 60_000 }),
      row({ sold_by: "Small Seller", item_type: "Package", collected: 10_000 })];
    expect(unplacedSellers(rows, NOV, ROSTER)).toEqual([{ name: "Mohd Faisal Salmani", center: "ND", amount: 60_000 }]);
  });
});

describe("independent logic: every sale is accounted for", () => {
  // deterministic pseudo-random data across all clinics, sellers (listed, auto, unlisted, blank), types and dates
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const pick = <T,>(xs: T[]) => xs[Math.floor(rnd() * xs.length)];
  const sellers = ["Nidhi Soni (ND)", "Vanita Pasbola - (VV)", "Meena Sharma - (KM)", "Gayarti Sahu - (VV)", "Bagu Bai Kokare (BSSN)",
    "Durgesh Choudhary - (KKDM)", "Ankit Mishra (HYD)", "Someone Unlisted", "Dr Some Doctor", "", null];
  const types = ["Package", "Service", "Pre-paid card", "Gift card", "Product"];
  const dates = ["2026-10-03", "2026-10-15", "2026-10-16", "2026-11-02", "2026-11-15", "2026-11-16", "2026-12-01"];
  const centers = ["Vasant Vihar, New Delhi", "Ludhiana, Punjab", "Karkardooma,New Delhi", "Chhatarpur,New Delhi", "Surat",
    "Gurgaon -(M3M)", "Gurgaon -(Galleria)", "South Extension, New Delhi", "Noida", "Mohali, Punjab", "Hyderabad", "Bangalore (Sadashiva)"];
  const rows: SaleRow[] = Array.from({ length: 600 }, () => row({
    sold_by: pick(sellers), item_type: pick(types), sale_date: pick(dates), center_name: pick(centers),
    collected: Math.round((rnd() - 0.1) * 100_000), payment_type: rnd() < 0.05 ? "Custom - Package Transfer" : "Cash",
  }));
  const counted = rows.filter((r) => r.payment_type === "Cash");
  const raw = (inR: (d: string) => boolean, product: boolean) =>
    counted.filter((r) => inR(r.sale_date) && (r.item_type === "Product") === product).reduce((s, r) => s + r.collected, 0);
  const inNov = (d: string) => d >= NOV.from && d <= NOV.to, inOct = (d: string) => d >= OCT.from && d <= OCT.to;
  const close = (a: number | null, b: number) => expect(Math.round(a ?? 0)).toBe(Math.round(b));

  it("totals equal the raw Zenoti totals in every column (internal transfers excluded)", () => {
    const r = buildReport({ rows, current: NOV, comparison: OCT, yesterday: Y, compat: FIXED });
    close(r.total.current, raw(inNov, false));
    close(r.total.comparison, raw(inOct, false));
    close(r.total.yesterday, raw((d) => d === Y, false));
    close(r.total.product, raw(inNov, true));
  });
  it("each center = its people + its No Sales Owner + its split adjustment", () => {
    const r = buildReport({ rows, current: NOV, comparison: OCT, yesterday: Y, compat: FIXED });
    for (const c of r.centers) for (const k of ["current", "comparison", "yesterday"] as const)
      close(c[k], c.owners.reduce((s, o) => s + (o[k] ?? 0), 0) + (c.noSalesOwner[k] ?? 0) + (c.splitAdjustment[k] ?? 0));
  });
  it("50/50 splits only move money, never create or lose it", () => {
    const sale = row({ sold_by: "Meena Sharma - (KM)", center_name: "Vasant Vihar, New Delhi", item_type: "Package", collected: 80_000 });
    const split: SplitLine = { ...sale, split_id: 1, to_center: "VV", to_person: "Vanita Pasbola - (VV)", from_seller: sale.sold_by };
    const a = buildReport({ rows: [...rows, sale], current: NOV, comparison: OCT, yesterday: Y, compat: FIXED });
    const b = buildReport({ rows: [...rows, sale], current: NOV, comparison: OCT, yesterday: Y, compat: FIXED, splits: [split] });
    close(b.total.current, a.total.current);
    close(line(b, "KM").current, line(a, "KM").current - 40_000);
    close(line(b, "VV").current, line(a, "VV").current + 40_000);
  });
  it("Chhatarpur has a comparison figure and every clinic shows its products", () => {
    const r = buildReport({ rows, current: NOV, comparison: OCT, yesterday: Y, compat: FIXED });
    expect(line(r, "CTP").comparison).not.toBeNull();
    for (const c of ["Surat", "Chhatarpur,New Delhi"]) {
      const id = c === "Surat" ? "SURAT" : "CTP";
      close(line(r, id).product, counted.filter((x) => x.center_name === c && x.item_type === "Product" && inNov(x.sale_date))
        .reduce((s, x) => s + x.collected, 0));
    }
  });
});

describe("refunds (sheet: its Zenoti export has no refund lines)", () => {
  const sale = row({ sold_by: "Nidhi Soni (ND)", item_type: "Package", collected: 50_000 });
  const refund = row({ sold_by: "Nidhi Soni (ND)", item_type: "Package", collected: -20_000, refund: true });
  it("sheet rules: a refund does not reduce sales", () => expect(line(run([sale, refund]), "ND").current).toBe(50_000));
  it("independent rules: a refund reduces sales", () => expect(line(run([sale, refund], FIXED), "ND").current).toBe(30_000));
});

describe("moving a whole sale (share 1) to a clinic's No Sales Owner", () => {
  const sale = row({ sold_by: "Meena Sharma - (KM)", center_name: "Chhatarpur,New Delhi", item_type: "Package", collected: 30_000 });
  const move: SplitLine = { ...sale, split_id: 9, to_center: "CTP", to_person: "No Sales Owner", from_seller: sale.sold_by, share: 1 };
  it("moves the full amount from the seller's clinic to the chosen clinic; total unchanged", () => {
    const a = run([sale]);
    const b = buildReport({ rows: [sale], current: NOV, comparison: OCT, yesterday: Y, compat: SHEET, splits: [move] });
    expect(line(a, "KM").current).toBe(30_000);
    expect(line(b, "KM").current).toBe(0);
    expect(line(b, "CTP").current).toBe(30_000);
    expect(line(b, "CTP").splitAdjustment.current).toBe(30_000);
    expect(b.total.current).toBe(a.total.current);
  });
  it("without a share it is still a 50/50 split", () => {
    const b = buildReport({ rows: [sale], current: NOV, comparison: OCT, yesterday: Y, compat: SHEET, splits: [{ ...move, share: null }] });
    expect(line(b, "KM").current).toBe(15_000);
    expect(line(b, "CTP").current).toBe(15_000);
  });
});
