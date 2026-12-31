"use server";

import { revalidatePath } from "@/core/kiosk/pulse";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { z } from "zod";
import { authedAction } from "@/core/actions/authed-action";
import { requireUser } from "@/core/auth/guard";
import { householdTimeZone, zonedParts } from "@/core/time/zoned";
import {
  BOOKING_STATUSES,
  DAY_PARTS,
  DISTANCES,
  DOCUMENT_KINDS,
  FIRMNESS,
  FlightQuerySchema,
  HotelQuerySchema,
  GF_STATUSES,
  ITINERARY_KINDS,
  MAX_DOCUMENT_BYTES,
  PACES,
  PRIORITIES,
  PROGRAM_IDS,
  PACKING_CATEGORIES,
  SPLITS,
  TRIP_TYPES,
  addBackup,
  addPastTrip,
  bookFare,
  deletePastTrip,
  draftForAi,
  fareDials,
  followStep,
  hideFare,
  lookForFares,
  nameMask,
  partyOf,
  readDraft,
  saveTastes,
  setTripWatching,
  startTripDeals,
  tasteNotes,
  watchFares,
  type Feedback,
  adjustRoute,
  askForRound,
  changeDials,
  checkRoutePrices,
  findStays,
  markOption,
  pickStay,
  sayInPlan,
  showStage,
  addDestination,
  addDiningPlace,
  addDocument,
  addItineraryItem,
  addOpenTime,
  addOption,
  addPackingItem,
  addPointsGoal,
  addPriceWatch,
  addTemplateItem,
  addTraveler,
  archiveTrip,
  cancelTrip,
  checkPrice,
  chooseRoute,
  claimIdeas,
  setBookingCodeSharing,
  createEmptyList,
  createTemplate,
  createTrip,
  deleteDestination,
  deleteDiningPlace,
  deleteDocument,
  deleteItineraryItem,
  deleteOpenTime,
  deleteOption,
  deletePackingItem,
  deletePlan,
  deletePointsGoal,
  deletePriceWatch,
  deleteTemplate,
  deleteTemplateItem,
  deleteTraveler,
  deleteTriviaFact,
  discoverNearby,
  fillIdeas,
  getPlanRequest,
  generateCardsForDestination,
  generateHuntFor,
  generateQuizFor,
  generateTriviaFor,
  importPastedPlaces,
  openDocument,
  pickOption,
  recordQuizAttempt,
  runPlan,
  saveDietProfile,
  saveEmergencyInfo,
  saveListAsTemplate,
  savePointsBalance,
  setGroups,
  setPriceTarget,
  startPlan,
  suggestForList,
  toggleCardVerified,
  toggleHuntTask,
  togglePackingItem,
  updateBooking,
  useBackup as putBackupInPlace,
  updateDestination,
  updateDiningPlace,
  updateKeyPoint,
  updateTrip,
  applyTemplateToTrip,
  dismissTripCharges,
  linkTripCharges,
  markBooked,
  markCancelled,
  unlinkTripCharges,
} from "@/modules/trips/api";
import { viewerFromLabel } from "@/modules/finance/api";
import { zonedToUtc } from "@/modules/trips/ui/format";

/**
 * Every trip mutation. Each is built with authedAction (allowlist + input
 * validation), then revalidates the trips pages. Forms post FormData; the
 * helpers below turn it into plain objects for the Zod schemas.
 */

const str = (f: FormData, k: string) => {
  const v = f.get(k);
  return typeof v === "string" && v.trim() ? v.trim() : null;
};
const isoDate = z.iso.date();
const optDate = isoDate.nullable();
const id = z.uuid();
const optId = id.nullable();
const text = (max: number) => z.string().max(max).nullable();
const money = z.coerce.number().min(0).max(1_000_000).nullable();
const lines = (s: string | null) => (s ?? "").split(",").map((x) => x.trim()).filter(Boolean);

function refresh() {
  revalidatePath("/trips", "layout");
}

/** Server-action errors become a redirect back with a message, so plain forms can show them. */
async function guarded(back: string, fn: () => Promise<unknown>) {
  let error: string | null = null;
  try {
    await fn();
  } catch (err) {
    if (err instanceof Error && /NEXT_REDIRECT/.test(err.message)) throw err;
    error = err instanceof Error ? err.message : "Something went wrong";
  }
  refresh();
  if (error) redirect(`${back}${back.includes("?") ? "&" : "?"}error=${encodeURIComponent(error.slice(0, 200))}`);
}

const backTo = (f: FormData) => {
  const b = str(f, "back");
  return b && b.startsWith("/trips") ? b : "/trips";
};

// ---------- trips ----------

const NewTrip = z
  .object({ name: z.string().min(1).max(120), startDate: isoDate, endDate: isoDate, places: z.array(z.string().max(120)).max(20), budget: money })
  .refine((t) => t.endDate >= t.startDate, "The trip ends before it starts");

const newTrip = authedAction(NewTrip, (t) => createTrip(t));

export async function createTripAction(f: FormData) {
  let slug = "";
  await guarded("/trips", async () => {
    ({ slug } = await newTrip({
      name: str(f, "name"),
      startDate: str(f, "startDate"),
      endDate: str(f, "endDate"),
      places: lines(str(f, "places")),
      budget: str(f, "budget"),
    }));
  });
  redirect(`/trips/${slug}`);
}

const editTrip = authedAction(
  z.object({ tripId: id, name: z.string().min(1).max(120), startDate: isoDate, endDate: isoDate, budget: money, notes: text(4000) }),
  ({ tripId, ...p }) => updateTrip(tripId, p),
);
export async function updateTripAction(f: FormData) {
  await guarded(backTo(f), () =>
    editTrip({ tripId: str(f, "tripId"), name: str(f, "name"), startDate: str(f, "startDate"), endDate: str(f, "endDate"), budget: str(f, "budget"), notes: str(f, "notes") }),
  );
}

const tripOp = (op: (tripId: string) => Promise<unknown>) => authedAction(z.object({ tripId: id }), ({ tripId }) => op(tripId));
const cancel = tripOp(cancelTrip);
const archive = tripOp(archiveTrip);

