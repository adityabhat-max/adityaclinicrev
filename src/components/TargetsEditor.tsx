"use client";

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useStickyTable } from "./useStickyTable";
import YearTargets from "./YearTargets";
import AppHeader from "./AppHeader";
import type { CenterId } from "@/lib/centers";
import { monthLabel } from "@/lib/dates";
import { locationErrors, nameKey, type LocationPlan } from "@/lib/targets";
import type { Role } from "@/lib/auth";

interface Location {
  id: CenterId; name: string; target: number; saved: boolean; editable: boolean;
  savedBy: string | null; savedAt: string | null; /** target null = no target yet (a person already on the list, to fill in or remove) */
  people: { name: string; target: number | null }[]; prefilled: boolean;
}
interface MonthData {
  month: string; present: string; months: string[]; role: Role; locations: Location[];
  zenoti: { names: string[]; sales: Record<string, number> };
}
interface Row { key: number; name: string; target: string }
interface Draft { target: string; people: Row[] }

const when = (ts: string) =>
  // Postgres sends "2026-11-19 10:54:14.469+00"; browsers need "T" and a "+00:00" offset
  new Date(ts.replace(" ", "T").replace(/([+-]\d\d)$/, "$1:00")).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" });

const inr = (n: number) => `${n < 0 ? "-" : ""}₹${Math.round(Math.abs(n)).toLocaleString("en-US")}`;
const num = (v: string) => (v.trim() === "" ? NaN : Number(v.replace(/,/g, "")));
const blank = (v: string) => v.trim() === "";
const okNum = (v: string) => Number.isInteger(num(v)) && num(v) >= 0;

let nextKey = 1;
const draftOf = (l: Location): Draft => ({
  target: String(Math.round(l.target)),
  people: l.people.map((p) => ({ key: nextKey++, name: p.name, target: p.target == null ? "" : String(Math.round(p.target)) })),
});
/** A draft as it would be saved. Rows left completely empty are ignored. */
const planOf = (id: CenterId, d: Draft): LocationPlan => ({
  id, target: num(d.target),
  people: d.people.filter((r) => !(blank(r.name) && blank(r.target))).map((r) => ({ name: r.name.trim(), target: num(r.target) })),
});
const same = (a: LocationPlan, b: LocationPlan) => JSON.stringify(a) === JSON.stringify(b);

