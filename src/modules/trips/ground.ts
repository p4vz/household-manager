import { z } from "zod";
import type { Quote } from "./prices";

/** Rental cars (Skyscanner) and trains, buses and ferries (Omio), both read through SerpApi. Pure code. */

type Party = { adults: number; childAges: number[] };
export type CarQuery = { kind: "car"; place: string; pickUp: string; dropOff: string } & Party;
export type RailQuery = { kind: "rail"; from: string; to: string; on: string } & Party;

export const carPlaceParams = (place: string) => ({ engine: "skyscanner_autocomplete", type: "car_rental", q: place, gl: "us", hl: "en-US" });
export function readCarPlace(body: unknown): string | null {
  const a = z.object({ suggestions: z.array(z.object({ id: z.union([z.string(), z.number()]) }).loose()).min(1) }).safeParse(body);
  return a.success ? String(a.data.suggestions[0].id) : null;
}

export const carParams = (q: CarQuery, placeId: string) => ({
  engine: "skyscanner_car_rental",
  pick_up_id: placeId,
  pick_up_date: q.pickUp,
  drop_off_date: q.dropOff,
  gl: "us",
  hl: "en-US",
  currency: "USD",
  sort_by: "cheapest",
  num: "50",
});

const num = z.number().positive();
const Car = z.object({
  name: z.string().catch("Car"),
  seats: z.number().catch(0),
  supplier: z.string().catch(""),
  extracted_price: num,
  deals: z.array(z.object({ link: z.string(), free_cancellation: z.boolean().optional() }).loose()).catch([]).default([]),
});

/** The cheapest car everyone fits in. A cancellable one wins unless it costs over a tenth more. */
export function readCars(body: unknown, q: CarQuery): Quote | string {
  const a = z.object({ cars: z.array(z.unknown()).catch([]).default([]) }).safeParse(body);
  if (!a.success) return "The answer could not be read.";
  const people = q.adults + q.childAges.length;
  const cars = a.data.cars
    .flatMap((c) => {
      const x = Car.safeParse(c);
      return x.success && x.data.seats >= people ? [x.data] : [];
    })
    .sort((x, y) => x.extracted_price - y.extracted_price);
  if (!cars.length) return `No rental car with ${people} seats was found there on these dates.`;
  const free = cars.find((c) => c.deals[0]?.free_cancellation);
  const best = free && free.extracted_price <= cars[0].extracted_price * 1.1 ? free : cars[0];
  const link = best.deals[0]?.link;
  return {
    price: Math.round(best.extracted_price),
    detail: [`${best.name}, ${best.seats} seats`, best.supplier, best === free ? "free cancellation" : null].filter(Boolean).join(", ").slice(0, 160),
    typicalLow: null,
    typicalHigh: null,
    url: link?.startsWith("https://www.skyscanner.") ? link : "https://www.skyscanner.com/car-rental",
  };
}

const slug = (town: string) => town.split(",")[0].normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
/** Omio's own page for the two towns. It also carries their ids. */
export const omioPage = (from: string, to: string) => `https://www.omio.com/trains/${slug(from)}/${slug(to)}`;

/** Omio puts both town ids in the page: in the search form, or in a base64 key such as "connection_page.com.train.376217.376946". */
export function readOmioIds(html: string): { from: string; to: string } | null {
  const field = (name: string) => new RegExp(`${name}["'\\s:=\\\\]+(?:value=["'])?(\\d{4,9})`).exec(html)?.[1];
  const [from, to] = [field("departure_fk"), field("arrival_fk")];
  if (from && to) return { from, to };
  const tag = /<meta[^>]*goeuro-page-semantic-key[^>]*>/i.exec(html)?.[0] ?? "";
  const key = /content=["']([A-Za-z0-9+/=]+)["']/.exec(tag)?.[1];
  const ids = key ? /\.(\d{4,9})\.(\d{4,9})$/.exec(Buffer.from(key, "base64").toString("utf8").trim()) : null;
  return ids ? { from: ids[1], to: ids[2] } : null;
}

export const railParams = (q: RailQuery, ids: { from: string; to: string }) => ({
  engine: "omio",
  departure_id: ids.from,
  arrival_id: ids.to,
  outbound_date: q.on,
  adults: String(q.adults),
  ...(q.childAges.length ? { youth_ages: q.childAges.join(",") } : {}),
  currency: "USD",
  hl: "en",
});

const Journey = z.object({ company: z.string().catch(""), total_duration: num, price: num, layovers: z.array(z.unknown()).catch([]).default([]), departure_station: z.object({ time: z.string() }).loose().optional().catch(undefined) });

/** The cheapest train or ferry of the day that isn't much slower than the fastest. Omio's price is for everyone. */
export function readRail(body: unknown, q: RailQuery): Quote | string {
  const a = z.object({ trains: z.array(z.unknown()).catch([]).default([]), ferries: z.array(z.unknown()).catch([]).default([]) }).safeParse(body);
  if (!a.success) return "The answer could not be read.";
  const all = [...a.data.trains, ...a.data.ferries].flatMap((x) => {
    const j = Journey.safeParse(x);
    return j.success ? [j.data] : [];
  });
  if (!all.length) return "No trains or ferries with a price yet. Many open for sale only two to six months ahead.";
  const fastest = Math.min(...all.map((j) => j.total_duration));
  const best = all.filter((j) => j.total_duration <= fastest * 1.5).sort((x, y) => x.price - y.price)[0];
  const changes = best.layovers.length;
  const at = best.departure_station?.time.slice(-5);
  return {
    price: Math.round(best.price),
    detail: [best.company, at ? `leaves ${at}` : null, `${Math.floor(best.total_duration / 60)} h ${best.total_duration % 60} min`, changes ? `${changes} change${changes > 1 ? "s" : ""}` : "direct"].filter(Boolean).join(", "),
    typicalLow: null,
    typicalHigh: null,
    url: omioPage(q.from, q.to),
  };
}