export async function cancelTripAction(f: FormData) {
  await guarded(backTo(f), () => cancel({ tripId: str(f, "tripId") }));
}
export async function archiveTripAction(f: FormData) {
  await guarded("/trips", () => archive({ tripId: str(f, "tripId") }));
  redirect("/trips");
}

const codeSharing = authedAction(z.object({ tripId: id, on: z.boolean() }), ({ tripId, on }) => setBookingCodeSharing(tripId, on));
export async function setBookingCodeSharingAction(f: FormData) {
  await guarded(backTo(f), () => codeSharing({ tripId: str(f, "tripId"), on: str(f, "on") === "true" }));
}

// ---------- planning ----------

const wish = z.string().max(1000).nullable();
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const count = (min: number, max: number) => z.coerce.number().int().min(min).max(max);
/** Every dial has a default, so none of them can stop a plan from starting. */
const Dials = z.object({
  idea: z.string().max(1500),
  tripType: z.enum(TRIP_TYPES),
  when: z.object({
    mode: z.enum(["months", "around", "any"]),
    months: z.array(month).max(24),
    around: isoDate.nullable(),
    plusMinus: count(0, 60),
    days: count(1, 45).nullable(),
    daysPlusMinus: count(0, 14),
    note: z.string().max(200).nullable(),
  }),
  flyFrom: z.string().max(80),
  distance: z.enum(DISTANCES),
  priority: z.enum(PRIORITIES),
  bases: count(1, 10).nullable(),
  nonstop: z.boolean(),
  budget: money,
  maxFare: count(1, 1_000_000).nullable(),
  pace: z.enum(PACES),
  split: z.enum(SPLITS),
  maxTravelHours: z.coerce.number().min(1).max(40).nullable(),
  stays: wish,
  mustDos: wish,
  avoid: wish,
});
const readDials = (f: FormData) => {
  const months = f.getAll("months").filter((m): m is string => typeof m === "string" && m !== "");
  const around = str(f, "around");
  return {
    idea: str(f, "idea") ?? "Surprise us",
    tripType: str(f, "tripType") ?? "either",
    when: {
      // A date is more exact than a month, so it wins when both are filled in.
      mode: around ? "around" : months.length ? "months" : "any",
      months,
      around,
      plusMinus: str(f, "plusMinus") ?? 3,
      days: str(f, "days"),
      daysPlusMinus: str(f, "daysPlusMinus") ?? 2,
      note: str(f, "whenNote"),
    },
    flyFrom: str(f, "flyFrom") ?? "PHL, EWR, JFK",
    distance: str(f, "distance") ?? "any",
    priority: str(f, "priority") ?? "balance",
    bases: str(f, "bases"),
    nonstop: str(f, "nonstop") === "only",
    budget: str(f, "budget"),
    maxFare: str(f, "maxFare"),
    pace: str(f, "pace") ?? "balanced",
    split: str(f, "split") ?? "sometimes",
    maxTravelHours: str(f, "maxTravelHours"),
    stays: str(f, "stays"),
    mustDos: str(f, "mustDos"),
    avoid: str(f, "avoid"),
  };
};

const plan = authedAction(
  Dials.extend({ travelerIds: z.array(id).max(12), adults: count(0, 8), childAges: z.array(count(0, 17)).max(8) }),
  async (input) => {
    const requestId = await startPlan(input);
    after(() => Promise.all([runPlan(requestId), lookForFares(requestId)]));
    return requestId;
  },
);
export async function startPlanAction(f: FormData) {
  let requestId = "";
  // On an error, hand back what was typed so it isn't lost.
  const typed = new URLSearchParams([...f].flatMap(([k, v]) => (typeof v === "string" && v && !k.startsWith("$") && k !== "travelerIds" ? [[k, v]] : [])));
  await guarded(`/trips/plan?${typed}`, async () => {
    requestId = await plan({ ...readDials(f), travelerIds: f.getAll("travelerIds"), adults: str(f, "adults") ?? 0, childAges: lines(str(f, "childAges")) });
  });
  redirect(`/trips/plan/${requestId}`);
}

const dials = authedAction(Dials.extend({ id }), ({ id, ...d }) => changeDials(id, d));
export async function changeDialsAction(f: FormData) {
  await guarded(backTo(f), () => dials({ id: str(f, "id"), ...readDials(f) }));
}

const optionId = z.string().regex(/^[ir]\d{1,4}$/);
const round = authedAction(
  z.object({ id, kind: z.enum(["again", "ideas", "routes"]), ideaIds: z.array(optionId).max(4) }),
  async ({ id, kind, ideaIds }) => {
    if (await askForRound(id, kind === "routes" ? { kind, ideaIds } : kind === "ideas" ? { kind } : "again")) after(() => runPlan(id));
  },
);
export async function nextRoundAction(f: FormData) {
  await guarded(backTo(f), () => round({ id: str(f, "id"), kind: str(f, "kind"), ideaIds: f.getAll("ideaIds") }));
}

const mark = authedAction(z.object({ id, option: optionId, mark: z.enum(["keep", "drop"]).nullable() }), (p) => markOption(p.id, p.option, p.mark));
export async function markOptionAction(f: FormData) {
  await guarded(backTo(f), () => mark({ id: str(f, "id"), option: str(f, "option"), mark: str(f, "mark") }));
}

const stage = authedAction(z.object({ id, stage: z.enum(["ideas", "routes"]) }), (p) => showStage(p.id, p.stage));
export async function showStageAction(f: FormData) {
  await guarded(backTo(f), () => stage({ id: str(f, "id"), stage: str(f, "stage") }));
}

const say = authedAction(z.object({ id, text: z.string({ error: "Write a message first" }).min(1).max(1500) }), async ({ id, text }, user) => {
  if (await sayInPlan(id, viewerFromLabel(user.owner), text)) after(() => runPlan(id));
});
export async function sayInPlanAction(f: FormData) {
  await guarded(backTo(f), () => say({ id: str(f, "id"), text: str(f, "text") }));
}

const adjust = authedAction(z.object({ id, route: optionId, nights: z.array(count(1, 30)).max(12), leave: isoDate.nullable(), check: z.boolean() }), async ({ id, route, check, ...p }) => {
  await adjustRoute(id, route, p);
  if (check) after(() => checkRoutePrices(id, route));
});
export async function adjustRouteAction(f: FormData) {
  await guarded(backTo(f), () => adjust({ id: str(f, "id"), route: str(f, "route"), nights: f.getAll("nights"), leave: str(f, "leave"), check: str(f, "check") === "yes" }));
}