export default function TargetsEditor({ user, months: initialMonths }: { user: { name: string; role: Role }; months: string[] }) {
  const isOwner = user.role === "owner";
  const [month, setMonth] = useState(initialMonths[0]);
  const [refreshKey, setRefreshKey] = useState(0);
  const [data, setData] = useState<MonthData | null>(null);
  const [drafts, setDrafts] = useState<Partial<Record<CenterId, Draft>>>({});
  const [loaded, setLoaded] = useState<Partial<Record<CenterId, LocationPlan>>>({});
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<CenterId | "all" | null>(null);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");

  const load = useCallback(async (m: string, keepMessage = false) => {
    setLoading(true); setError(""); if (!keepMessage) setDone("");
    const get = () => fetch(`/api/targets?month=${m}`, { cache: "no-store" });
    let res = await get();
    if (res.status >= 500) res = await get(); // a dropped database connection: one more try
    if (res.status === 401) { window.location.href = "/login"; return; }
    const j = await res.json().catch(() => ({}));
    setLoading(false);
    if (!res.ok) { setError(j.error ?? "Could not load targets"); setData(null); return; }
    const d = j as MonthData;
    setData(d);
    const ds = Object.fromEntries(d.locations.map((l) => [l.id, draftOf(l)])) as Record<CenterId, Draft>;
    setDrafts(ds);
    setLoaded(Object.fromEntries(d.locations.map((l) => [l.id, planOf(l.id, ds[l.id])])));
  }, []);

  useEffect(() => { load(month); }, [month, load]);

  const tableRef = useRef<HTMLDivElement>(null);
  useStickyTable(tableRef, !!data && !loading);

  const zenotiNames = useMemo(() => new Map((data?.zenoti.names ?? []).map((n) => [nameKey(n), n])), [data]);
  const label = monthLabel(`${month}-01`);
  const locations = data?.locations ?? [];

  const update = (id: CenterId, f: (d: Draft) => Draft) => setDrafts((all) => ({ ...all, [id]: f(all[id]!) }));
  const setPerson = (id: CenterId, key: number, patch: Partial<Row>) =>
    update(id, (d) => ({ ...d, people: d.people.map((r) => (r.key === key ? { ...r, ...patch } : r)) }));

  const planFor = (id: CenterId) => planOf(id, drafts[id] ?? { target: "", people: [] });
  const errorsFor = (id: CenterId) => locationErrors(planFor(id));
  const dirty = (id: CenterId) => !!loaded[id] && !same(planFor(id), loaded[id]!);
  /** Locations the "save all" button covers: admin → every unsaved one; owner → every one with changes. */
  const pending = locations.filter((l) => l.editable && (isOwner ? dirty(l.id) || !l.saved : !l.saved));

  const lockText = isOwner
    ? "This changes saved targets. The change is logged with your name and the time."
    : "After saving, it is locked. Only the owner can change it.";

  async function save(ids: CenterId[]) {
    setError(""); setDone("");
    const plans = ids.map(planFor);
    const errs = plans.flatMap(locationErrors);
    if (errs.length) { setError(errs.join("; ")); return; }
    const names = ids.map((id) => locations.find((l) => l.id === id)!.name);
    const total = plans.reduce((s, p) => s + p.target, 0);
    const ok = window.confirm(
      `Save targets for ${label}?\n\n${names.length === 1 ? names[0] : `${names.length} locations: ${names.join(", ")}`}\n`
      + `Target${names.length === 1 ? "" : "s total"}: ${inr(total)}\nSales people: ${plans.reduce((s, p) => s + p.people.length, 0)}\n\n${lockText}`);
    if (!ok) return;
    setBusy(ids.length === 1 ? ids[0] : "all");
    const res = await fetch("/api/targets", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ month, locations: plans }),
    });
    const j = await res.json().catch(() => ({}));
    setBusy(null);
    if (res.status === 401) { window.location.href = "/login"; return; }
    if (!res.ok) { setError(j.error ?? "Could not save targets"); if (res.status === 409) load(month, true); return; }
    setDone(`Saved ${names.length === 1 ? names[0] : `${names.length} locations`} for ${label}.`);
    await load(month, true);
    setRefreshKey((k) => k + 1); // year table picks up the change
  }

  const input = (value: string, onChange: (v: string) => void, aria: string, bad = false) => (
    <input className={`targetInput${bad ? " bad" : ""}`} inputMode="numeric" value={value} placeholder="0"
      onChange={(e) => onChange(e.target.value)} aria-label={aria} />
  );

  /** Does a typed name exist in Zenoti (any case)? Shows the person's Zenoti sales this month. */
  const zenotiCheck = (name: string) => {
    if (blank(name)) return null;
    const exact = zenotiNames.get(nameKey(name));
    if (!exact) return <span className="neg">✗ not found in Zenoti</span>;
    const sales = data?.zenoti.sales[nameKey(name)] ?? 0;
    return (
      <span className="pos" title={exact !== name.trim() ? `In Zenoti as "${exact}"` : undefined}>
        ✓ {inr(sales)}{exact !== name.trim() && <span className="muted"> · as “{exact}”</span>}
      </span>
    );
  };

  const total = locations.reduce((s, l) => s + (num(drafts[l.id]?.target ?? "") || 0), 0);

  return (
    <main>
      <AppHeader title="Monthly Targets" subtitle="Location and sales-person targets" active="targets" user={user} />

      <YearTargets refreshKey={refreshKey} />

      <div className="sectionBar">
        <h2>{label} · targets by location</h2>
        {isOwner && data ? (
          <label className="field inline">Month
            <select value={month} onChange={(e) => setMonth(e.target.value)} disabled={loading || !!busy}>
              {data.months.map((m) => <option key={m} value={m}>{monthLabel(`${m}-01`)}</option>)}
            </select>
          </label>
        ) : <span className="muted">Only the present month can be edited</span>}
      </div>
      {loading && <p className="muted">Loading…</p>}
      {error && <p className="error">{error}</p>}
      {done && <p className="pos">{done}</p>}

      {data && !loading && (
        <>
          <p className="openNote">
            {isOwner
              ? <>As the owner you can change any location&apos;s targets in any month, even after they are saved. Every change is logged.</>
              : <>Each location is saved on its own (or use &quot;Save all&quot;). Once a location is saved it is locked, and only the owner can change it.</>}
            {" "}Sales people are optional. Type their names exactly as in Zenoti (upper/lower case doesn&apos;t matter).
            If you add people, their targets must add up to exactly the location target. Sales people don&apos;t change the dashboard&apos;s location numbers.
          </p>

          <datalist id="zenoti-names">
            {data.zenoti.names.map((n) => <option key={n} value={n} />)}
          </datalist>

          <div className="tableWrap targetsTable" ref={tableRef}>
            <table>
              <thead>
                <tr><th>S.No.</th><th className="l">Location / Sales person</th><th>Target ({label})</th>
                  <th>People total</th><th>Check</th><th className="l">Zenoti sales this month</th><th></th></tr>
              </thead>
              <tbody>
                {locations.map((l, i) => {
                  const d = drafts[l.id];
                  if (!d) return null;
                  const plan = planFor(l.id);
                  const errs = errorsFor(l.id);
                  const peopleSum = plan.people.reduce((s, p) => s + (Number.isFinite(p.target) ? p.target : 0), 0);
                  const diff = peopleSum - (Number.isFinite(plan.target) ? plan.target : 0);
                  const changed = dirty(l.id);
                  const canSave = l.editable && !errs.length && (isOwner ? changed || !l.saved : !l.saved);
                  return (
                    <Fragment key={l.id}>
                      <tr className="centerRow">
                        <td>{i + 1}</td>
                        <td className="l">
                          <b>{l.name}</b>
                          <div className="locStatus">
                            {l.saved
                              ? <>🔒 Saved{l.savedBy && <> by {l.savedBy}</>}{l.savedAt && <> · {when(l.savedAt)}</>}</>
                              : <>Not saved yet{l.prefilled && l.editable && " · sales people already at this location"}</>}
                            {changed && <b className="neg"> · unsaved changes</b>}
                          </div>
                        </td>
                        <td>{l.editable
                          ? input(d.target, (v) => update(l.id, (x) => ({ ...x, target: v })), `Target for ${l.name}`, !okNum(d.target))
                          : inr(l.target)}</td>
                        <td>{plan.people.length ? inr(peopleSum) : "—"}</td>
                        <td className={!plan.people.length ? "muted" : diff === 0 ? "pos" : "neg"}>
                          {!plan.people.length ? "no people" : diff === 0 ? "✓ adds up" : diff < 0 ? `${inr(-diff)} short` : `${inr(diff)} over`}
                        </td>
                        <td></td>
                        <td>{l.editable && (
                          <button type="button" className="primary mini" disabled={!canSave || !!busy}
                            title={errs.length ? errs.join("; ") : undefined} onClick={() => save([l.id])}>
                            {busy === l.id ? "Saving…" : l.saved ? "Save changes" : "Save"}
                          </button>
                        )}</td>
                      </tr>
                      {d.people.map((r) => (
                        <tr key={r.key} className="sub">
                          <td></td>
                          <td className="l person">{l.editable
                            ? <input className={`nameInput${blank(r.name) && !blank(r.target) ? " bad" : ""}`} list="zenoti-names" value={r.name}
                                placeholder="Name as in Zenoti" maxLength={120} aria-label={`Sales person at ${l.name}`}
                                onChange={(e) => setPerson(l.id, r.key, { name: e.target.value })} />
                            : r.name}</td>
                          <td>{l.editable
                            ? input(r.target, (v) => setPerson(l.id, r.key, { target: v }), `Target for ${r.name || "sales person"}`,
                                !blank(r.name) && !okNum(r.target))
                            : inr(num(r.target))}</td>
                          <td></td><td></td>
                          <td className="l">{zenotiCheck(r.name)}</td>
                          <td>{l.editable && (
                            <button type="button" className="link" aria-label={`Remove ${r.name || "row"}`}
                              onClick={() => update(l.id, (x) => ({ ...x, people: x.people.filter((p) => p.key !== r.key) }))}>✕</button>
                          )}</td>
                        </tr>
                      ))}
                      {l.editable && (
                        <tr className="sub">
                          <td></td>
                          <td className="l person" colSpan={6}>
                            <button type="button" className="link"
                              onClick={() => update(l.id, (x) => ({ ...x, people: [...x.people, { key: nextKey++, name: "", target: "" }] }))}>
                              + Add sales person
                            </button>
                            {d.people.some((r) => !blank(r.name) && blank(r.target)) && (
                              <button type="button" className="link rowAction"
                                onClick={() => update(l.id, (x) => ({ ...x, people: x.people.filter((r) => blank(r.name) || !blank(r.target)) }))}>
                                Remove people without a target
                              </button>
                            )}
                            {!!errs.length && <span className="neg locErr">{errs[0]}</span>}
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
              <tfoot>
                <tr><td colSpan={2} className="l">TOTAL</td><td>{inr(total)}</td><td colSpan={4}></td></tr>
              </tfoot>
            </table>
          </div>

          {pending.length > 0 && (
            <div className="adminBar">
              <button type="button" className="primary" disabled={!!busy || pending.some((l) => errorsFor(l.id).length > 0)}
                onClick={() => save(pending.map((l) => l.id))}>
                {busy === "all" ? "Saving…" : isOwner ? `Save all unsaved and changed (${pending.length})` : `Save all unsaved locations (${pending.length})`}
              </button>
              <span className="muted">
                {pending.some((l) => errorsFor(l.id).length > 0)
                  ? `${pending.filter((l) => errorsFor(l.id).length > 0).length} location(s) need fixing first. `
                  : ""}
                {lockText}
              </span>
            </div>
          )}
        </>
      )}
    </main>
  );
}
