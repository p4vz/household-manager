/**
 * Points and miles for trips: which programs count toward which, how far a
 * trip's target is, and what would close the gap. Pure code. The app never
 * redeems or transfers anything; the person does that on the program's site.
 */

export const PROGRAMS = {
  chase: { label: "Chase Ultimate Rewards", kind: "bank", currency: /ultimate rewards/i, url: null, how: null },
  citi: { label: "Citi ThankYou", kind: "bank", currency: /thank ?you/i, url: null, how: null },
  amex: { label: "Amex Membership Rewards", kind: "bank", currency: /membership rewards/i, url: null, how: null },
  capital_one: { label: "Capital One miles", kind: "bank", currency: /capital one/i, url: null, how: null },
  wells_fargo: { label: "Wells Fargo Rewards", kind: "bank", currency: /wells fargo/i, url: null, how: null },
  aadvantage: { label: "American AAdvantage", kind: "airline", currency: /aadvantage/i, url: "https://www.aa.com/en-us/miles-finder-map", how: "The map shows where your miles reach. For exact dates, search flights on aa.com with miles." },
  skymiles: { label: "Delta SkyMiles", kind: "airline", currency: /skymiles/i, url: "https://www.delta.com", how: "Search flights and choose to shop with miles." },
  united: { label: "United MileagePlus", kind: "airline", currency: /mileageplus/i, url: "https://www.united.com", how: "Search flights and choose to book with miles." },
  aeroplan: { label: "Air Canada Aeroplan", kind: "airline", currency: /aeroplan/i, url: "https://www.aircanada.com", how: "Search flights and choose to book with points. Partner airlines show up too." },
  flying_blue: { label: "Air France-KLM Flying Blue", kind: "airline", currency: /flying blue/i, url: "https://www.airfrance.us", how: "Search with miles and leave the date blank to see a calendar of the lowest prices." },
  hyatt: { label: "World of Hyatt", kind: "hotel", currency: /hyatt/i, url: "https://rooms.aero", how: "Free search and email alerts for hotel nights on points." },
  marriott: { label: "Marriott Bonvoy", kind: "hotel", currency: /bonvoy|marriott/i, url: "https://rooms.aero", how: "Free search and email alerts for hotel nights on points." },
  ihg: { label: "IHG One Rewards", kind: "hotel", currency: /ihg/i, url: "https://rooms.aero", how: "Free search and email alerts for hotel nights on points." },
  hilton: { label: "Hilton Honors", kind: "hotel", currency: /hilton/i, url: "https://rooms.aero", how: "Free search and email alerts for hotel nights on points." },
} as const satisfies Record<string, { label: string; kind: "bank" | "airline" | "hotel"; currency: RegExp; url: string | null; how: string | null }>;

export type ProgramId = keyof typeof PROGRAMS;
export const PROGRAM_IDS = Object.keys(PROGRAMS) as [ProgramId, ...ProgramId[]];

/**
 * Bank points that turn into a program's points one for one. Checked
 * 2026-12-31. Chase needs a Sapphire Reserve for Hyatt at this rate; Citi
 * needs a Strata Premier, Strata Elite or Prestige; Wells Fargo needs an
 * Autograph Journey. Amex to Hilton is one to two, so it counts low here.
 */
const TRANSFERS: Partial<Record<ProgramId, readonly ProgramId[]>> = {
  chase: ["united", "aeroplan", "flying_blue", "hyatt", "marriott", "ihg"],
  citi: ["aadvantage", "flying_blue"],
  amex: ["skymiles", "aeroplan", "flying_blue", "marriott", "hilton"],
  capital_one: ["aeroplan", "flying_blue"],
  wells_fargo: ["flying_blue"],
};

/** What to check before counting on bank points, per program. */
export const TRANSFER_NOTES: Partial<Record<ProgramId, string>> = {
  hyatt: "Chase points count one for one here, which needs a Sapphire Reserve.",
  aadvantage: "Citi points count one for one here, which needs a Strata Premier, Strata Elite or Prestige.",
};

/** The program itself plus the bank points that can become it. */
export function sourcesFor(program: ProgramId): ProgramId[] {
  return [program, ...PROGRAM_IDS.filter((p) => TRANSFERS[p]?.includes(program))];
}

export function programOfCurrency(currency: string | null): ProgramId | null {
  return currency ? (PROGRAM_IDS.find((p) => PROGRAMS[p].currency.test(currency)) ?? null) : null;
}

