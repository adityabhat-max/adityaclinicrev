import "server-only";
import { fetchSellerNames } from "./db";
import { ROSTER } from "./roster";
import { buildLiveRoster, type AutoAdded } from "./rosterCheck";
import { rosterPeople, type RosterPerson } from "./targets";
import type { CenterId } from "./centers";

export interface LiveRoster { roster: Record<CenterId, string[]>; people: RosterPerson[]; added: AutoAdded[]; error: boolean }

/**
 * The roster every page uses: roster.ts + sales people auto-added from the Zenoti names (see rosterCheck.ts).
 * If the names can't be read, falls back to roster.ts and says so (`error`).
 */
export async function getLiveRoster(): Promise<LiveRoster> {
  try {
    const { roster, added } = buildLiveRoster(await fetchSellerNames());
    return { roster, people: rosterPeople(roster), added, error: false };
  } catch (e) {
    console.error(e);
    return { roster: ROSTER, people: rosterPeople(ROSTER), added: [], error: true };
  }
}