const dropPlan = authedAction(z.object({ id }), ({ id }) => deletePlan(id));
export async function deletePlanAction(f: FormData) {
  await guarded("/trips/plan", () => dropPlan({ id: str(f, "id") }));
  redirect("/trips/plan");
}

const choose = authedAction(z.object({ id, route: optionId, startDate: isoDate }), async ({ id, route, startDate }) => {
  const trip = await chooseRoute(id, route, startDate);
  const slots = await claimIdeas(trip.id);
  after(() => Promise.all([fillIdeas(trip.id, slots), startTripDeals(trip.id)]));
  return trip.slug;
});
export async function chooseRouteAction(f: FormData) {
  let slug = "";
  await guarded(backTo(f), async () => {
    slug = await choose({ id: str(f, "id"), route: str(f, "route"), startDate: str(f, "startDate") });
  });
  redirect(`/trips/${slug}/plan`);
}

// ---------- fares ----------

const watching = authedAction(z.object({ id, on: z.boolean() }), (p) => watchFares(p.id, p.on));
export async function watchFaresAction(f: FormData) {
  await guarded(backTo(f), () => watching({ id: str(f, "id"), on: str(f, "on") === "yes" }));
}
const lookNow = authedAction(z.object({ id }), ({ id }) => lookForFares(id, new Date(), true));
export async function lookForFaresAction(f: FormData) {
  await guarded(backTo(f), () => lookNow({ id: str(f, "id") }));
}
const notThere = authedAction(z.object({ find: id }), ({ find }) => hideFare(find));
export async function hideFareAction(f: FormData) {
  await guarded(backTo(f), () => notThere({ find: str(f, "find") }));
}
// The fare decides the place, so ideas kept for elsewhere stay out of these routes.
const planAround = authedAction(z.object({ find: id }), async ({ find }) => {
  const fare = await fareDials(find);
  if (!fare) throw new Error("That fare is gone");
  if (!(await askForRound(fare.requestId, { kind: "routes", ideaIds: ["none"] }))) throw new Error("Claude is still working on this. Wait for it to finish");
  await changeDials(fare.requestId, fare.dials);
  after(() => runPlan(fare.requestId));
});
export async function planAroundFareAction(f: FormData) {
  await guarded(backTo(f), () => planAround({ find: str(f, "find") }));
}
const boughtFare = authedAction(z.object({ find: id, paid: money, arriveOn: isoDate }), async ({ find, ...p }) => {
  const trip = await bookFare(find, p);
  after(() => startTripDeals(trip.id));
  return trip.slug;
});
export async function bookFareAction(f: FormData) {
  let slug = "";
  await guarded(backTo(f), async () => {
    slug = await boughtFare({ find: str(f, "find"), paid: str(f, "paid"), arriveOn: str(f, "arriveOn") });
  });
  redirect(`/trips/${slug}/prices`);
}
const autoWatch = authedAction(z.object({ tripId: id, on: z.boolean() }), async ({ tripId, on }) => {
  await setTripWatching(tripId, on);
  if (on) after(() => startTripDeals(tripId));
});
export async function setTripWatchingAction(f: FormData) {
  await guarded(backTo(f), () => autoWatch({ tripId: str(f, "tripId"), on: str(f, "on") === "yes" }));
}

// ---------- tastes ----------

const opinion = z.string().max(1500).nullable();
const taste = authedAction(z.object({ who: z.union([z.literal("family"), id]), likes: opinion, dislikes: opinion }), ({ who, ...p }) => saveTastes(who, p));
export async function saveTastesAction(f: FormData) {
  await guarded("/trips/tastes", () => taste({ who: str(f, "who"), likes: str(f, "likes"), dislikes: str(f, "dislikes") }));
}
const pastTrip = authedAction(z.object({ place: z.string().min(1).max(120), whenText: text(60), travelerIds: z.array(id).max(12), liked: opinion, disliked: opinion, tripId: optId }), (p) => addPastTrip(p));
export async function addPastTripAction(f: FormData) {
  await guarded("/trips/tastes", () => pastTrip({ place: str(f, "place"), whenText: str(f, "whenText"), travelerIds: f.getAll("travelerIds"), liked: str(f, "liked"), disliked: str(f, "disliked"), tripId: str(f, "tripId") }));
}
const forgetTrip = authedAction(z.object({ id }), ({ id }) => deletePastTrip(id));
export async function deletePastTripAction(f: FormData) {
  await guarded("/trips/tastes", () => forgetTrip({ id: str(f, "id") }));
}

// ---------- feedback on a form that isn't sent yet ----------

