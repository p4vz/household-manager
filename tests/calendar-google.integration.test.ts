import { randomBytes } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { freshDb } from "./helpers/db";
import { zonedMidnight } from "@/core/time/zoned";

/**
 * A fake Google Calendar behind outboundFetch: one "Pavel + Raisa" calendar
 * the credential can write to and one read-only "Kids" calendar.
 */
type Ev = { id: string; etag: string; summary: string; location?: string; description?: string; updated: string; start: Record<string, string>; end: Record<string, string> };
const store = new Map<string, Map<string, Ev>>([
  ["fam@group", new Map()],
  ["kids@group", new Map()],
]);
const calls: { method: string; path: string; ifMatch: string | null }[] = [];
let seq = 0;

/** Google answers with an absolute time; a wall-clock dateTime is read in its timeZone. */
const withOffset = (t: Record<string, string | null>) => {
  const out: Record<string, string> = {};
  if (t.date) out.date = t.date;
  if (t.dateTime) {
    const [d, time] = t.dateTime.split("T");
    const [h, m] = time.split(":").map(Number);
    out.dateTime = new Date(zonedMidnight(d, t.timeZone ?? "UTC").getTime() + (h * 60 + m) * 60_000).toISOString();
  }
  return out;
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

let townshipDown = false;
const tokenRequests: string[] = [];
const SCOPES = ["https://www.googleapis.com/auth/calendar.events", "https://www.googleapis.com/auth/calendar.calendarlist.readonly"];
vi.mock("@/core/net/outbound", async (orig) => {
  const real = await orig<typeof import("@/core/net/outbound")>();
  const outboundFetch = async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const method = (init.method ?? "GET").toUpperCase();
    const headers = new Headers(init.headers);
    calls.push({ method, path: url.pathname, ifMatch: headers.get("if-match") });
    if (url.hostname === "oauth2.googleapis.com") {
      const form = new URLSearchParams(String(init.body));
      tokenRequests.push(form.get("grant_type") === "refresh_token" ? `refresh:${form.get("refresh_token")}` : String(form.get("grant_type")));
      if (form.get("grant_type") === "authorization_code") {
        return json({ access_token: "tok2", expires_in: 3600, refresh_token: "fresh", scope: `${SCOPES.join(" ")} openid` });
      }
      if (form.get("refresh_token") === "dead") {
        return json({ error: "invalid_grant", error_description: "Token has been expired or revoked." }, 400);
      }
      return json({ access_token: `tok-${form.get("refresh_token")}`, expires_in: 3600 });
    }
    if (url.hostname === "www.abingtonpa.gov" || url.hostname === "thrillshare-cmsv2.services.thrillshare.com") {
      const ymd = day(3).replace(/-/g, "");
      const ics = url.searchParams.get("catID") === "25"
        ? `BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nDTSTART;VALUE=DATE:${ymd}\r\nDTEND;VALUE=DATE:${ymd}\r\nSUMMARY:Leaf Collection - Areas C\\, D\\, F\\, J\r\nUID:1\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nDTSTART;VALUE=DATE:${ymd}\r\nSUMMARY:Leaf Collection - Areas K\\, L\r\nUID:2\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`
        : "BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n";
      return new Response(ics, { status: 200, headers: { "content-type": "text/calendar" } });
    }
    if (url.pathname.endsWith("/users/me/calendarList")) {
      return json({
        items: [
          { id: "me@x", summary: "Pavel", accessRole: "owner" },
          { id: "fam@group", summary: "Pavel + Raisa", accessRole: "writer" },
        ],
      });
    }
    const m = /\/calendars\/([^/]+)\/events(?:\/([^/]+))?$/.exec(url.pathname);
    if (!m) return json({}, 404);
    const cal = store.get(decodeURIComponent(m[1]));
    if (!cal) return json({}, 404);
    const eventId = m[2] && decodeURIComponent(m[2]);
    if (!eventId && method === "GET") return json({ items: [...cal.values()] });
    if (!eventId && method === "POST") {
      const body = JSON.parse(String(init.body));
      const ev: Ev = { ...body, start: withOffset(body.start), end: withOffset(body.end), id: `e${++seq}`, etag: `"${seq}"`, updated: new Date().toISOString() };
      cal.set(ev.id, ev);
      return json(ev);
    }
    const ev = eventId ? cal.get(eventId) : undefined;
    if (!ev) return json({}, 410);
    if (headers.get("if-match") && headers.get("if-match") !== ev.etag) return json({}, 412);
    if (method === "DELETE") {
      cal.delete(ev.id);
      return new Response(null, { status: 204 });
    }
    if (method === "PATCH") {
      const body = JSON.parse(String(init.body));
      const next: Ev = { ...ev, ...body, start: withOffset(body.start), end: withOffset(body.end), etag: `"${++seq}"`, updated: new Date().toISOString() };
      if (body.location === null) delete next.location;
      if (body.description === null) delete next.description;
      cal.set(ev.id, next);
      return json(next);
    }
    return json({}, 405);
  };
  return {
    ...real,
    outboundFetch,
    outboundPublicGet: async (url: string, init: { headers?: Record<string, string> } = {}) => {
      if (townshipDown && url.includes("catID=25")) throw new TypeError("fetch failed", { cause: { code: "ECONNRESET" } });
      return outboundFetch(url, init);
    },
  };
});

