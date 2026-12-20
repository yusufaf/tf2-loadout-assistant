import { describe, expect, it } from "vitest";
import { decodeLoadout, encodeLoadout } from "./shareLink";
import { MAX_EQUIPPED } from "./conflicts";
import type { Cosmetic } from "./api";

// encodeLoadout only reads `defindex`.
const items = (ids: number[]) => ids.map((defindex) => ({ defindex }) as Cosmetic);

describe("decodeLoadout", () => {
  it("round-trips a class and its items", () => {
    expect(decodeLoadout(encodeLoadout("Spy", items([5, 7])))).toEqual({
      cls: "Spy",
      defindexes: [5, 7],
    });
  });

  it("de-duplicates and caps the bench so a crafted link can't flood the API", () => {
    const ids = [1, 1, ...Array.from({ length: 30 }, (_, i) => i + 2)];
    const decoded = decodeLoadout(encodeLoadout("Spy", items(ids)));
    expect(decoded?.defindexes).toHaveLength(MAX_EQUIPPED);
    expect(decoded?.defindexes.slice(0, 2)).toEqual([1, 2]);
  });

  it("rejects an unknown class, which would otherwise ride into every chat prompt", () => {
    expect(decodeLoadout(encodeLoadout("x".repeat(500), items([1])))).toBeNull();
  });

  it("rejects garbage", () => {
    expect(decodeLoadout("not-base64!!")).toBeNull();
  });
});

describe("decodeLoadout defindex hygiene", () => {
  it("drops non-integer, negative and oversized ids", () => {
    const param = btoa(JSON.stringify({ c: "Spy", d: [1.5, -3, 0, 1e300, 7] }))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
    expect(decodeLoadout(param)?.defindexes).toEqual([7]);
  });
});

// Literals, not encodeLoadout's output: these are links already out in the world.
describe("decodeLoadout path grammar", () => {
  it.each([
    ["1/spy/5-7", [5, 7]],
    ["1/spy", []],
    ["1/spy/5.p5027.e45-7", [5, 7]],
    ["1/spy/5.e45.p5027", [5]],
    ["1/spy/5.s2", [5]],
    ["1/spy/5-5-7", [5, 7]],
  ])("reads %s", (payload, defindexes) => {
    expect(decodeLoadout(payload)).toEqual({ cls: "Spy", defindexes });
  });

  it("caps the bench", () => {
    const ids = Array.from({ length: 30 }, (_, i) => i + 1);
    expect(decodeLoadout(`1/spy/${ids.join("-")}`)?.defindexes).toEqual(
      ids.slice(0, MAX_EQUIPPED)
    );
  });

  it.each([
    "2/spy/5",
    "1/Spy/5",
    "1/foo/5",
    "1/",
    "1/spy/",
    "1/spy/5-",
    "1/spy/5--7",
    "1/spy/0",
    "1/spy/05",
    "1/spy/12345678901",
    "1/spy/5.",
    "1/spy/5.45",
    "1/spy/5.p",
    "1/spy/5/7",
    "1/spy/5-x",
    "1/spy/1\u0662",
  ])("rejects %j", (payload) => {
    expect(decodeLoadout(payload)).toBeNull();
  });
});
