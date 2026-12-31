import { describe, expect, it } from "vitest";
import config from "./vite.config.ts";
import { CLASSES } from "./src/classes.ts";

describe("vite build config", () => {
  it("never inlines imported assets as data: URIs, which the CSP blocks", () => {
    expect(config.build?.assetsInlineLimit).toBe(0);
  });
});

describe("vite dev proxy", () => {
  // Vite matches a proxy key as a plain prefix (or a regex when it starts with ^), so
  // '/me' would also send /medic to the API.
  it("proxies no client route or static file", () => {
    const routes = [
      ...CLASSES.map((c) => `/${c.toLowerCase()}`),
      "/item/1",
      "/regions",
      "/region/hat",
      "/b/x",
      "/og-image.png",
    ];
    for (const key of Object.keys(config.server?.proxy ?? {})) {
      expect(key.startsWith("^")).toBe(false);
      for (const route of routes) expect(route.startsWith(key), `${key} catches ${route}`).toBe(false);
    }
  });
});
