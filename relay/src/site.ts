import type { Env } from "./env";
import { SECURITY_HEADERS } from "./html";

// The project site and the robot installer (../../site), served by the relay when the deployment
// binds that folder as static assets (relay/README.md). Only the paths below exist; everything
// else in the folder stays unreachable. These pages share the sign-in's origin, so their policy
// allows nothing from elsewhere and no inline script.
const SITE_CSP = [
  "default-src 'none'",
  "style-src 'self'",
  "script-src 'self'",
  "img-src 'self'",
  "font-src 'self'",
  "form-action 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join("; ");

const TEXT = "text/plain; charset=utf-8"; // shown in the browser, so it can be read before it is run
const SCRIPT = "text/javascript; charset=utf-8";

/** Request path -> file in site/ and its type. The icons are already served by the relay. */
export const SITE_FILES: Readonly<Record<string, { file: string; type: string }>> = {
  "/about": { file: "/index.html", type: "text/html; charset=utf-8" },
  "/install.sh": { file: "/install.sh", type: TEXT },
  "/agents.md": { file: "/agents.md", type: TEXT },
  "/llms.txt": { file: "/llms.txt", type: TEXT },
  "/.well-known/security.txt": { file: "/.well-known/security.txt", type: TEXT },
  "/assets/site.css": { file: "/assets/site.css", type: "text/css; charset=utf-8" },
  "/assets/site.js": { file: "/assets/site.js", type: SCRIPT },
  "/assets/theme.js": { file: "/assets/theme.js", type: SCRIPT },
  "/assets/fonts/atkinson-hyperlegible-next-latin.woff2": {
    file: "/assets/fonts/atkinson-hyperlegible-next-latin.woff2",
    type: "font/woff2",
  },
};

/** The response for a site path, or null if this request is not for the site. */
export async function serveSite(request: Request, env: Env, url: URL): Promise<Response | null> {
  if (!env.SITE || (request.method !== "GET" && request.method !== "HEAD")) return null;
  // The page's links are relative, so they only work without the trailing slash.
  if (url.pathname === "/about/") {
    return new Response(null, { status: 301, headers: { ...SECURITY_HEADERS, Location: "/about" } });
  }
  const entry = Object.hasOwn(SITE_FILES, url.pathname) ? SITE_FILES[url.pathname] : undefined;
  if (!entry) return null;
  const asset = await env.SITE.fetch(new URL(entry.file, url.origin).toString());
  if (asset.status !== 200) {
    await asset.body?.cancel();
    console.error("site file missing", entry.file, asset.status);
    return null;
  }
  if (request.method === "HEAD") await asset.body?.cancel();
  return new Response(request.method === "HEAD" ? null : asset.body, {
    headers: { ...SECURITY_HEADERS, "Content-Security-Policy": SITE_CSP, "Content-Type": entry.type, "Cache-Control": "public, max-age=300" },
  });
}
