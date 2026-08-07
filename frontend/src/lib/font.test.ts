import { afterEach, describe, expect, it } from "vitest";

import { applyFont } from "./font";

afterEach(() => {
  document.documentElement.style.removeProperty("--font-sans");
  document.documentElement.style.removeProperty("--font-scale-factor");
});

describe("applyFont", () => {
  it("sets a custom font family", () => {
    applyFont('"Fira Code", monospace', 100);
    expect(document.documentElement.style.getPropertyValue("--font-sans")).toBe(
      '"Fira Code", monospace',
    );
  });

  it("clears the override for an empty family", () => {
    applyFont('"Fira Code", monospace', 100);
    applyFont("", 100);
    expect(document.documentElement.style.getPropertyValue("--font-sans")).toBe("");
  });

  it("clears the override for a whitespace-only family", () => {
    applyFont("   ", 100);
    expect(document.documentElement.style.getPropertyValue("--font-sans")).toBe("");
  });

  it("converts the percentage scale to a unitless factor", () => {
    applyFont("", 125);
    expect(document.documentElement.style.getPropertyValue("--font-scale-factor")).toBe("1.25");
  });

  it("falls back to a factor of 1 for invalid scale input", () => {
    applyFont("", 0);
    expect(document.documentElement.style.getPropertyValue("--font-scale-factor")).toBe("1");
    applyFont("", Number.NaN);
    expect(document.documentElement.style.getPropertyValue("--font-scale-factor")).toBe("1");
    applyFont("", -10);
    expect(document.documentElement.style.getPropertyValue("--font-scale-factor")).toBe("1");
  });
});
