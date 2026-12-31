import { describe, expect, it } from "vitest";
import { bookingLinks, bookingReminders, readConfirmation } from "@/modules/trips/booking";

const party = { adults: 2, childAges: [7, 3] };
const link = (kind: "flight" | "lodging" | "train", title: string, extra: { bookingUrl?: string; returnOn?: string } = {}) =>
  bookingLinks({ kind, title, bookingUrl: extra.bookingUrl ?? null }, { from: "2027-07-12", to: "2027-07-15" }, "Wengen", party, extra.returnOn ?? null);

describe("booking links", () => {
  it("fills in dates and children's ages", () => {
    const u = new URL(link("lodging", "Stay in Wengen")[0].url);
    expect(u.host).toBe("www.booking.com");
    expect([u.searchParams.get("ss"), u.searchParams.get("checkin"), u.searchParams.get("checkout"), u.searchParams.getAll("age")]).toEqual(["Wengen", "2027-07-12", "2027-07-15", ["7", "3"]]);
    expect(new URL(link("lodging", "Hotel Falken")[0].url).searchParams.get("ss")).toBe("Hotel Falken, Wengen");
  });
  it("puts a saved page first and offers a round trip", () => {
    expect(link("train", "Train to Wengen", { bookingUrl: "https://www.sbb.ch/en" })[0].url).toBe("https://www.sbb.ch/en");
    expect(link("train", "x", { bookingUrl: "javascript:alert(1)" }).map((l) => l.label)).toEqual(["Find tickets"]);
    expect(link("flight", "Fly PHL to ZRH", { returnOn: "2027-07-19" }).map((l) => l.label)).toEqual(["Google Flights, round trip", "One way"]);
    expect(new URL(link("flight", "PHL to ZRH, then train to Lucerne")[0].url).searchParams.get("q")).toBe("PHL to ZRH on 2027-07-12");
    expect(link("flight", "Train to Zurich, then fly home")[0].url).toBe("https://www.google.com/travel/flights");
  });
});

describe("reading a confirmation", () => {
  it("reads a hotel email", () => {
    const r = readConfirmation("Your booking is confirmed!\nBooking number: 4482.913.775\nRoom subtotal $1,100.00\nTotal price: US$1,248.50\nFree cancellation until 9 July 2027 23:59 CEST.");
    expect(r).toEqual({ confirmation: "4482.913.775", cost: 1248.5, freeCancelUntil: "2027-07-09" });
  });
  it("reads an airline email", () => {
    expect(readConfirmation("Thank you for flying\nRecord locator: KQZVTM\nTotal paid $3,412.80")).toEqual({ confirmation: "KQZVTM", cost: 3412.8, freeCancelUntil: null });
  });
  it("'before' means the day before", () => {
    expect(readConfirmation("Cancel for free before July 10, 2027").freeCancelUntil).toBe("2027-07-09");
  });
  it("leaves unsure things empty", () => {
    expect(readConfirmation("BOOKING DETAILS\nReservation details below. Total CHF 900.00. Free cancellation until 07/08/2027.")).toEqual({ confirmation: null, cost: null, freeCancelUntil: null });
    expect(readConfirmation("")).toEqual({ confirmation: null, cost: null, freeCancelUntil: null });
  });
});

describe("booking reminders", () => {
  const s = { id: "a", title: "Hotel", bookingStatus: "booked" as const, bookingOpensOn: null, freeCancelUntil: "2027-07-09", backupForId: null };
  it("warns once ahead and once on the day", () => {
    expect(bookingReminders([s], "2027-07-05")).toEqual([]);
    expect(bookingReminders([s], "2027-07-06")).toEqual(bookingReminders([s], "2027-07-08"));
    expect(bookingReminders([{ ...s, backupForId: "b" }], "2027-07-09")[0].line).toBe("Hotel (backup): last day to cancel free");
    expect(bookingReminders([{ ...s, bookingStatus: "cancelled" }], "2027-07-09")).toEqual([]);
    expect(bookingReminders([{ ...s, bookingStatus: "needs_booking", bookingOpensOn: "2027-03-01" }], "2027-03-01")[0].line).toContain("opens today");
  });
});