const Said = z.array(z.object({ from: z.enum(["family", "planner"]), text: z.string().max(3000) })).max(10);
const tripDraft = authedAction(
  Dials.extend({ travelerIds: z.array(id).max(12), adults: count(0, 8), childAges: z.array(count(0, 17)).max(8), planId: optId, said: Said }),
  async ({ travelerIds, adults, childAges, planId, said, ...d }): Promise<Feedback> => {
    const today = zonedParts(new Date(), householdTimeZone()).date;
    const plan = planId ? await getPlanRequest(planId) : null;
    const going = plan ? (plan.brief.travelerIds ?? []) : travelerIds;
    const party = plan ? plan.brief.party : going.length ? await partyOf(going, today) : { travelers: [...Array<string>(adults).fill("adult"), ...childAges.map((a) => `child, age ${a}`)], glutenFree: true };
    const [mask, tastes] = await Promise.all([nameMask(), tasteNotes(going.length ? going : null)]);
    const safe = (s: string | null) => (s == null ? null : mask(s));
    const brief = { ...d, idea: mask(d.idea), stays: safe(d.stays), mustDos: safe(d.mustDos), avoid: safe(d.avoid), when: { ...d.when, note: safe(d.when.note) }, party };
    return readDraft("trip", { draft: draftForAi(brief), tastes, said: said.map((s) => ({ ...s, text: mask(s.text) })), today });
  },
);
const tasteDraft = authedAction(z.object({ who: z.union([z.literal("family"), id]), likes: opinion, dislikes: opinion, said: Said }), async ({ who, said, ...d }): Promise<Feedback> => {
  const [mask, tastes, party] = await Promise.all([nameMask(), tasteNotes(null), who === "family" ? null : partyOf([who], zonedParts(new Date(), householdTimeZone()).date)]);
  return readDraft("tastes", { draft: { likes: mask(d.likes ?? ""), dislikes: mask(d.dislikes ?? "") }, who: party?.travelers[0] ?? "family", tastes, said: said.map((s) => ({ ...s, text: mask(s.text) })), today: zonedParts(new Date(), householdTimeZone()).date });
});
/** Answers instead of redirecting, so nothing typed is lost. Saves nothing. */
export async function feedbackAction(f: FormData): Promise<Feedback | { error: string }> {
  // Outside the try, so a stranger gets a refusal and not a polite error.
  await requireUser();
  try {
    const said: unknown = JSON.parse(str(f, "said") ?? "[]");
    if (str(f, "feedbackAbout") === "tastes") return await tasteDraft({ who: str(f, "who"), likes: str(f, "likes"), dislikes: str(f, "dislikes"), said });
    return await tripDraft({ ...readDials(f), idea: str(f, "idea") ?? "", travelerIds: f.getAll("travelerIds"), adults: str(f, "adults") ?? 0, childAges: lines(str(f, "childAges")), planId: str(f, "id"), said });
  } catch (err) {
    console.error(`[trips] feedback failed: ${err instanceof Error ? err.message : err}`);
    return { error: err instanceof z.ZodError ? "One of the boxes has something in it that doesn't fit. Check the numbers and dates." : "No answer came back. Try again, or check the AI connection in Settings." };
  }
}

const lookForStays = authedAction(z.object({ id }), ({ id }) => findStays(id));
export async function findStaysAction(f: FormData) {
  await guarded(backTo(f), () => lookForStays({ id: str(f, "id") }));
}
const settleStay = authedAction(z.object({ id, name: z.string().min(1).max(120) }), (p) => pickStay(p.id, p.name));
export async function pickStayAction(f: FormData) {
  await guarded(backTo(f), () => settleStay({ id: str(f, "id"), name: str(f, "name") }));
}

const ideas = authedAction(z.object({ tripId: id, slotId: optId }), async ({ tripId, slotId }) => {
  const slots = await claimIdeas(tripId, slotId);
  after(() => fillIdeas(tripId, slots));
});
export async function suggestIdeasAction(f: FormData) {
  await guarded(backTo(f), () => ideas({ tripId: str(f, "tripId"), slotId: str(f, "slotId") }));
}

const newOpenTime = authedAction(z.object({ tripId: id, onDate: isoDate, part: z.enum(DAY_PARTS) }), ({ tripId, ...p }) => addOpenTime(tripId, p));
export async function addOpenTimeAction(f: FormData) {
  await guarded(backTo(f), () => newOpenTime({ tripId: str(f, "tripId"), onDate: str(f, "onDate"), part: str(f, "part") }));
}

const delOpenTime = authedAction(z.object({ id }), ({ id }) => deleteOpenTime(id));
export async function deleteOpenTimeAction(f: FormData) {
  await guarded(backTo(f), () => delOpenTime({ id: str(f, "id") }));
}

const newOption = authedAction(z.object({ slotId: id, title: z.string().min(1).max(200), description: text(1000), cost: money }), ({ slotId, ...p }) => addOption(slotId, p));
export async function addOptionAction(f: FormData) {
  await guarded(backTo(f), () => newOption({ slotId: str(f, "slotId"), title: str(f, "title"), description: str(f, "description"), cost: str(f, "cost") }));
}

const delOption = authedAction(z.object({ id }), ({ id }) => deleteOption(id));
export async function deleteOptionAction(f: FormData) {
  await guarded(backTo(f), () => delOption({ id: str(f, "id") }));
}

const pick = authedAction(z.object({ id, pickedFor: z.enum(["all", "one", "two"]).nullable() }), (p) => pickOption(p.id, p.pickedFor));
export async function pickOptionAction(f: FormData) {
  await guarded(backTo(f), () => pick({ id: str(f, "id"), pickedFor: str(f, "pickedFor") }));
}

const groups = authedAction(z.object({ slotId: id, groupOne: z.array(id).max(12), meetUp: text(200) }), ({ slotId, ...p }) => setGroups(slotId, p));
export async function setGroupsAction(f: FormData) {
  await guarded(backTo(f), () => groups({ slotId: str(f, "slotId"), groupOne: f.getAll("groupOne"), meetUp: str(f, "meetUp") }));
}

const keyPoint = authedAction(
  z.object({ id, firmness: z.enum(FIRMNESS), freeCancelUntil: optDate, moveDays: z.coerce.number().int().min(-60).max(60) }),
  ({ id, ...p }) => updateKeyPoint(id, p),
);
export async function updateKeyPointAction(f: FormData) {
  await guarded(backTo(f), () =>
    keyPoint({ id: str(f, "id"), firmness: str(f, "firmness"), freeCancelUntil: str(f, "freeCancelUntil"), moveDays: str(f, "moveDays") ?? 0 }),
  );
}

// ---------- points ----------

const program = z.enum(PROGRAM_IDS);
const pointsNumber = z.coerce.number().int().min(0).max(100_000_000);
/** "120,000" as people type it. */
const points = (f: FormData, k: string) => str(f, k)?.replace(/[,\s]/g, "") ?? null;
const todayHere = () => zonedParts(new Date(), householdTimeZone()).date;

const balance = authedAction(z.object({ program, holder: z.enum(["user1", "user2"]), balance: pointsNumber.nullable() }), (p) => savePointsBalance(p, todayHere()));
export async function savePointsBalanceAction(f: FormData) {
  await guarded("/trips/points", () => balance({ program: str(f, "program"), holder: str(f, "holder"), balance: points(f, "balance") }));
}

const goal = authedAction(z.object({ tripId: id, program, needed: pointsNumber.min(1), label: text(120), bookBy: isoDate }), ({ tripId, ...p }) => addPointsGoal(tripId, p));
export async function addPointsGoalAction(f: FormData) {
  await guarded(backTo(f), () => goal({ tripId: str(f, "tripId"), program: str(f, "program"), needed: points(f, "needed"), label: str(f, "label"), bookBy: str(f, "bookBy") }));
}

