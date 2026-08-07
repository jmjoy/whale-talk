import { describe, expect, it } from "vitest";

import en from "./en.json";
import zhCN from "./zh-CN.json";

function flattenKeys(value: unknown, prefix = ""): string[] {
  if (value === null || typeof value !== "object") return [prefix];
  return Object.entries(value as Record<string, unknown>).flatMap(([key, child]) =>
    flattenKeys(child, prefix ? `${prefix}.${key}` : key),
  );
}

describe("i18n resources", () => {
  it("define the same keys in every language", () => {
    const enKeys = flattenKeys(en).sort();
    const zhKeys = flattenKeys(zhCN).sort();
    expect(zhKeys).toEqual(enKeys);
  });

  it("has no empty translations", () => {
    for (const [name, bundle] of [
      ["en", en],
      ["zh-CN", zhCN],
    ] as const) {
      const empty = Object.entries(bundle).flatMap(([section, values]) =>
        Object.entries(values as Record<string, string>)
          .filter(([, text]) => text.trim() === "")
          .map(([key]) => `${name}:${section}.${key}`),
      );
      expect(empty).toEqual([]);
    }
  });
});