const CARD_NAMES: [RegExp, ProgramId][] = [
  [/aadvantage/i, "aadvantage"],
  [/skymiles|delta/i, "skymiles"],
  [/united|mileageplus/i, "united"],
  [/aeroplan/i, "aeroplan"],
  [/hyatt/i, "hyatt"],
  [/marriott|bonvoy/i, "marriott"],
  [/\bihg\b/i, "ihg"],
  [/hilton/i, "hilton"],
  [/sapphire|freedom|\bink\b/i, "chase"],
  [/strata|citi.*(premier|prestige)|thank ?you/i, "citi"],
  [/amex.*(gold|platinum|green|everyday)|membership rewards/i, "amex"],
  [/venture|capital one.*spark miles/i, "capital_one"],
  [/autograph/i, "wells_fargo"],
];

/** The points a card earns: from its catalog entry, else from its name. Null for cash back. */
export function programOfCard(card: { name: string; currency: string | null }): ProgramId | null {
  return programOfCurrency(card.currency) ?? (card.currency ? null : (CARD_NAMES.find(([p]) => p.test(card.name))?.[1] ?? null));
}

export type HeldProgram = { program: ProgramId; cards: string[] };

/** Which points the household's cards earn, with the cards behind each. */
export function programsHeld(cards: { name: string; currency: string | null }[], balances: { program: ProgramId; balance: number }[] = []): HeldProgram[] {
  return PROGRAM_IDS.flatMap((program) => {
    const mine = [...new Set(cards.filter((c) => programOfCard(c) === program).map((c) => c.name))];
    return mine.length || balances.some((b) => b.program === program && b.balance > 0) ? [{ program, cards: mine }] : [];
  });
}

export type PointsBalance = { program: ProgramId; holder: "user1" | "user2"; balance: number; asOf: string };
/** Points a card has been earning a month, from its real charges. */
export type EarningPace = { card: string; program: ProgramId; perMonth: number };
export type OpenBonus = { card: string; program: ProgramId; points: number; remaining: number; deadline: string };
/** A card nobody holds, with a welcome offer. */
export type CardOffer = { card: string; program: ProgramId; points: number; minSpend: number; windowMonths: number; annualFee: number; verifiedAt: string | null };

export type GoalProgress = {
  have: number;
  /** How `have` splits, own program first. */
  parts: { program: ProgramId; holder: "user1" | "user2"; balance: number; asOf: string }[];
  /** Expected by the booking date at the usual pace, rounded to hundreds. */
  earning: number;
  earners: EarningPace[];
  bonuses: OpenBonus[];
  /** Still missing after the usual pace and the open bonuses. */
  short: number;
  /** Offers that normal spending would meet in time, biggest bonus first. */
  offers: CardOffer[];
};

const monthsBetween = (from: string, to: string) => Math.max(0, (Date.parse(to) - Date.parse(from)) / (30.44 * 86_400_000));

export function goalProgress(input: {
  program: ProgramId;
  needed: number;
  bookBy: string;
  today: string;
  balances: PointsBalance[];
  pace: EarningPace[];
  bonuses: OpenBonus[];
  offers: CardOffer[];
  /** Usual monthly spending on all cards, USD. */
  monthlySpend: number;
}): GoalProgress {
  const sources = sourcesFor(input.program);
  const counts = <T extends { program: ProgramId }>(x: T) => sources.includes(x.program);
  const months = monthsBetween(input.today, input.bookBy);

  const parts = input.balances.filter((b) => counts(b) && b.balance > 0).sort((a, b) => sources.indexOf(a.program) - sources.indexOf(b.program) || b.balance - a.balance);
  const have = parts.reduce((s, b) => s + b.balance, 0);
  const earners = input.pace.filter((p) => counts(p) && p.perMonth > 0).sort((a, b) => b.perMonth - a.perMonth);
  const earning = Math.round((earners.reduce((s, p) => s + p.perMonth, 0) * months) / 100) * 100;
  const bonuses = input.bonuses.filter((b) => counts(b) && b.deadline <= input.bookBy);
  const short = Math.max(0, input.needed - have - earning - bonuses.reduce((s, b) => s + b.points, 0));

  // Only spending the family does anyway counts, and the bonus has to land before booking.
  const offers =
    short === 0
      ? []
      : input.offers
          .filter((o) => counts(o) && o.points > 0 && o.windowMonths + 1 <= months && o.minSpend <= input.monthlySpend * o.windowMonths)
          .sort((a, b) => b.points - a.points)
          .slice(0, 3);
  return { have, parts, earning, earners, bonuses, short, offers };
}

/** Balances older than this are worth looking up again. */
export function isOldBalance(asOf: string, today: string): boolean {
  return monthsBetween(asOf, today) > 2;
}

/** Two months before leaving, or today if that has passed: award seats go early. */
export function defaultBookBy(startDate: string, today: string): string {
  const d = new Date(`${startDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 60);
  const iso = d.toISOString().slice(0, 10);
  return iso > today ? iso : today;
}