const delGoal = authedAction(z.object({ id }), ({ id }) => deletePointsGoal(id));
export async function deletePointsGoalAction(f: FormData) {
  await guarded(backTo(f), () => delGoal({ id: str(f, "id") }));
}

// ---------- booking ----------

const details = { provider: text(120), confirmation: text(100), cost: money };
const booked = authedAction(z.object({ id, ...details, freeCancelUntil: optDate, paidWithAccountId: optId }), async ({ id, ...p }) => {
  await markBooked(id, p);
  after(() => followStep(id));
});
const readDetails = (f: FormData) => ({ id: str(f, "id"), provider: str(f, "provider"), confirmation: str(f, "confirmation"), cost: wholeDollars(f, "cost"), freeCancelUntil: str(f, "freeCancelUntil") });
export async function markBookedAction(f: FormData) {
  await guarded(backTo(f), () => booked({ ...readDetails(f), paidWithAccountId: str(f, "paidWithAccountId") }));
}

const backup = authedAction(z.object({ id, title: z.string().min(1).max(200), ...details, freeCancelUntil: isoDate }), ({ id, ...p }) => addBackup(id, p));
export async function addBackupAction(f: FormData) {
  await guarded(backTo(f), () => backup({ ...readDetails(f), title: str(f, "title") }));
}

const swapIn = authedAction(z.object({ id }), ({ id }) => putBackupInPlace(id));
export async function useBackupAction(f: FormData) {
  await guarded(backTo(f), () => swapIn({ id: str(f, "id") }));
}

const cancelled = authedAction(z.object({ id }), ({ id }) => markCancelled(id));
export async function markCancelledAction(f: FormData) {
  await guarded(backTo(f), () => cancelled({ id: str(f, "id") }));
}

// ---------- prices ----------

const target = z.coerce.number().int().min(1).max(1_000_000).nullable();
const wholeDollars = (f: FormData, k: string) => str(f, k)?.replace(/[$,\s]/g, "") ?? null;
/** The form's words for what is wrong, not Zod's JSON. */
function plain<T>(schema: z.ZodType<T>, input: unknown): T {
  const r = schema.safeParse(input);
  if (!r.success) throw new Error(r.error.issues[0].message);
  return r.data;
}

const watch = authedAction(z.object({ tripId: id, form: z.record(z.string(), z.string().max(300).nullable()) }), async ({ tripId, form }) => {
  const party = { adults: Number(form.adults ?? 2), childAges: (form.childAges ?? "").split(/[\s,]+/).filter(Boolean).map(Number) };
  const query =
    form.kind === "hotel"
      ? plain(HotelQuerySchema, { kind: "hotel", hotel: form.hotel ?? "", checkIn: form.checkIn, checkOut: form.checkOut, freeCancellation: form.freeCancellation === "on", ...party })
      : plain(FlightQuerySchema, { kind: "flight", from: form.from ?? "", to: form.to ?? "", depart: form.depart, return: form.return, maxStops: form.maxStops ? Number(form.maxStops) : null, ...party });
  const watchId = await addPriceWatch(tripId, { query, target: plain(target, form.target) });
  await checkPrice(watchId);
});
export async function addPriceWatchAction(f: FormData) {
  const keys = ["kind", "from", "to", "depart", "return", "maxStops", "hotel", "checkIn", "checkOut", "freeCancellation", "adults", "childAges"];
  await guarded(backTo(f), () => watch({ tripId: str(f, "tripId"), form: { ...Object.fromEntries(keys.map((k) => [k, str(f, k)])), target: wholeDollars(f, "target") } }));
}

const recheck = authedAction(z.object({ id }), async ({ id }) => {
  await checkPrice(id, new Date(), true);
});
export async function checkPriceAction(f: FormData) {
  await guarded(backTo(f), () => recheck({ id: str(f, "id") }));
}

const setTarget = authedAction(z.object({ id, target }), (p) => setPriceTarget(p.id, p.target));
export async function setPriceTargetAction(f: FormData) {
  await guarded(backTo(f), () => setTarget({ id: str(f, "id"), target: wholeDollars(f, "target") }));
}

const delWatch = authedAction(z.object({ id }), ({ id }) => deletePriceWatch(id));
export async function deletePriceWatchAction(f: FormData) {
  await guarded(backTo(f), () => delWatch({ id: str(f, "id") }));
}

// ---------- destinations ----------

const addDest = authedAction(
  z.object({ tripId: id, name: z.string().min(1).max(120), arriveOn: optDate, departOn: optDate }),
  ({ tripId, ...p }) => addDestination(tripId, p),
);
export async function addDestinationAction(f: FormData) {
  await guarded(backTo(f), () => addDest({ tripId: str(f, "tripId"), name: str(f, "name"), arriveOn: str(f, "arriveOn"), departOn: str(f, "departOn") }));
}

const editDest = authedAction(
  z.object({ id, arriveOn: optDate, departOn: optDate, languages: z.array(z.string().regex(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/)).max(6) }),
  ({ id, ...p }) => updateDestination(id, p),
);
export async function updateDestinationAction(f: FormData) {
  await guarded(backTo(f), () =>
    editDest({ id: str(f, "id"), arriveOn: str(f, "arriveOn"), departOn: str(f, "departOn"), languages: lines(str(f, "languages")).map((l) => l.toLowerCase()) }),
  );
}

const delDest = authedAction(z.object({ id }), ({ id }) => deleteDestination(id));
export async function deleteDestinationAction(f: FormData) {
  await guarded(backTo(f), () => delDest({ id: str(f, "id") }));
}

// ---------- itinerary ----------

const tz = z.string().max(64).nullable();
const NewStep = z.object({
  tripId: id,
  destinationId: optId,
  kind: z.enum(ITINERARY_KINDS),
  title: z.string().min(1).max(200),
  startsAt: z.date(),
  endsAt: z.date().nullable(),
  timezone: tz,
  endTimezone: tz,
  location: text(300),
  confirmation: text(100),
  notes: text(4000),
  provider: text(120),
  bookingUrl: z.url({ protocol: /^https?$/ }).max(2000).nullable(),
  bookingOpensOn: optDate,
  cost: money,
  gfVetted: z.boolean(),
});
const addStep = authedAction(NewStep, ({ tripId, ...p }) => addItineraryItem(tripId, p));

