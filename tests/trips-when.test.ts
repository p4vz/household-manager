import { describe, expect, it } from "vitest";
import { scrubReferenceText } from "@/core/ai/sanitize";
import { ANY_TIME, describeWhen, inWindows, leaveWindows, nightsRange } from "@/modules/trips/when";

const TODAY = "2026-12-31";

describe("loose dates", () => {
  it("turns any mix of dials into leaving dates, never an error", () => {
    expect(leaveWindows({ ...ANY_TIME, mode: "months", months: ["2027-08", "2027-07", "2027-10"] }, TODAY)).toEqual([
      { from: "2027-07-01", to: "2027-08-31" },
      { from: "2027-10-01", to: "2027-10-31" },
    ]);
    expect(leaveWindows({ ...ANY_TIME, mode: "around", around: "2027-07-10", plusMinus: 4 }, TODAY)).toEqual([{ from: "2027-07-06", to: "2027-07-14" }]);
    for (const d of [ANY_TIME, { ...ANY_TIME, mode: "months" as const, months: ["2020-01"] }, { ...ANY_TIME, mode: "around" as const }]) {
      const [w] = leaveWindows(d, TODAY);
      expect(w.from > TODAY && w.to > w.from).toBe(true);
    }
    expect(inWindows([{ from: "2027-07-01", to: "2027-07-31" }], "2027-07-31")).toBe(true);
  });

  it("treats length as a range", () => {
    expect(nightsRange({ days: 10, daysPlusMinus: 2 })).toEqual({ min: 7, max: 11 });
    expect(nightsRange({ days: 1, daysPlusMinus: 2 }).min).toBe(1);
  });

  it("describes it in words the scrubber leaves alone", () => {
    const text = describeWhen({ ...ANY_TIME, mode: "months", months: ["2027-08", "2027-07"], days: 10 });
    expect(text).toBe("July 2027 or August 2027, about 10 days (give or take 2 days)");
    expect(scrubReferenceText(text)).toBe(text);
  });
});