const api = await import("@/modules/calendar/api");

const NOW = new Date();
const day = (offset: number) => new Date(NOW.getTime() + offset * 86_400_000).toISOString().slice(0, 10);

beforeAll(async () => {
  process.env.HOUSEHOLD_TIMEZONE = "America/New_York";
  process.env.GOOGLE_REFRESH_TOKEN = "refresh";
  process.env.AUTH_SECRET ??= randomBytes(32).toString("hex");
  process.env.AUTH_GOOGLE_ID ??= "client";
  process.env.AUTH_GOOGLE_SECRET ??= "client-secret";
  process.env.GOOGLE_CALENDARS = "Kids|#16a34a|kids@group";
  delete process.env.GOOGLE_CALENDAR_ID;
  delete process.env.GOOGLE_CALENDAR_NAME;
  await freshDb();
  store.get("kids@group")!.set("k1", {
    id: "k1",
    etag: '"k"',
    summary: "Soccer",
    updated: NOW.toISOString(),
    start: { date: day(1) },
    end: { date: day(2) },
  });
  store.set("en.usa#holiday@group.v.calendar.google.com", new Map());
  store.get("en.usa#holiday@group.v.calendar.google.com")!.set("h1", {
    id: "h1",
    etag: '"h"',
    summary: "Thanksgiving Day",
    description: "Public holiday",
    updated: NOW.toISOString(),
    start: { date: day(2) },
    end: { date: day(3) },
  });
});

async function agendaItems() {
  const cal = await api.kioskCalendar(7);
  return cal.days.flatMap((d) => d.items);
}

