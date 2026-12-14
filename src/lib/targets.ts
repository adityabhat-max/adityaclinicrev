import { CENTERS, type CenterId } from "./centers";
import { ROSTER } from "./roster";

/** Same matching as the report (Zenoti "Sold By" is matched case-insensitively). */
export const personKey = (name: string) => name.toLowerCase();

export interface RosterPerson { center: CenterId; name: string }

/** Every roster person once, under the center the report credits them to (the first center listing them). */
export function rosterPeople(roster: Record<CenterId, string[]> = ROSTER): RosterPerson[] {
  const seen = new Set<string>();
  const out: RosterPerson[] = [];
  for (const [center, names] of Object.entries(roster) as [CenterId, string[]][])
    for (const name of names) {
      if (seen.has(personKey(name))) continue;
      seen.add(personKey(name));
      out.push({ center, name });
    }
  return out;
}

const inr = (n: number) => `₹${Math.round(n).toLocaleString("en-US")}`;

/** A sales person typed in on the targets page, under one location. Name = Zenoti "Sold By" (any case). */
export interface PersonTarget { name: string; target: number }
/** One location's targets as saved: the location target and (optionally) its sales people. */
export interface LocationPlan { id: CenterId; target: number; people: PersonTarget[] }

export const MAX_TARGET = 10_000_000_000;
export const MAX_NAME = 120;

/** Zenoti names are matched without caring about upper/lower case (or spaces at the ends). */
export const nameKey = (name: string) => name.trim().toLowerCase();

/**
 * Problems with one location's plan (empty = OK): every person needs a name and a whole-rupee target,
 * no name twice, and when people are given they must add up to exactly the location target.
 */
export function locationErrors(plan: LocationPlan): string[] {
  const center = CENTERS.find((c) => c.id === plan.id);
  const where = center?.name ?? plan.id;
  const errs: string[] = [];
  if (!center) return [`Unknown location ${plan.id}`];
  if (!Number.isInteger(plan.target) || plan.target < 0 || plan.target > MAX_TARGET) errs.push(`${where}: enter a valid location target`);
  const seen = new Set<string>();
  for (const p of plan.people) {
    const name = p.name.trim();
    if (!name) { errs.push(`${where}: a sales person has no name`); continue; }
    if (name.length > MAX_NAME) errs.push(`${where}: the name "${name.slice(0, 30)}…" is too long`);
    if (seen.has(nameKey(name))) errs.push(`${where}: "${name}" is listed twice`);
    seen.add(nameKey(name));
    if (!Number.isInteger(p.target) || p.target < 0 || p.target > MAX_TARGET) errs.push(`${where}: enter a valid target for "${name}" (0 is allowed)`);
  }
  if (plan.people.length && !errs.length) {
    const sum = plan.people.reduce((s, p) => s + p.target, 0);
    if (sum !== plan.target)
      errs.push(`${where}: sales people add up to ${inr(sum)}, location target is ${inr(plan.target)} (${sum < plan.target ? `${inr(plan.target - sum)} short` : `${inr(sum - plan.target)} over`})`);
  }
  return errs;
}

/**
 * The same person can only be under one location in a month. `others` = people already saved for the month
 * at locations not in `plans`. Returns one message per clash (empty = OK).
 */
export function duplicatePeople(plans: LocationPlan[], others: { name: string; center: CenterId }[] = []): string[] {
  const owner = new Map<string, CenterId>(others.map((o) => [nameKey(o.name), o.center]));
  const errs: string[] = [];
  for (const plan of plans)
    for (const p of plan.people) {
      const k = nameKey(p.name);
      const at = owner.get(k);
      if (at && at !== plan.id)
        errs.push(`"${p.name.trim()}" is already a sales person at ${CENTERS.find((c) => c.id === at)?.name ?? at} this month`);
      else owner.set(k, plan.id);
    }
  return errs;
}

/** "YYYY-MM-01" of the month before. */
export function previousMonth(month: string): string {
  const [y, m] = month.slice(0, 7).split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 2, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-01`;
}
