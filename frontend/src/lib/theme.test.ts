import { describe, expect, it } from "vitest";

import { applyTheme, resolveTheme, systemPrefersDark } from "./theme";

describe("resolveTheme", () => {
  it("honours explicit light regardless of system state", () => {
    expect(resolveTheme("light", true)).toBe("light");
    expect(resolveTheme("light", false)).toBe("light");
  });

  it("honours explicit dark regardless of system state", () => {
    expect(resolveTheme("dark", true)).toBe("dark");
    expect(resolveTheme("dark", false)).toBe("dark");
  });

  it("follows the system state for the system preference", () => {
    expect(resolveTheme("system", true)).toBe("dark");
    expect(resolveTheme("system", false)).toBe("light");
  });

  it("treats unknown preferences as system", () => {
    expect(resolveTheme("", true)).toBe("dark");
    expect(resolveTheme("solarized", false)).toBe("light");
  });
});

describe("systemPrefersDark", () => {
  it("returns false when matchMedia is unavailable", () => {
    const original = window.matchMedia;
    // @ts-expect-error deliberately removing the API to emulate old webviews
    delete window.matchMedia;
    expect(systemPrefersDark()).toBe(false);
    window.matchMedia = original;
  });

  it("reports the media query result", () => {
    const original = window.matchMedia;
    window.matchMedia = ((query: string) =>
      ({
        matches: query.includes("dark"),
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
        onchange: null,
      }) as unknown as MediaQueryList) as typeof window.matchMedia;
    expect(systemPrefersDark()).toBe(true);
    window.matchMedia = original;
  });
});

describe("applyTheme", () => {
  it("writes the theme onto the document root", () => {
    applyTheme("dark");
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(document.documentElement.style.colorScheme).toBe("dark");
    applyTheme("light");
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(document.documentElement.style.colorScheme).toBe("light");
  });
});