export async function addItineraryItemAction(f: FormData) {
  const timezone = str(f, "timezone");
  const endTimezone = str(f, "endTimezone") ?? timezone;
  const starts = str(f, "startsAt");
  const ends = str(f, "endsAt");
  await guarded(backTo(f), () =>
    addStep({
      tripId: str(f, "tripId"),
      destinationId: str(f, "destinationId"),
      kind: str(f, "kind"),
      title: str(f, "title"),
      startsAt: starts ? zonedToUtc(starts, timezone) : null,
      endsAt: ends ? zonedToUtc(ends, endTimezone) : null,
      timezone,
      endTimezone,
      location: str(f, "location"),
      confirmation: str(f, "confirmation"),
      notes: str(f, "notes"),
      provider: str(f, "provider"),
      bookingUrl: str(f, "bookingUrl"),
      bookingOpensOn: str(f, "bookingOpensOn"),
      cost: str(f, "cost"),
      gfVetted: f.get("gfVetted") === "on",
    }),
  );
}

const booking = authedAction(
  z.object({
    id,
    bookingStatus: z.enum(BOOKING_STATUSES),
    confirmation: text(100),
    provider: text(120),
    bookingUrl: z.url({ protocol: /^https?$/ }).max(2000).nullable(),
    seatNote: text(300),
    verifyBy: optDate,
    cost: money,
    paidWithAccountId: optId,
    chargeDate: optDate,
  }),
  async ({ id, ...p }, user) => {
    await updateBooking(id, p, user.owner);
    after(() => followStep(id));
  },
);
export async function updateBookingAction(f: FormData) {
  await guarded(backTo(f), () =>
    booking({
      id: str(f, "id"),
      bookingStatus: str(f, "bookingStatus"),
      confirmation: str(f, "confirmation"),
      provider: str(f, "provider"),
      bookingUrl: str(f, "bookingUrl"),
      seatNote: str(f, "seatNote"),
      verifyBy: str(f, "verifyBy"),
      cost: str(f, "cost"),
      paidWithAccountId: str(f, "paidWithAccountId"),
      chargeDate: str(f, "chargeDate"),
    }),
  );
}

const delStep = authedAction(z.object({ id }), ({ id }) => deleteItineraryItem(id));
export async function deleteItineraryItemAction(f: FormData) {
  await guarded(backTo(f), () => delStep({ id: str(f, "id") }));
}

// ---------- travellers ----------

const newTraveler = authedAction(
  z.object({ name: z.string().min(1).max(80), kind: z.enum(["adult", "child"]), birthdate: optDate, owner: z.enum(["user1", "user2"]).nullable() }),
  (t) => addTraveler(t),
);
export async function addTravelerAction(f: FormData) {
  await guarded("/trips/travelers", () => newTraveler({ name: str(f, "name"), kind: str(f, "kind") ?? "adult", birthdate: str(f, "birthdate"), owner: str(f, "owner") }));
}

const delTraveler = authedAction(z.object({ id }), ({ id }) => deleteTraveler(id));
export async function deleteTravelerAction(f: FormData) {
  await guarded("/trips/travelers", () => delTraveler({ id: str(f, "id") }));
}

const diet = authedAction(
  z.object({ id, celiac: z.boolean(), glutenFree: z.boolean(), crossContactStrict: z.boolean(), otherAllergens: z.array(z.string().max(60)).max(20), dietNotes: text(2000) }),
  ({ id, ...p }) => saveDietProfile(id, p),
);
export async function saveDietProfileAction(f: FormData) {
  await guarded("/trips/travelers", () =>
    diet({
      id: str(f, "id"),
      celiac: f.get("celiac") === "on",
      glutenFree: f.get("glutenFree") === "on" || f.get("celiac") === "on",
      crossContactStrict: f.get("crossContactStrict") === "on",
      otherAllergens: lines(str(f, "otherAllergens")),
      dietNotes: str(f, "dietNotes"),
    }),
  );
}

// ---------- packing ----------

const category = z.enum(PACKING_CATEGORIES);
const qty = z.coerce.number().int().min(1).max(99);

const newTemplate = authedAction(z.object({ name: z.string().min(1).max(120), description: text(500), tags: z.array(z.string().max(40)).max(20) }), (t) => createTemplate(t));
export async function createTemplateAction(f: FormData) {
  await guarded("/trips/packing", () => newTemplate({ name: str(f, "name"), description: str(f, "description"), tags: lines(str(f, "tags")) }));
}

const delTemplate = authedAction(z.object({ id }), ({ id }) => deleteTemplate(id));
export async function deleteTemplateAction(f: FormData) {
  await guarded("/trips/packing", () => delTemplate({ id: str(f, "id") }));
}

const newTemplateItem = authedAction(
  z.object({ templateId: id, name: z.string().min(1).max(120), category, quantity: qty, perPerson: z.boolean() }),
  ({ templateId, ...p }) => addTemplateItem(templateId, p),
);
export async function addTemplateItemAction(f: FormData) {
  await guarded("/trips/packing", () =>
    newTemplateItem({ templateId: str(f, "templateId"), name: str(f, "name"), category: str(f, "category") ?? "other", quantity: str(f, "quantity") ?? 1, perPerson: f.get("perPerson") === "on" }),
  );
}

const delTemplateItem = authedAction(z.object({ id }), ({ id }) => deleteTemplateItem(id));
export async function deleteTemplateItemAction(f: FormData) {
  await guarded("/trips/packing", () => delTemplateItem({ id: str(f, "id") }));
}

const applyTemplate = authedAction(z.object({ tripId: id, templateId: id, travelerIds: z.array(id).max(20) }), (p) =>
  applyTemplateToTrip(p.tripId, p.templateId, p.travelerIds),
);
export async function applyTemplateAction(f: FormData) {
  await guarded(backTo(f), () =>
    applyTemplate({ tripId: str(f, "tripId"), templateId: str(f, "templateId"), travelerIds: f.getAll("travelerIds").map(String).filter(Boolean) }),
  );
}