describe("two-way family calendar", () => {
  it("keeps a township feed's events when it can't be reached, says why, and retries in 30 minutes", async () => {
    const later = (min: number) => new Date(Date.now() + min * 60_000);
    // A first sync stores the township events; later ones within 6 hours skip the township.
    await api.syncGoogleCalendars({ force: true, now: later(0) });
    townshipDown = true;
    try {
      const state = await api.syncGoogleCalendars({ force: true, now: later(7 * 60) });
      expect(state.ok).toBe(false);
      expect(state.message).toBe("Abington Township township events feed: fetch failed (ECONNRESET)");
      // Its leaf collection stays on the screen.
      expect((await agendaItems()).map((i) => i.title)).toContain("Leaf Collection - Areas C, D, F, J");
      // Not tried again for 30 minutes.
      expect(await api.syncGoogleCalendars({ force: true, now: later(7 * 60 + 10) })).toMatchObject({ ok: true });
      expect((await api.syncGoogleCalendars({ force: true, now: later(7 * 60 + 41) })).ok).toBe(false);
    } finally {
      townshipDown = false;
    }
    expect(await api.syncGoogleCalendars({ force: true, now: later(8 * 60 + 20) })).toMatchObject({ ok: true });
  });

  it("finds the family calendar by name and mirrors both calendars", async () => {
    const state = await api.syncGoogleCalendars({ force: true });
    expect(state).toMatchObject({ ok: true });
    const cal = await api.kioskCalendar(7);
    expect(cal.writableLabel).toBe("Pavel + Raisa");
    expect(cal.legend.map((l) => l.label)).toEqual(["Pavel + Raisa", "Kids", "US holidays", "School (RHES)", "Abington Township"]);
    // Township layer: our leaf area only, plus a weekly trash day.
    const township = (await agendaItems()).filter((i) => i.who === "Abington Township").map((i) => i.title);
    expect(township).toContain("Leaf Collection - Areas C, D, F, J");
    expect(township.some((t) => t.includes("Areas K, L"))).toBe(false);
    expect(township.some((t) => t.startsWith("Trash & recycling"))).toBe(true);
    const soccer = (await agendaItems()).find((i) => i.title === "Soccer");
    expect(soccer?.edit).toBeUndefined();
    // US holidays: read-only, in their own colour, without Google's boilerplate notes.
    const holiday = (await agendaItems()).find((i) => i.title === "Thanksgiving Day");
    expect(holiday).toMatchObject({ who: "US holidays", color: "#dc2626", notes: null, allDay: true });
    expect(holiday?.edit).toBeUndefined();
    // Calendar ids never leave the server.
    expect(JSON.stringify(cal)).not.toMatch(/@group|me@x|holiday@/);
  });

  it("adds, edits and deletes events in Google and the mirror", async () => {
    await api.createGoogleEvent({ title: "Dentist", allDay: false, startDate: day(1), endDate: day(1), startTime: "09:00", endTime: "10:00", location: "Main St" });
    expect([...store.get("fam@group")!.values()].map((e) => e.summary)).toEqual(["Dentist"]);
    let dentist = (await agendaItems()).find((i) => i.title === "Dentist");
    expect(dentist?.edit).toMatchObject({ startTime: "09:00", endTime: "10:00", location: "Main St" });

    await api.updateGoogleEvent(dentist!.edit!.id, { ...dentist!.edit!, title: "Dentist (Ava)", startTime: "11:00", endTime: "11:30", location: null });
    const patch = calls.filter((c) => c.method === "PATCH").at(-1);
    expect(patch?.ifMatch).toMatch(/^"\d+"$/);
    dentist = (await agendaItems()).find((i) => i.title === "Dentist (Ava)");
    expect(dentist?.edit).toMatchObject({ startTime: "11:00", endTime: "11:30", location: null });

    await api.deleteGoogleEvent(dentist!.edit!.id);
    expect(store.get("fam@group")!.size).toBe(0);
    expect((await agendaItems()).some((i) => i.title.startsWith("Dentist"))).toBe(false);
  });

  it("never overwrites a change made elsewhere", async () => {
    await api.createGoogleEvent({ title: "Pickup", allDay: true, startDate: day(2), endDate: day(2) });
    const item = (await agendaItems()).find((i) => i.title === "Pickup")!;
    const ev = [...store.get("fam@group")!.values()][0];
    store.get("fam@group")!.set(ev.id, { ...ev, summary: "Pickup at 3", etag: '"changed"' });
    await expect(api.updateGoogleEvent(item.edit!.id, { ...item.edit!, title: "Pickup!" })).rejects.toThrow(api.CalendarWriteError);
    expect(store.get("fam@group")!.get(ev.id)?.summary).toBe("Pickup at 3");
    // The refresh after the conflict brought the newer version in.
    expect((await agendaItems()).some((i) => i.title === "Pickup at 3")).toBe(true);
  });

  it("keeps notes in Google's description and pictures in the app", async () => {
    vi.stubEnv("DOC_VAULT_KEY", randomBytes(32).toString("base64"));
    await api.createGoogleEvent({ title: "Party", allDay: true, startDate: day(3), endDate: day(3), location: "12 Oak St", notes: "Bring a gift" });
    const fam = store.get("fam@group")!;
    const ev = [...fam.values()].find((e) => e.summary === "Party")!;
    expect(ev.description).toBe("Bring a gift");
    let party = (await agendaItems()).find((i) => i.title === "Party")!;
    expect(party).toMatchObject({ notes: "Bring a gift", location: "12 Oak St", photos: 0 });
    expect(party.edit?.notes).toBe("Bring a gift");

    // Notes typed in Google Calendar on the web arrive as simple HTML.
    fam.set(ev.id, { ...ev, description: "Gate <b>4521</b><br>Park &amp; walk", etag: '"web"' });
    await api.syncGoogleCalendars({ force: true });
    party = (await agendaItems()).find((i) => i.title === "Party")!;
    expect(party.notes).toBe("Gate 4521\nPark & walk");

    // Changing only the title leaves Google's formatted description alone.
    await api.updateGoogleEvent(party.edit!.id, { ...party.edit!, title: "Party!" });
    expect(fam.get(ev.id)).toMatchObject({ summary: "Party!", description: "Gate <b>4521</b><br>Park &amp; walk" });
    party = (await agendaItems()).find((i) => i.title === "Party!")!;
    await api.updateGoogleEvent(party.edit!.id, { ...party.edit!, notes: "" });
    expect(fam.get(ev.id)?.description).toBeUndefined();

    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
    await api.addEventPhoto(party.edit!.id, jpeg, "User 1");
    await expect(api.addEventPhoto(party.edit!.id, Buffer.from("not a picture"), "Kiosk")).rejects.toThrow(/JPEG/);
    party = (await agendaItems()).find((i) => i.title === "Party!")!;
    expect(party.photos).toBe(1);
    const photos = await api.eventPhotos(party.edit!.id);
    expect(photos).toHaveLength(1);
    expect(photos[0].url).toBe(`data:image/jpeg;base64,${jpeg.toString("base64")}`);
    // Pictures are stored encrypted.
    const { db } = await import("@/core/db/client");
    const { calendarEventPhotos } = await import("@/modules/calendar/schema");
    const [row] = await db().select().from(calendarEventPhotos);
    expect(Buffer.from(row.cipherText).equals(jpeg)).toBe(false);

    // Read-only calendars can't get pictures; deleting the event removes its pictures.
    const soccer = (await agendaItems()).find((i) => i.title === "Soccer")!;
    await expect(api.addEventPhoto(soccer.key.split(":")[1], jpeg, "User 1")).rejects.toThrow(api.CalendarWriteError);
    await api.deleteGoogleEvent(party.edit!.id);
    expect(await db().select().from(calendarEventPhotos)).toHaveLength(0);
    vi.unstubAllEnvs();
  });

  it("refuses to change events on read-only calendars", async () => {
    const soccer = (await api.kioskCalendar(7)).days.flatMap((d) => d.items).find((i) => i.title === "Soccer")!;
    const rowId = soccer.key.split(":")[1];
    await expect(api.deleteGoogleEvent(rowId)).rejects.toThrow(api.CalendarWriteError);
    expect(store.get("kids@group")!.size).toBe(1);
  });

  it("drops events deleted in Google on the next sync", async () => {
    store.get("fam@group")!.clear();
    await api.syncGoogleCalendars({ force: true });
    expect((await agendaItems()).some((i) => i.title === "Pickup at 3")).toBe(false);
  });

  it("says once, in Google's words, when the sign-in is dead, and a reconnect from Settings fixes it", async () => {
    process.env.GOOGLE_REFRESH_TOKEN = "dead";
    try {
      const dead = await api.syncGoogleCalendars({ force: true });
      expect(dead.ok).toBe(false);
      expect(dead.needsReconnect).toBe(true);
      // Every Google calendar fails the same way; the screen says it once.
      expect(dead.message).toBe("Google ended the calendar sign-in (invalid_grant). Reconnect it in Settings → Connections → Google Calendar.");
      expect(dead.message).not.toContain("dead");

      const url = new URL(await api.startCalendarConnect("User 1", "https://home.example"));
      expect(url.searchParams.get("redirect_uri")).toBe("https://home.example/settings/calendar/callback");
      expect(url.searchParams.get("access_type")).toBe("offline");
      expect(url.searchParams.get("scope")).toBe(SCOPES.join(" "));
      // The state is bound to the member who started it.
      await expect(
        api.finishCalendarConnect({ member: "User 2", state: url.searchParams.get("state")!, code: "c", origin: "https://home.example" }),
      ).rejects.toThrow(/expired/);
      const again = new URL(await api.startCalendarConnect("User 1", "https://home.example"));
      await api.finishCalendarConnect({ member: "User 1", state: again.searchParams.get("state")!, code: "c", origin: "https://home.example" });
      expect(await api.calendarConnectionStatus()).toMatchObject({ connected: true, member: "User 1" });

      tokenRequests.length = 0;
      // The saved sign-in wins over the dead Railway variable, with no stale access token reused.
      expect(await api.syncGoogleCalendars({ force: true })).toMatchObject({ ok: true });
      expect(tokenRequests).toEqual(["refresh:fresh"]);
      expect((await api.syncGoogleCalendars({ force: true })).needsReconnect).toBeUndefined();

      // Disconnecting falls back to the variable (and never calls Google's revoke).
      await api.disconnectCalendar();
      expect((await api.syncGoogleCalendars({ force: true })).needsReconnect).toBe(true);
      expect(calls.some((c) => c.path === "/revoke")).toBe(false);
    } finally {
      process.env.GOOGLE_REFRESH_TOKEN = "refresh";
      await api.syncGoogleCalendars({ force: true });
    }
  });
});
