import { describe, expect, it } from "vitest";

import type { AppSettings } from "../types";
import { BACKGROUND_PRESET_GRADIENTS, buildBackgroundStyle } from "./background";

type AppearanceSettings = Pick<AppSettings, "background_preset" | "background_opacity" | "background_blur">;

const base: AppearanceSettings = {
  background_preset: "aurora",
  background_opacity: 35,
  background_blur: 12,
};

describe("buildBackgroundStyle", () => {
  it("uses the preset gradient", () => {
    const style = buildBackgroundStyle(base);
    expect(style["--app-bg-image"]).toBe(BACKGROUND_PRESET_GRADIENTS.aurora);
    expect(style["--app-bg-opacity"]).toBe("0.35");
    expect(style["--app-bg-blur"]).toBe("12px");
  });

  it("renders no image for the none preset", () => {
    const style = buildBackgroundStyle({ ...base, background_preset: "none" });
    expect(style["--app-bg-image"]).toBe("none");
  });

  it("clamps the extremes of opacity and blur", () => {
    const low = buildBackgroundStyle({ ...base, background_opacity: -20, background_blur: -5 });
    expect(low["--app-bg-opacity"]).toBe("0");
    expect(low["--app-bg-blur"]).toBe("0px");

    const high = buildBackgroundStyle({
      ...base,
      background_opacity: 250,
      background_blur: 999,
    });
    expect(high["--app-bg-opacity"]).toBe("1");
    expect(high["--app-bg-blur"]).toBe("40px");
  });

  it("falls back to zero opacity for non-numeric input", () => {
    const style = buildBackgroundStyle({
      ...base,
      background_opacity: Number.NaN,
      background_blur: Number.NaN,
    });
    expect(style["--app-bg-opacity"]).toBe("0");
    expect(style["--app-bg-blur"]).toBe("0px");
  });
});
