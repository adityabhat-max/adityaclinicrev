import { describe, expect, it } from "vitest";
import { duplicatePeople, locationErrors, nameKey } from "./targets";

describe("per-location targets", () => {
  it("a location can be saved without sales people", () => {
    expect(locationErrors({ id: "MOH", target: 2_100_000, people: [] })).toEqual([]);
  });

  it("sales people must add up to exactly the location target", () => {
    expect(locationErrors({ id: "MOH", target: 2_100_000, people: [
      { name: "Vinay Kumari Rana (MOH)", target: 1_500_000 }, { name: "Someone New", target: 600_000 },
    ] })).toEqual([]);
    const [err] = locationErrors({ id: "MOH", target: 2_100_000, people: [{ name: "Vinay Kumari Rana (MOH)", target: 2_000_000 }] });
    expect(err).toMatch(/Mohali: .*₹100,000 short/);
    expect(locationErrors({ id: "MOH", target: 100, people: [{ name: "A", target: 150 }] })[0]).toMatch(/₹50 over/);
  });

  it("every person needs a name and a whole, non-negative target (0 is allowed)", () => {
    expect(locationErrors({ id: "GK", target: 0, people: [{ name: "A", target: 0 }] })).toEqual([]);
    expect(locationErrors({ id: "GK", target: 10, people: [{ name: " ", target: 10 }] })[0]).toMatch(/no name/);
    expect(locationErrors({ id: "GK", target: 10, people: [{ name: "A", target: NaN }] })[0]).toMatch(/valid target for "A"/);
    expect(locationErrors({ id: "GK", target: 10, people: [{ name: "A", target: -1 }] })[0]).toMatch(/valid target/);
    expect(locationErrors({ id: "GK", target: 10.5, people: [] })[0]).toMatch(/valid location target/);
  });

  it("names are matched without caring about upper/lower case", () => {
    expect(nameKey("  Vinay Kumari Rana (MOH) ")).toBe(nameKey("vinay kumari rana (moh)"));
    expect(locationErrors({ id: "GK", target: 20, people: [{ name: "Tanya", target: 10 }, { name: "TANYA", target: 10 }] })[0])
      .toMatch(/listed twice/);
  });

  it("the same person can't be under two locations in one month", () => {
    const plans = [{ id: "GK" as const, target: 10, people: [{ name: "tanya gambhir - (gk)", target: 10 }] }];
    expect(duplicatePeople(plans, [{ name: "Tanya Gambhir - (GK)", center: "VV" }])[0]).toMatch(/already a sales person at Vasant Vihar/);
    expect(duplicatePeople(plans, [{ name: "Tanya Gambhir - (GK)", center: "GK" }])).toEqual([]); // same location = being replaced
    expect(duplicatePeople([...plans, { id: "VV", target: 5, people: [{ name: "Tanya Gambhir - (GK)", target: 5 }] }])).toHaveLength(1);
  });
});
