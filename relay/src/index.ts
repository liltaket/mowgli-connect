import type { Env } from "./env";
import { handleBrowser } from "./browser";
import { moveRobotsToZone, NAME_QUARANTINE_SECONDS, retryPendingCleanups } from "./claim";
import { page, html, PAIR_JS, SECURITY_HEADERS, STYLE_CSS } from "./html";
import { APPLE_TOUCH_PNG_B64, FAVICON_ICO_B64, ICON_SVG } from "./icons";
import { alert, checkHealth } from "./alerts";
import { appleAppSiteAssociation, DEVICE_IDLE_SECONDS, handleAppApi } from "./appApi";
import { cleanupStatements, handleDelegateApi } from "./delegation";
import { createProvisioner } from "./provisioner";
import { serveSite } from "./site";
import { sealStoredTokens } from "./tokenSeal";
import { refreshLatestAgent } from "./updates";
import { json, registerRobot, reportHostname, robotSelf } from "./robotApi";
import { nowSeconds } from "./util";

const fromB64 = (b: string): Uint8Array => Uint8Array.from(atob(b), (c) => c.charCodeAt(0));

const ICONS: Record<string, { body: string | Uint8Array; type: string }> = {
  "/icon.svg": { body: ICON_SVG, type: "image/svg+xml" },
  "/favicon.ico": { body: fromB64(FAVICON_ICO_B64), type: "image/x-icon" },
  "/apple-touch-icon.png": { body: fromB64(APPLE_TOUCH_PNG_B64), type: "image/png" },
};

const ROBOT_API = new Set(["/v1/robots/register", "/v1/robots/self", "/v1/robots/hostname"]);

/** Robot API (assertion-authenticated JSON; no cookies, no Origin semantics). */
function robotApi(request: Request, env: Env, url: URL): Promise<Response> | Response {
  if (url.pathname === "/v1/robots/register") {
    return request.method === "POST" ? registerRobot(env, request, url) : json({ error: "method_not_allowed" }, 405, { Allow: "POST" });
  }
  if (url.pathname === "/v1/robots/self") {
    return request.method === "GET" ? robotSelf(env, request, url) : json({ error: "method_not_allowed" }, 405, { Allow: "GET" });
  }
  return request.method === "POST" ? reportHostname(env, request, url) : json({ error: "method_not_allowed" }, 405, { Allow: "POST" });
}

/** RELAY_LEGACY_ORIGINS: exact origins (https://host), comma separated; anything else is ignored. */
export function legacyOrigins(env: Env): string[] {
  return (env.RELAY_LEGACY_ORIGINS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => /^https:\/\/[a-z0-9.-]+(:[0-9]{1,5})?$/.test(s) && s !== env.RELAY_ORIGIN);
}

function misdirected(): Response {
  return new Response("Misdirected Request", { status: 421, headers: SECURITY_HEADERS });
}