const emptyList = authedAction(z.object({ tripId: id, name: z.string().min(1).max(120) }), (p) => createEmptyList(p.tripId, p.name));
export async function createEmptyListAction(f: FormData) {
  await guarded(backTo(f), () => emptyList({ tripId: str(f, "tripId"), name: str(f, "name") }));
}

const newItem = authedAction(
  z.object({ listId: id, name: z.string().min(1).max(120), category, quantity: qty, travelerId: optId }),
  ({ listId, ...p }) => addPackingItem(listId, p),
);
export async function addPackingItemAction(f: FormData) {
  await guarded(backTo(f), () =>
    newItem({ listId: str(f, "listId"), name: str(f, "name"), category: str(f, "category") ?? "other", quantity: str(f, "quantity") ?? 1, travelerId: str(f, "travelerId") }),
  );
}

const toggleItem = authedAction(z.object({ id }), ({ id }) => togglePackingItem(id));
export async function togglePackingItemAction(f: FormData) {
  await guarded(backTo(f), () => toggleItem({ id: str(f, "id") }));
}

const delItem = authedAction(z.object({ id }), ({ id }) => deletePackingItem(id));
export async function deletePackingItemAction(f: FormData) {
  await guarded(backTo(f), () => delItem({ id: str(f, "id") }));
}

const saveTemplate = authedAction(z.object({ listId: id, name: z.string().min(1).max(120) }), (p) => saveListAsTemplate(p.listId, p.name));
export async function saveListAsTemplateAction(f: FormData) {
  await guarded(backTo(f), () => saveTemplate({ listId: str(f, "listId"), name: str(f, "name") }));
}

const suggest = authedAction(z.object({ listId: id }), ({ listId }) => suggestForList(listId));
export async function suggestForListAction(f: FormData) {
  await guarded(backTo(f), () => suggest({ listId: str(f, "listId") }));
}

// ---------- dining ----------

const gfStatus = z.enum(GF_STATUSES);

const newPlace = authedAction(
  z.object({
    destinationId: optId,
    name: z.string().min(1).max(200),
    cuisine: text(120),
    address: text(300),
    website: z.url({ protocol: /^https?$/ }).max(2000).nullable(),
    fmgfUrl: z.url({ protocol: /^https$/ }).max(2000).nullable(),
    gfStatus,
    dedicatedFryer: z.boolean().nullable(),
    notes: text(2000),
  }),
  (p) => addDiningPlace(p),
);
export async function addDiningPlaceAction(f: FormData) {
  await guarded(backTo(f), () =>
    newPlace({
      destinationId: str(f, "destinationId"),
      name: str(f, "name"),
      cuisine: str(f, "cuisine"),
      address: str(f, "address"),
      website: str(f, "website"),
      fmgfUrl: str(f, "fmgfUrl"),
      gfStatus: str(f, "gfStatus") ?? "unknown",
      dedicatedFryer: f.get("dedicatedFryer") === "on" ? true : null,
      notes: str(f, "notes"),
    }),
  );
}

const editPlace = authedAction(
  z.object({ id, visited: z.boolean(), favorite: z.boolean(), ourRating: z.coerce.number().int().min(1).max(5).nullable(), gfStatus, notes: text(2000) }),
  ({ id, ...p }) => updateDiningPlace(id, p),
);
export async function updateDiningPlaceAction(f: FormData) {
  await guarded(backTo(f), () =>
    editPlace({ id: str(f, "id"), visited: f.get("visited") === "on", favorite: f.get("favorite") === "on", ourRating: str(f, "ourRating"), gfStatus: str(f, "gfStatus") ?? "unknown", notes: str(f, "notes") }),
  );
}

const delPlace = authedAction(z.object({ id }), ({ id }) => deleteDiningPlace(id));
export async function deleteDiningPlaceAction(f: FormData) {
  await guarded(backTo(f), () => delPlace({ id: str(f, "id") }));
}

const discover = authedAction(z.object({ destinationId: id, radius: z.coerce.number().int().min(500).max(20_000) }), (p) => discoverNearby(p.destinationId, p.radius));
export async function discoverNearbyAction(f: FormData) {
  await guarded(backTo(f), () => discover({ destinationId: str(f, "destinationId"), radius: str(f, "radius") ?? 5000 }));
}

const paste = authedAction(z.object({ destinationId: optId, text: z.string().max(100_000) }), (p) => importPastedPlaces(p.destinationId, p.text));
export async function importPastedPlacesAction(f: FormData) {
  await guarded(backTo(f), () => paste({ destinationId: str(f, "destinationId"), text: (f.get("pasted") as string | null) ?? "" }));
}

const cards = authedAction(z.object({ destinationId: id }), ({ destinationId }) => generateCardsForDestination(destinationId));
export async function generateCardsAction(f: FormData) {
  await guarded(backTo(f), () => cards({ destinationId: str(f, "destinationId") }));
}

const verifyCard = authedAction(z.object({ id }), ({ id }) => toggleCardVerified(id));
export async function toggleCardVerifiedAction(f: FormData) {
  await guarded(backTo(f), () => verifyCard({ id: str(f, "id") }));
}

// ---------- trivia & kids ----------

const age = z.coerce.number().int().min(4).max(16);

const trivia = authedAction(z.object({ destinationId: id }), ({ destinationId }) => generateTriviaFor(destinationId));
export async function generateTriviaAction(f: FormData) {
  await guarded(backTo(f), () => trivia({ destinationId: str(f, "destinationId") }));
}

const delFact = authedAction(z.object({ id }), ({ id }) => deleteTriviaFact(id));
export async function deleteTriviaFactAction(f: FormData) {
  await guarded(backTo(f), () => delFact({ id: str(f, "id") }));
}

const quiz = authedAction(z.object({ destinationId: id, minAge: age }), (p) => generateQuizFor(p.destinationId, p.minAge));
export async function generateQuizAction(f: FormData) {
  await guarded(backTo(f), () => quiz({ destinationId: str(f, "destinationId"), minAge: str(f, "minAge") ?? 8 }));
}

const hunt = authedAction(z.object({ destinationId: id, minAge: age }), (p) => generateHuntFor(p.destinationId, p.minAge));
export async function generateHuntAction(f: FormData) {
  await guarded(backTo(f), () => hunt({ destinationId: str(f, "destinationId"), minAge: str(f, "minAge") ?? 8 }));
}

