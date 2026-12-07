import { b64urlEncode } from "./crypto";

export const SKEW_SECONDS = 30;

export function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

export function randomToken(bytes = 32): string {
  return b64urlEncode(crypto.getRandomValues(new Uint8Array(bytes)));
}

export async function sha256Hex(input: string | Uint8Array): Promise<string> {
  const data = typeof input === "string" ? new TextEncoder().encode(input) : input;
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Cookies by name. Only spaces and tabs are trimmed: String.trim() would also strip Unicode
 * spaces, so a cookie a sibling site set as "\u2000__Host-…" (which browsers do not treat as a
 * __Host- cookie, so it may carry Domain=) would be read as the real __Host- cookie. A name sent
 * more than once is ambiguous and reads as empty, so a planted copy can never win.
 */
export function parseCookies(header: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  const seen = new Set<string>();
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    const k = part.slice(0, i).replace(/^[ \t]+|[ \t]+$/g, "");
    const v = part.slice(i + 1).replace(/^[ \t]+|[ \t]+$/g, "");
    if (!k) continue;
    if (seen.has(k)) out[k] = "";
    else {
      seen.add(k);
      out[k] = v;
    }
  }
  return out;
}

export function isRobotId(s: string): boolean {
  return /^[a-z2-7]{16}$/.test(s);
}

/** Only same-origin absolute paths; blocks `//host`, `/\host` and control chars. */
export function safeReturnPath(p: string | null | undefined): string {
  if (!p || !p.startsWith("/") || p.startsWith("//") || /[\\\u0000-\u001f]/.test(p)) return "/";
  return p;
}

export function cleanLabel(s: unknown, max = 64): string | null {
  if (typeof s !== "string") return null;
  // Control characters become spaces; invisible and text-direction characters (zero-width,
  // bidi overrides and isolates) are dropped, so a name cannot look like something else.
  const t = s
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")
    .replace(/[\u00ad\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g, "")
    .trim();
  if (!t) return null;
  return t.slice(0, max);
}

/**
 * Reads a request body as UTF-8 text, refusing anything larger than `max` bytes. The body is
 * streamed and cancelled as soon as it exceeds the limit, so an oversized upload is never
 * buffered.
 */
export async function readBodyText(request: Request, max: number): Promise<string | null> {
  const buf = await readBodyBytes(request, max);
  return buf === null ? null : new TextDecoder().decode(buf);
}

/** Like readBodyText, but the exact bytes (for signatures over the body). */
export async function readBodyBytes(request: Request, max: number): Promise<Uint8Array | null> {
  const declared = Number(request.headers.get("Content-Length") ?? "0");
  if (declared > max) {
    await request.body?.cancel().catch(() => {});
    return null;
  }
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const buf = new Uint8Array(size);
  let off = 0;
  for (const c of chunks) {
    buf.set(c, off);
    off += c.byteLength;
  }
  return buf;
}
