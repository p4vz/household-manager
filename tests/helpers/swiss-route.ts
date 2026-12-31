import type { PlanRoute } from "@/modules/trips/planning";

/** One night in the air, two in Lucerne, four in Wengen: seven nights away. */
export function swissRoute(): PlanRoute {
  return {
    title: "Lake and mountains",
    summary: "Two bases by train.",
    tradeOff: "Only one city.",
    airport: "ZRH",
    airportHome: "ZRH",
    gettingThere: "Nonstop from Newark.",
    points: [{ on: "stay", what: "Hyatt in Zurich", program: "World of Hyatt", how: "Transfer Chase points." }],
    suggestedLeave: "2027-07-10",
    whyThen: "Before the crowds.",
    arrivalDay: 1,
    costLow: 7000,
    costHigh: 9000,
    stops: [
      { place: "Lucerne", country: "Switzerland", nights: 2, why: "Easy first stop.", vibe: "calm lake town", fit: { level: "good", why: "Boats and a playground." }, walking: "some", sights: [{ name: "Chapel Bridge", what: "old wooden bridge" }, { name: "Dragon Palace", what: "made up" }], stayIdea: "Family room near the station", stayPerNight: 300, glutenFree: "" },
      { place: "Wengen", country: "Switzerland", nights: 4, why: "Car-free village.", vibe: "quiet mountain village", fit: { level: "good", why: "No cars." }, walking: "little", sights: [], stayIdea: "Apartment with a kitchen", stayPerNight: 400, glutenFree: "Few choices, so cook." },
    ],
    legs: [
      { mode: "flight", title: "Philadelphia to Zurich, then train to Lucerne", hours: 10, cost: 4000, note: "" },
      { mode: "train", title: "Lucerne to Wengen", hours: 2.5, cost: 100, note: "" },
      { mode: "flight", title: "Train to Zurich, then fly home", hours: 13, cost: null, note: "" },
    ],
    keyPoints: [{ title: "High mountain railway", day: 4, part: "morning", firmness: "fixed", bookAhead: true, cost: 400, note: "Seats sell out." }],
  };
}