async function route(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);

  if (url.origin !== env.RELAY_ORIGIN) {
    // After a domain move (RELAY_LEGACY_ORIGINS), robots that still call an old address keep
    // working: their signed answer names the new origin, and they move there themselves once it
    // answers with the same relay keys. Browsers are sent to the new address. Nothing else is
    // served on an old origin.
    if (!legacyOrigins(env).includes(url.origin)) return misdirected();
    if (ROBOT_API.has(url.pathname)) return robotApi(request, env, url);
    if (request.method === "GET" || request.method === "HEAD") {
      return new Response(null, { status: 301, headers: { ...SECURITY_HEADERS, Location: `${env.RELAY_ORIGIN}${url.pathname}${url.search}`, "Cache-Control": "no-store" } });
    }
    return misdirected();
  }

  if (url.pathname === "/style.css" && request.method === "GET") {
    return new Response(STYLE_CSS, { headers: { ...SECURITY_HEADERS, "Content-Type": "text/css; charset=utf-8", "Cache-Control": "public, max-age=300" } });
  }

  if (url.pathname === "/pair.js" && request.method === "GET") {
    return new Response(PAIR_JS, { headers: { ...SECURITY_HEADERS, "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "public, max-age=300" } });
  }

  if (url.pathname === "/.well-known/apple-app-site-association" && request.method === "GET") return appleAppSiteAssociation(env);

  const icon = ICONS[url.pathname];
  if (icon && request.method === "GET") {
    return new Response(icon.body, { headers: { ...SECURITY_HEADERS, "Content-Type": icon.type, "Cache-Control": "public, max-age=86400" } });
  }

  const site = await serveSite(request, env, url);
  if (site) return site;

  if (ROBOT_API.has(url.pathname)) return robotApi(request, env, url);
  const app = await handleAppApi(request, env, url);
  if (app) return app;
  const delegate = await handleDelegateApi(request, env, url);
  if (delegate) return delegate;
  if (url.pathname.startsWith("/v1/")) return json({ error: "not_found" }, 404);

  const res = await handleBrowser(request, env, url);
  if (res) return res;
  return page("Not found", html`<h1>Nothing growing here</h1><p class="muted">There is nothing at this address.</p><p><a href="/">Back to the start</a></p>`, 404);
}

export async function runCleanup(env: Env): Promise<void> {
  const now = nowSeconds();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM jti_seen WHERE expires_at < ?").bind(now),
    env.DB.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(now),
    env.DB.prepare("DELETE FROM oauth_states WHERE expires_at < ?").bind(now),
    env.DB.prepare("DELETE FROM pairing_codes WHERE expires_at < ?").bind(now),
    env.DB.prepare("DELETE FROM claim_failures WHERE at < ?").bind(now - 3600),
    env.DB.prepare("DELETE FROM share_events WHERE at < ?").bind(now - 3600),
    env.DB.prepare("DELETE FROM released_hostnames WHERE released_at < ?").bind(now - NAME_QUARANTINE_SECONDS),
    env.DB.prepare("DELETE FROM app_codes WHERE expires_at < ?").bind(now),
    env.DB.prepare("DELETE FROM devices WHERE last_used_at < ?").bind(now - DEVICE_IDLE_SECONDS),
    // Accounts made for a share (never signed in) whose shares are all gone.
    env.DB.prepare("DELETE FROM users WHERE last_login_at = 0 AND NOT EXISTS (SELECT 1 FROM members WHERE user_id = users.id)"),
    // Registration spam: forget robots that never got claimed and stopped calling.
    env.DB.prepare("DELETE FROM robots WHERE status = 'unclaimed' AND last_seen_at < ?").bind(now - 7 * 86400),
    ...cleanupStatements(env, now),
  ]);
}

export default {
  async fetch(request, env, _ctx): Promise<Response> {
    try {
      return await route(request, env);
    } catch (e) {
      console.error("unhandled error", e instanceof Error ? e.message : "unknown");
      return json({ error: "internal_error" }, 500);
    }
  },

  async scheduled(_event, env, ctx): Promise<void> {
    ctx.waitUntil(
      (async () => {
        await runCleanup(env);
        try {
          await retryPendingCleanups(env, createProvisioner(env));
        } catch (e) {
          console.error("cleanup retry skipped", e instanceof Error ? e.message : "unknown");
          await alert(env, "cleanup_error", "Cleaning up unlinked robots failed. Check the Worker logs and the Cloudflare API token.");
        }
        try {
          await moveRobotsToZone(env, createProvisioner(env));
        } catch (e) {
          console.error("moving robots to the new zone skipped", e instanceof Error ? e.message : "unknown");
          await alert(env, "zone_move_error", "Moving robot hostnames to the new ROBOT_ZONE failed. Check the Worker logs and the Cloudflare API token.");
        }
        try {
          await sealStoredTokens(env);
        } catch (e) {
          console.error("sealing tunnel tokens failed", e instanceof Error ? e.message : "unknown");
        }
        await checkHealth(env);
        try {
          await refreshLatestAgent(env);
        } catch (e) {
          console.error("agent version check skipped", e instanceof Error ? e.message : "unknown");
        }
      })(),
    );
  },
} satisfies ExportedHandler<Env>;
