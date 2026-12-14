import { NextResponse, type NextRequest } from "next/server";
import { canManage, SESSION_COOKIE, verifySession } from "@/lib/auth";
import {
  DuplicatePersonError, fetchLocationPeople, fetchLocationSaves, fetchSellerSales, fetchTargetMonths, fetchTargets,
  saveLocationTargets, SetupMissingError, TargetsLockedError,
} from "@/lib/db";
import { CENTERS, type CenterId } from "@/lib/centers";
import { editableMonths } from "@/lib/dates";
import { getLiveRoster } from "@/lib/liveRoster";
import { locationErrors, MAX_NAME, nameKey, previousMonth, type LocationPlan } from "@/lib/targets";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

async function manager(req: NextRequest) {
  const s = await verifySession(req.cookies.get(SESSION_COOKIE)?.value);
  if (!s) return { denied: NextResponse.json({ error: "Not logged in" }, { status: 401 }) };
  if (!canManage(s.role)) return { denied: NextResponse.json({ error: "Only the owner or admin can manage targets" }, { status: 403 }) };
  return { session: s };
}

/** Months the owner can open and change: January of the present year up to the present month. */
function ownerMonths(present: string): string[] {
  const [y, m] = present.split("-").map(Number);
  return Array.from({ length: m }, (_, i) => `${y}-${String(m - i).padStart(2, "0")}`); // newest first
}

/**
 * GET ?month=YYYY-MM → each location's target, sales people and save status, plus Zenoti names for the name check.
 * Admin: the present month; a location is editable until it is saved. Owner: every location, any month this year.
 */
export async function GET(req: NextRequest) {
  const { denied, session } = await manager(req);
  if (denied) return denied;
  const owner = session!.role === "owner";
  const month = req.nextUrl.searchParams.get("month") ?? "";
  if (!MONTH.test(month)) return NextResponse.json({ error: "Invalid month" }, { status: 400 });
  const present = editableMonths()[0];
  try {
    const m = `${month}-01`;
    const [saved, people, saves, savedMonths, prevPeople, zenoti, live] = await Promise.all([
      fetchTargets(m, { fresh: true }), fetchLocationPeople(m), fetchLocationSaves(m), fetchTargetMonths(),
      fetchLocationPeople(previousMonth(m)).catch(() => ({} as Awaited<ReturnType<typeof fetchLocationPeople>>)),
      fetchSellerSales(m).catch(() => ({ names: [], sales: {} })),
      getLiveRoster(), // the dashboard's sales-people list (roster.ts + people added from Zenoti)
    ]);
    const months = [...new Set([...(owner ? ownerMonths(present) : [present]), ...savedMonths.filter((x) => x <= present)])]
      .sort().reverse();
    if (!months.includes(month)) return NextResponse.json({ error: "No targets were saved for that month" }, { status: 404 });

    const locations = CENTERS.map((c) => {
      const isSaved = saved[c.id] !== undefined;
      const editable = owner ? month <= present : month === present && !isSaved;
      // A saved location shows what was saved. An unsaved one starts with the sales people already there:
      // the dashboard's list for that location plus anyone saved there last month, with last month's target
      // where there is one (otherwise blank, to fill in or remove).
      let list: { name: string; target: number | null }[];
      let prefilled = false;
      if (isSaved || people[c.id]?.length) list = people[c.id] ?? [];
      else {
        const last = new Map((prevPeople[c.id] ?? []).map((p) => [nameKey(p.name), p]));
        const seen = new Set<string>();
        list = [];
        for (const name of [...live.roster[c.id] ?? [], ...(prevPeople[c.id] ?? []).map((p) => p.name)]) {
          if (seen.has(nameKey(name))) continue;
          seen.add(nameKey(name));
          list.push({ name: last.get(nameKey(name))?.name ?? name, target: last.get(nameKey(name))?.target ?? null });
        }
        prefilled = list.length > 0;
      }
      return {
        id: c.id, name: c.name, target: saved[c.id] ?? c.target, saved: isSaved, editable,
        savedBy: saves[c.id]?.by ?? null, savedAt: saves[c.id]?.at ?? null, people: list, prefilled,
      };
    });
    return NextResponse.json({ month, present, months, role: session!.role, locations, zenoti });
  } catch (e) {
    console.error(e);
    return NextResponse.json({ error: "Could not load targets" }, { status: 500 });
  }
}

/**
 * POST { month: "YYYY-MM", locations: [{ id, target, people: [{ name, target }] }] }
 * Admin: present month, locations not saved yet; each is locked once saved.
 * Owner: any month this year up to the present one, any location (changes are logged).
 * People are optional; when given they must add up to exactly the location target.
 */
export async function POST(req: NextRequest) {
  const { denied, session } = await manager(req);
  if (denied) return denied;
  const owner = session!.role === "owner";
  const present = editableMonths()[0];

  const body = (await req.json().catch(() => null)) as { month?: unknown; locations?: unknown } | null;
  const month = typeof body?.month === "string" ? body.month : "";
  if (!MONTH.test(month) || !Array.isArray(body?.locations) || !body.locations.length || body.locations.length > CENTERS.length)
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  if (owner ? !ownerMonths(present).includes(month) : month !== present)
    return NextResponse.json({ error: owner ? "Pick a month of this year, up to the present month" : "Targets can only be saved for the present month" }, { status: 400 });

  const num = (v: unknown) => (typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN);
  const plans: LocationPlan[] = [];
  for (const raw of body.locations as { id?: unknown; target?: unknown; people?: unknown }[]) {
    const id = CENTERS.find((c) => c.id === raw?.id)?.id as CenterId | undefined;
    if (!id) return NextResponse.json({ error: "Unknown location" }, { status: 400 });
    if (plans.some((p) => p.id === id)) return NextResponse.json({ error: "A location is listed twice" }, { status: 400 });
    if (!Array.isArray(raw.people) || raw.people.length > 200) return NextResponse.json({ error: "Invalid request" }, { status: 400 });
    plans.push({
      id, target: num(raw.target),
      people: (raw.people as { name?: unknown; target?: unknown }[]).map((p) => ({
        name: typeof p?.name === "string" ? p.name.trim().slice(0, MAX_NAME + 1) : "", target: num(p?.target),
      })),
    });
  }
  const errs = plans.flatMap(locationErrors);
  if (errs.length) return NextResponse.json({ error: errs.join("; ") }, { status: 400 });

  try {
    await saveLocationTargets(`${month}-01`, plans, session!.email, owner ? "owner" : "admin");
    return NextResponse.json({ ok: true });
  } catch (e) {
    if (e instanceof TargetsLockedError)
      return NextResponse.json({ error: `${e.message || "This location"} is already saved and locked. Only the owner can change it.` }, { status: 409 });
    if (e instanceof DuplicatePersonError) return NextResponse.json({ error: e.message }, { status: 400 });
    if (e instanceof SetupMissingError)
      return NextResponse.json({ error: e.message === "people"
        ? "Saving sales people needs the one-time database setup (the SQL in the README). Until then, remove the sales people and save the location target on its own. Nothing was saved."
        : "Changing saved targets needs the one-time database setup (the SQL in the README). Nothing was saved." }, { status: 500 });
    console.error(e);
    const msg = e instanceof Error && /permission denied/i.test(e.message)
      ? "The database login is not allowed to do this yet (run the grants from the README). Nothing was saved."
      : "Could not save targets";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
