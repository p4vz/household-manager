import { beforeEach, describe, expect, it, vi } from "vitest";
import { freshDb } from "./helpers/db";

/** The kitchen screen's own Google account pairs a screen and never gets a session. */
const jar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (n: string) => (jar.has(n) ? { value: jar.get(n) } : undefined),
    set: (n: string, v: string) => void jar.set(n, v),
  }),
}));

type SignIn = (p: { account: { provider: string }; profile: { email: string; email_verified: boolean } }) => Promise<boolean | string>;
type Jwt = (p: { token: { email: string } }) => unknown;
const cfg = vi.hoisted(() => ({ callbacks: null as unknown }));
vi.mock("next-auth", () => ({
  customFetch: Symbol("fetch"),
  default: (c: { callbacks: unknown }) => {
    cfg.callbacks = c.callbacks;
    return { handlers: {}, auth: vi.fn(async () => null), signIn: vi.fn(), signOut: vi.fn() };
  },
}));
vi.mock("next-auth/providers/google", () => ({ default: (o: unknown) => o }));

await import("@/core/auth/config");
const { getKioskAccount, removeKioskAccount, setKioskAccount } = await import("@/core/kiosk/account");
const { currentKioskDevice, listKioskDevices, pairDeviceForMember, verifyDeviceToken } = await import("@/core/kiosk/devices");
const { currentUser } = await import("@/core/auth/guard");

const callbacks = cfg.callbacks as { signIn: SignIn; jwt: Jwt };
const signIn = (email: string, verified = true, provider = "google") =>
  callbacks.signIn({ account: { provider }, profile: { email, email_verified: verified } });
const KITCHEN = "kitchen@example.com";

beforeEach(async () => {
  process.env.ALLOWED_EMAILS = "parent@example.com,other@example.com";
  jar.clear();
  await freshDb();
});

describe("kitchen Google account", () => {
  it("is refused like any stranger until a member sets it", async () => {
    expect(await signIn(KITCHEN)).toBe(false);
    expect(jar.size).toBe(0);
    expect(await listKioskDevices()).toEqual([]);
  });

  it("pairs the browser as a locked kitchen screen, with no session and no adult mode", async () => {
    await setKioskAccount(" Kitchen@Example.com ");
    expect(await signIn(KITCHEN)).toBe("/kiosk/pair?opening=1");
    expect(jar.get("hm_kiosk_lock")).toBe("1");
    expect((await currentKioskDevice())?.adultUntil).toBeNull();
    expect(await currentUser()).toBeNull();
    // Even a token carrying this address is thrown away.
    expect(callbacks.jwt({ token: { email: KITCHEN } })).toBeNull();
  });

  it("needs a verified Google address, and only that exact one", async () => {
    await setKioskAccount(KITCHEN);
    expect(await signIn(KITCHEN, false)).toBe(false);
    expect(await signIn(KITCHEN, true, "other")).toBe(false);
    expect(await signIn("kitchen+x@example.com")).toBe(false);
    expect(jar.size).toBe(0);
  });

  it("leaves members' sign-in alone and refuses a member's address", async () => {
    await setKioskAccount(KITCHEN);
    expect(await signIn("parent@example.com")).toBe(true);
    expect(jar.size).toBe(0);
    await expect(setKioskAccount("Parent@example.com")).rejects.toThrow(/member/);
    expect(await getKioskAccount()).toBe(KITCHEN);
  });

  it("removing or changing it unpairs its screens, not the ones paired by a member", async () => {
    const wall = await pairDeviceForMember("User 1", "Wall");
    await setKioskAccount(KITCHEN);
    await signIn(KITCHEN);
    await setKioskAccount(KITCHEN);
    expect(await currentKioskDevice()).not.toBeNull();
    await setKioskAccount("new@example.com");
    expect(await currentKioskDevice()).toBeNull();
    await signIn("new@example.com");
    await removeKioskAccount();
    expect(await currentKioskDevice()).toBeNull();
    expect(await signIn("new@example.com")).toBe(false);
    expect(await verifyDeviceToken(wall)).not.toBeNull();
  });
});
