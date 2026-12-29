import { NextResponse, type NextFetchEvent, type NextRequest } from "next/server";
import { auth } from "@/core/auth/config";
import { isAllowedEmail, parseAllowlist } from "@/core/auth/allowlist";
import { CONSENT_PATH, KIOSK_PAIR_PATH, KIOSK_PATH, PWA_FILES, isAssistantPath, isCronPath, isKioskPath, isPublicPath } from "@/core/auth/public-paths";
import { KIOSK_COOKIE, KIOSK_LOCK_COOKIE, isTokenShaped, kioskCookieOptions } from "@/core/kiosk/pairing";
import { OCR_ASSET_PREFIX, contentSecurityPolicy, createNonce, ocrAssetPolicy } from "@/core/security/csp";

const CSP = "Content-Security-Policy";

/**
 * Let the request through with this request's CSP on it. Next.js reads the
 * nonce from the request header while rendering and puts it on its scripts.
 */
function pass(req: NextRequest, policy: string): NextResponse {
  const headers = new Headers(req.headers);
  headers.set(CSP, policy);
  return NextResponse.next({ request: { headers } });
}

/** Auth.js session cookies (plain, __Secure- and chunked). */
const SESSION_COOKIE = /^(__Secure-)?authjs\.session-token(\.\d+)?$/;

/**
 * A browser in kitchen mode (lock cookie set when it was paired). Kids use
 * it, so it stays on /kiosk (and /kiosk/pair, which sends a working screen
 * straight back to /kiosk): every other page goes back there, the API and
 * sign-in are refused, and any Google session left in it is dropped. Only
 * leaving kitchen mode with the adult PIN removes the lock.
 */
function kioskLocked(req: NextRequest, policy: string): NextResponse {
  const { pathname } = req.nextUrl;
  let res: NextResponse;
  if (pathname === KIOSK_PATH || pathname === KIOSK_PAIR_PATH || (PWA_FILES as readonly string[]).includes(pathname) || pathname.startsWith("/icons/")) {
    res = pass(req, policy);
  } else if (pathname.startsWith("/api/")) {
    res = new NextResponse(null, { status: 403 });
  } else {
    const url = req.nextUrl.clone();
    url.pathname = KIOSK_PATH;
    url.search = "";
    res = NextResponse.redirect(url);
  }
  // Each time the screen is opened its device cookie is written again: that
  // turns the older SameSite=Strict one into Lax (see kioskCookieOptions) and
  // starts its year over. Page opens only, so it never races leaving kitchen mode.
  const token = req.cookies.get(KIOSK_COOKIE)?.value;
  if (pathname === KIOSK_PATH && req.method === "GET" && req.headers.get("sec-fetch-dest") === "document" && isTokenShaped(token)) {
    res.cookies.set(KIOSK_COOKIE, token, kioskCookieOptions("/kiosk"));
  }
  for (const c of req.cookies.getAll()) if (SESSION_COOKIE.test(c.name)) res.cookies.delete(c.name);
  return res;
}

/**
 * First gate for every request. Allowlisted Google session, or nothing.
 * Cron paths pass through only with a bearer header and are verified in
 * their handler with a constant-time secret compare.
 */
const gate = (policy: string) =>
  auth((req) => {
    const { pathname } = req.nextUrl;

    if (req.cookies.has(KIOSK_LOCK_COOKIE)) return kioskLocked(req, policy);
    // A screen paired before the lock existed gets it on its next visit.
    if (isKioskPath(pathname) && isTokenShaped(req.cookies.get(KIOSK_COOKIE)?.value)) {
      const res = kioskLocked(req, policy);
      res.cookies.set(KIOSK_LOCK_COOKIE, "1", kioskCookieOptions("/"));
      return res;
    }

    if (isPublicPath(pathname)) return pass(req, policy);

    if (isCronPath(pathname)) {
      return req.headers.get("authorization")?.startsWith("Bearer ")
        ? pass(req, policy)
        : new NextResponse(null, { status: 401 });
    }

    const email = req.auth?.user?.email;
    if (isAllowedEmail(email, parseAllowlist(process.env.ALLOWED_EMAILS))) {
      return pass(req, policy);
    }

    // The kitchen screen: a device cookie opens /kiosk only. The page and
    // every kiosk action check the token against the database.
    if (isKioskPath(pathname)) {
      if (isTokenShaped(req.cookies.get(KIOSK_COOKIE)?.value)) return pass(req, policy);
      const url = req.nextUrl.clone();
      url.pathname = KIOSK_PAIR_PATH;
      url.search = "";
      return NextResponse.redirect(url);
    }

    if (pathname.startsWith("/api/")) {
      return new NextResponse(null, { status: 401 });
    }
    const url = req.nextUrl.clone();
    url.pathname = "/signin";
    url.search = "";
    if (pathname === CONSENT_PATH) url.searchParams.set("callbackUrl", `${CONSENT_PATH}${req.nextUrl.search}`);
    return NextResponse.redirect(url);
  });

/**
 * Every response gets a CSP with a fresh nonce (src/core/security/csp.ts).
 *
 * Assistant endpoints carry their own credential, checked in the handler.
 * They bypass Auth.js entirely: its wrapper sets CSRF and callback-url
 * cookies, which must not ride on the publicly cached discovery documents.
 */
export async function proxy(req: NextRequest, event: NextFetchEvent): Promise<Response> {
  const policy = contentSecurityPolicy(createNonce());
  const res = isAssistantPath(req.nextUrl.pathname)
    ? pass(req, policy)
    : // auth() is overloaded for route handlers too; in the proxy Next passes (request, event).
      await (gate(policy) as unknown as (r: NextRequest, e: NextFetchEvent) => Promise<Response>)(req, event);
  res.headers.set(CSP, req.nextUrl.pathname.startsWith(OCR_ASSET_PREFIX) ? ocrAssetPolicy() : policy);
  return res;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
