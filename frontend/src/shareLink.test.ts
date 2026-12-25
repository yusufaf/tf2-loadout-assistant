import { describe, expect, it } from "vitest";
import { CLASSES } from "./classes";
import {
  decodeLoadout,
  encodeLoadout,
  imageFilename,
  imageItems,
  imagePath,
} from "./shareLink";
import { MAX_EQUIPPED } from "./conflicts";
import type { Cosmetic } from "./api";

// encodeLoadout only reads `defindex`.
const items = (ids: number[]) => ids.map((defindex) => ({ defindex }) as Cosmetic);

// What encodeLoadout wrote before the path grammar, for raw JSON text.
const rawLegacy = (json: string) =>
  btoa(json).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

const legacyPayload = (cls: string, ids: number[]) => rawLegacy(JSON.stringify({ c: cls, d: ids }));

describe("encodeLoadout", () => {
  it("writes a readable path", () => {
    expect(encodeLoadout("Spy", items([5, 7]))).toBe("1/spy/5-7");
    expect(encodeLoadout("Spy", [])).toBe("1/spy");
  });

  it.each(CLASSES)("round-trips %s", (cls) => {
    expect(decodeLoadout(encodeLoadout(cls, items([5, 7])))).toEqual({
      cls,
      defindexes: [5, 7],
    });
  });

  it("gives an unknown class a link that reads as broken, not as another path", () => {
    // A saved loadout's class can be any string.
    expect(decodeLoadout(encodeLoadout("x".repeat(500), items([1])))).toBeNull();
    const odd = encodeLoadout("a/b?c#d", items([1]));
    expect(odd).toBe("1/a%2Fb%3Fc%23d/1");
    expect(decodeLoadout(odd)).toBeNull();
  });
});

describe("loadout image", () => {
  it("points at the server-drawn picture of the same payload", () => {
    expect(imagePath("Spy", items([5, 7]))).toBe("/og/b/1/spy/5-7.png");
  });

  it("draws only the items the class can wear", () => {
    const fedora = { defindex: 1, used_by_classes: ["Spy"] } as Cosmetic;
    const allClass = { defindex: 2, used_by_classes: [...CLASSES] } as Cosmetic;
    const pyroHat = { defindex: 3, used_by_classes: ["Pyro"] } as Cosmetic;
    expect(imageItems("Spy", [fedora, allClass, pyroHat])).toEqual([fedora, allClass]);
    expect(imageItems("Pyro", [fedora])).toEqual([]);
  });

  it("names the download after the class", () => {
    expect(imageFilename("Heavy")).toBe("heavy-loadout.png");
  });
});

describe("decodeLoadout legacy base64 payloads", () => {
  it("still opens a link shared before the path grammar", () => {
    expect(decodeLoadout("eyJjIjoiU3B5IiwiZCI6WzUsN119")).toEqual({
      cls: "Spy",
      defindexes: [5, 7],
    });
  });

  it("de-duplicates and caps the bench so a crafted link can't flood the API", () => {
    const ids = [1, 1, ...Array.from({ length: 30 }, (_, i) => i + 2)];
    const decoded = decodeLoadout(legacyPayload("Spy", ids));
    expect(decoded?.defindexes).toHaveLength(MAX_EQUIPPED);
    expect(decoded?.defindexes.slice(0, 2)).toEqual([1, 2]);
  });

  it("rejects an unknown class, which would otherwise ride into every chat prompt", () => {
    expect(decodeLoadout(legacyPayload("x".repeat(500), [1]))).toBeNull();
  });

  it("drops non-integer, negative and oversized ids", () => {
    const param = legacyPayload("Spy", [1.5, -3, 0, 1e300, 7]);
    expect(decodeLoadout(param)?.defindexes).toEqual([7]);
  });

  it("rejects garbage", () => {
    expect(decodeLoadout("not-base64!!")).toBeNull();
  });

  // Shared extra cases: also in tests/test_share_link.py.
  it.each([
    '{"c":[],"d":[5]}',
    '{"c":"spy","d":[5]}',
    '{"c":"Spy","d":5}',
    "null",
    '{"c":"Spy","d":[NaN,5]}',
  ])("rejects the malformed payload %s", (json) => {
    expect(decodeLoadout(rawLegacy(json))).toBeNull();
  });

  it("keeps only safe positive integers", () => {
    const json = '{"c":"Spy","d":["5",true,1.5,5.0,1e2,[7],null,9]}';
    expect(decodeLoadout(rawLegacy(json))).toEqual({ cls: "Spy", defindexes: [5, 100, 9] });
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
