import { CENTERS, type CenterId } from "./centers";
import { ROSTER } from "./roster";
import { isInternalAdjustment, isSplittableType, type SaleRow } from "./report";
import type { Range } from "./dates";

/**
 * Live roster = the sheet's roster (roster.ts) + sales people found in Zenoti who aren't on it yet.
 *
 * A Zenoti "Sold By" that is not on the roster is added automatically when:
 *  1. "renamed" — it is a roster person whose Zenoti name changed: same name once clinic codes / brackets /
 *     punctuation are removed (at least two words, so a lone first name never matches), e.g.
 *     "Ankit Mishra - (LUH)" ↔ roster "Ankit Mishra (HYD)". It joins that person's roster clinic.
 *  2. "code" — the name ends with a clinic code in brackets, e.g. "Bheemavarapu Srujana (HYD)",
 *     "Farheen Khan - (KKDM)". It joins that clinic.
 * Everyone already on the roster keeps their listed clinic. Anyone else (doctors, therapists, names without a
 * clinic code) stays "No Sales Owner" at the billing clinic, exactly as before.
 */
export interface AutoAdded { name: string; center: CenterId; reason: "renamed" | "code"; like?: string }

const CODES = new Map(CENTERS.map((c) => [c.id.toLowerCase(), c.id]));

/** "Gudiya - (GK)" → "gudiya"; "Ankit Mishra (HYD)" / "Ankit Mishra - (LUH)" → "ankit mishra". */
export function baseName(name: string): string {
  return name.toLowerCase()
    .replace(/\(.*?\)/g, " ")
    .replace(/[^a-z\s]/g, " ")
    .split(/\s+/).filter((w) => w && !CODES.has(w))
    .join(" ");
}

/** Clinic code in brackets at the end of a Zenoti name: "Rupa Degala (HYD)" → "HYD". */
export function codeOf(name: string): CenterId | null {
  const m = name.match(/\(\s*([A-Za-z0-9]+)\s*\)\s*$/);
  return (m && CODES.get(m[1].toLowerCase())) ?? null;
}

export function buildLiveRoster(zenotiNames: Iterable<string | null>, roster: Record<CenterId, string[]> = ROSTER):
  { roster: Record<CenterId, string[]>; added: AutoAdded[] } {
  const live = Object.fromEntries(CENTERS.map((c) => [c.id, [...(roster[c.id] ?? [])]])) as Record<CenterId, string[]>;
  const known = new Set(Object.values(roster).flat().map((n) => n.toLowerCase()));
  const byBase = new Map<string, { name: string; center: CenterId }>();
  for (const c of CENTERS)
    for (const n of roster[c.id] ?? []) {
      const b = baseName(n);
      if (b.includes(" ") && !byBase.has(b)) byBase.set(b, { name: n, center: c.id });
    }
  const added: AutoAdded[] = [];
  const names = [...new Set([...zenotiNames].map((n) => (n ?? "").trim()).filter(Boolean))].sort();
  for (const name of names) {
    if (known.has(name.toLowerCase())) continue;
    const like = byBase.get(baseName(name));
    const a: AutoAdded | null = like ? { name, center: like.center, reason: "renamed", like: like.name }
      : codeOf(name) ? { name, center: codeOf(name)!, reason: "code" } : null;
    if (!a) continue;
    known.add(name.toLowerCase());
    live[a.center].push(name);
    added.push(a);
  }
  return { roster: live, added };
}

/** Zenoti sellers who sold at least `minAmount` in the period but couldn't be placed (no clinic code) — display only. */
export interface Unplaced { name: string; center: CenterId | null; amount: number }
export const UNPLACED_MIN = 50_000;

export function unplacedSellers(rows: SaleRow[], range: Range, roster: Record<CenterId, string[]>,
  minAmount = UNPLACED_MIN): Unplaced[] {
  const onRoster = new Set(Object.values(roster).flat().map((n) => n.toLowerCase()));
  const centerOf = new Map(CENTERS.map((c) => [c.zenoti.toLowerCase(), c.id]));
  const sellers = new Map<string, { name: string; amount: number; at: Map<string, number> }>();
  for (const r of rows) {
    const name = (r.sold_by ?? "").trim();
    if (!name || onRoster.has((r.sold_by ?? "").toLowerCase())) continue;
    if (r.sale_date < range.from || r.sale_date > range.to) continue;
    if (!isSplittableType(r.item_type) || (r.internal ?? isInternalAdjustment(r.payment_type))) continue;
    const amt = Number(r.collected) || 0;
    if (!amt) continue;
    const s = sellers.get(name.toLowerCase()) ?? sellers.set(name.toLowerCase(), { name, amount: 0, at: new Map() }).get(name.toLowerCase())!;
    s.amount += amt;
    const ck = (r.center_name ?? "").toLowerCase();
    s.at.set(ck, (s.at.get(ck) ?? 0) + amt);
  }
  return [...sellers.values()]
    .filter((s) => s.amount >= minAmount)
    .map((s) => ({ name: s.name, amount: s.amount,
      center: centerOf.get([...s.at.entries()].sort((a, b) => b[1] - a[1])[0][0]) ?? null }))
    .sort((a, b) => b.amount - a.amount);
}
