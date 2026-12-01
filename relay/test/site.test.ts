import { describe, expect, it } from "vitest";
import { SITE_FILES } from "../src/site";
import { call, testEnv } from "./helpers";

const asked: string[] = [];
/** Stands in for the static assets binding: answers every file except the ones in `missing`. */
function withSite(missing: string[] = []) {
  const fetcher = {
    fetch: async (input: string) => {
      const { pathname } = new URL(input);
      asked.push(pathname);
      return missing.includes(pathname) ? new Response("no", { status: 404 }) : new Response(`file ${pathname}`);
    },
  } as unknown as Fetcher;
  return { ...testEnv, SITE: fetcher };
}

describe("the project site and installer on the relay", () => {
  it("lists only files that exist in site/", () => {
    const files = (testEnv as unknown as { TEST_SITE_FILES: string[] }).TEST_SITE_FILES;
    for (const { file } of Object.values(SITE_FILES)) expect(files).toContain(file);
  });

  it("serves the site paths with their type and a policy that allows only this origin", async () => {
    const e = withSite();
    for (const [path, { file, type }] of Object.entries(SITE_FILES)) {
      const res = await call(path, {}, e);
      expect(res.status, path).toBe(200);
      expect(new TextDecoder().decode(await res.arrayBuffer())).toBe(`file ${file}`);
      expect(res.headers.get("Content-Type")).toBe(type);
      expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
      const csp = res.headers.get("Content-Security-Policy")!;
      expect(csp).toContain("default-src 'none'");
      expect(csp).toContain("script-src 'self'");
      expect(csp).not.toContain("unsafe");
    }
  });

  it("answers HEAD without a body and sends /about/ to /about", async () => {
    const e = withSite();
    const head = await call("/install.sh", { method: "HEAD" }, e);
    expect(head.status).toBe(200);
    expect(await head.text()).toBe("");
    const slash = await call("/about/", { redirect: "manual" }, e);
    expect(slash.status).toBe(301);
    expect(slash.headers.get("Location")).toBe("/about");
  });

  it("leaves the relay's own pages and every other file alone", async () => {
    const e = withSite();
    asked.length = 0;
    const start = await call("/", {}, e);
    expect(await start.text()).toContain("Mowgli Connect");
    for (const path of ["/index.html", "/tests/test_install.py", "/.assetsignore", "/about/x", "/assets/", "/constructor"]) {
      expect((await call(path, {}, e)).status, path).toBe(404);
    }
    expect((await call("/install.sh", { method: "POST" }, e)).status).not.toBe(200);
    expect(asked).toEqual([]);
  });

  it("is a 404 when the file is missing or the deployment has no site", async () => {
    expect((await call("/install.sh", {}, withSite(["/install.sh"]))).status).toBe(404);
    expect((await call("/install.sh")).status).toBe(404);
    expect((await call("/about")).status).toBe(404);
  });
});
