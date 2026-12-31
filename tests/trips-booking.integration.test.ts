import { beforeEach, describe, expect, it, vi } from "vitest";
import { freshDb } from "./helpers/db";

vi.mock("@/core/ai/run", () => ({ runStructured: vi.fn(), runWebResearch: vi.fn() }));
vi.mock("@/core/net/outbound", () => ({ outboundFetch: async () => new Response("{}", { status: 404 }) }));
const trips = await import("@/modules/trips/api");

const at = (d: string) => new Date(`${d}T12:00:00Z`);
let tripId: string;
let hotel: string;
const booked = { provider: null, confirmation: "4482913775", cost: 1200, freeCancelUntil: "2027-07-08", paidWithAccountId: null };

beforeEach(async () => {
  await freshDb();
  ({ id: tripId } = await trips.createTrip({ name: "Alps", places: [], startDate: "2027-07-10", endDate: "2027-07-13", budget: null }));
  await trips.addItineraryItem(tripId, { destinationId: null, kind: "lodging", title: "Stay in Wengen", startsAt: at("2027-07-10"), endsAt: at("2027-07-13"), timezone: null, endTimezone: null, location: null, confirmation: null, notes: null, provider: "Direct", bookingUrl: null, bookingOpensOn: null, cost: 1000, gfVetted: false });
  hotel = (await trips.listItinerary(tripId))[0].id;
});
const plan = async () => (await trips.tripPlan("alps", "2027-06-01"))!;

describe("booking a step", () => {
  it("records it, keeps a backup out of the plan, and swaps it in", async () => {
    await trips.markBooked(hotel, booked);
    expect((await plan()).steps[0]).toMatchObject({ bookingStatus: "booked", provider: "Direct", cost: 1200 });

    await trips.addBackup(hotel, { title: "Hotel Falken", provider: null, confirmation: null, cost: 900, freeCancelUntil: "2027-07-07" });
    let p = await plan();
    expect(p.steps.map((s) => s.title)).toEqual(["Stay in Wengen"]);
    expect(p.backups.map((s) => s.title)).toEqual(["Hotel Falken"]);
    expect(p.order.cancelBy.map((s) => s.title)).toEqual(["Hotel Falken", "Stay in Wengen"]);
    expect(await trips.listTripReminders("2027-07-07")).toHaveLength(2);

    await trips.useBackup(p.backups[0].id);
    p = await plan();
    expect(p.steps.map((s) => s.title)).toEqual(["Hotel Falken"]);
    expect(p.backups).toEqual([]);
  });

  it("a backup takes over by itself when the main one is cancelled", async () => {
    await trips.markBooked(hotel, booked);
    await trips.addBackup(hotel, { title: "Hotel Falken", provider: null, confirmation: null, cost: 900, freeCancelUntil: "2027-07-07" });
    await trips.markCancelled(hotel);
    expect((await plan()).steps.map((s) => s.title)).toEqual(["Hotel Falken"]);
  });

  it("refuses an unknown card", async () => {
    await expect(trips.markBooked(hotel, { ...booked, paidWithAccountId: crypto.randomUUID() })).rejects.toThrow("Card");
  });
});