const attempt = authedAction(z.object({ quizId: id, travelerId: id, answers: z.record(z.string(), z.number().int().min(0).max(10)) }), (p) =>
  recordQuizAttempt(p.quizId, p.travelerId, p.answers),
);
export async function recordQuizAttemptAction(f: FormData) {
  const answers: Record<string, number> = {};
  for (const [k, v] of f.entries()) if (k.startsWith("q_") && typeof v === "string") answers[k.slice(2)] = Number(v);
  const back = backTo(f);
  let result: Awaited<ReturnType<typeof recordQuizAttempt>> | null = null;
  await guarded(back, async () => {
    result = await attempt({ quizId: str(f, "quizId"), travelerId: str(f, "travelerId"), answers });
  });
  const r = result as Awaited<ReturnType<typeof recordQuizAttempt>> | null;
  if (r) redirect(`${back}?scored=${str(f, "quizId")}&score=${r.score}&total=${r.total}`);
}

const huntTask = authedAction(z.object({ taskId: id, travelerId: id }), (p) => toggleHuntTask(p.taskId, p.travelerId));
export async function toggleHuntTaskAction(f: FormData) {
  await guarded(backTo(f), () => huntTask({ taskId: str(f, "taskId"), travelerId: str(f, "travelerId") }));
}

// ---------- emergency ----------

/** "Name | detail" per line. */
const parseEntries = (s: string | null) =>
  (s ?? "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 30)
    .map((l) => {
      const [name, ...rest] = l.split("|").map((p) => p.trim());
      return { name: name.slice(0, 200), detail: rest.join(" | ").slice(0, 500) || null };
    });

const Entry = z.object({ name: z.string(), detail: z.string().nullable() });
const emergency = authedAction(
  z.object({
    destinationId: id,
    emergencyNumber: text(40),
    hospitals: z.array(Entry),
    pharmacies: z.array(Entry),
    embassies: z.array(Entry),
    gfGroceries: z.array(Entry),
    notes: text(4000),
  }),
  ({ destinationId, ...p }) => saveEmergencyInfo(destinationId, p),
);
export async function saveEmergencyInfoAction(f: FormData) {
  await guarded(backTo(f), () =>
    emergency({
      destinationId: str(f, "destinationId"),
      emergencyNumber: str(f, "emergencyNumber"),
      hospitals: parseEntries(str(f, "hospitals")),
      pharmacies: parseEntries(str(f, "pharmacies")),
      embassies: parseEntries(str(f, "embassies")),
      gfGroceries: parseEntries(str(f, "gfGroceries")),
      notes: str(f, "notes"),
    }),
  );
}

// ---------- documents ----------

const FileInput = z.object({ name: z.string().max(200), type: z.string().max(120), bytes: z.instanceof(Buffer) });
const newDoc = authedAction(
  z.object({
    title: z.string().min(1).max(200),
    kind: z.enum(DOCUMENT_KINDS),
    tripId: optId,
    travelerId: optId,
    itineraryItemId: optId,
    documentNumber: text(60),
    expiresOn: optDate,
    issuingCountry: text(60),
    notes: text(2000),
    file: FileInput.nullable(),
  }),
  (p, user) => addDocument(p, user.owner),
);
export async function addDocumentAction(f: FormData) {
  const file = f.get("file");
  const hasFile = file instanceof File && file.size > 0;
  await guarded("/trips/documents", async () => {
    if (hasFile && file.size > MAX_DOCUMENT_BYTES) throw new Error("That file is larger than 8 MB. Store a compressed scan instead.");
    await newDoc({
      title: str(f, "title"),
      kind: str(f, "kind") ?? "other",
      tripId: str(f, "tripId"),
      travelerId: str(f, "travelerId"),
      itineraryItemId: str(f, "itineraryItemId"),
      documentNumber: str(f, "documentNumber"),
      expiresOn: str(f, "expiresOn"),
      issuingCountry: str(f, "issuingCountry"),
      notes: str(f, "notes"),
      file: hasFile ? { name: file.name, type: file.type, bytes: Buffer.from(await file.arrayBuffer()) } : null,
    });
  });
}

const delDoc = authedAction(z.object({ id }), ({ id }) => deleteDocument(id));
export async function deleteDocumentAction(f: FormData) {
  await guarded("/trips/documents", () => delDoc({ id: str(f, "id") }));
}

/** Decrypted bytes go back only to the signed-in member who asked, as a server action result. */
export const openDocumentAction = authedAction(z.object({ id }), ({ id }) => openDocument(id));

// ---------- spend: bank charges on a trip ----------

/** Checkbox values are "<transactionId>" or "<transactionId>:<stepId>". */
const picks = (f: FormData) => f.getAll("pick").filter((v): v is string => typeof v === "string" && v.length > 0);
const Pick = z.string().regex(/^[0-9a-f-]{36}(:[0-9a-f-]{36})?$/i);

const tripCharges = authedAction(
  z.object({
    tripId: id,
    action: z.enum(["link", "dismiss", "unlink"]),
    picks: z.array(Pick).min(1, "Tick at least one charge").max(500),
    stepId: optId,
  }),
  async ({ tripId, action, picks, stepId }, user) => {
    const viewer = viewerFromLabel(user.owner);
    const txIds = picks.map((p) => p.split(":")[0]);
    if (action === "dismiss") return dismissTripCharges(viewer, tripId, txIds);
    if (action === "unlink") return unlinkTripCharges(viewer, txIds);
    // Link: each charge to its suggested step, unless one step was chosen for all.
    const byStep = new Map<string | null, string[]>();
    for (const p of picks) {
      const [tx, suggested] = p.split(":");
      const step = stepId ?? suggested ?? null;
      byStep.set(step, [...(byStep.get(step) ?? []), tx]);
    }
    for (const [step, txs] of byStep) await linkTripCharges(viewer, tripId, txs, { stepId: step });
  },
);
export async function tripChargesAction(f: FormData) {
  await guarded(backTo(f), () => tripCharges({ tripId: str(f, "tripId"), action: str(f, "action"), picks: picks(f), stepId: str(f, "stepId") }));
}
