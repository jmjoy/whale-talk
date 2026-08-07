import type { AppSettings, BackgroundPreset } from "../types";

/**
 * Built-in gradient presets. They are plain CSS gradients rather than image
 * files, so they cost nothing to ship and adapt to any window size.
 */
export const BACKGROUND_PRESET_GRADIENTS: Record<BackgroundPreset, string> = {
  none: "",
  aurora:
    "radial-gradient(120% 90% at 12% 8%, #6f8bff 0%, transparent 55%), " +
    "radial-gradient(110% 85% at 88% 15%, #55e0c8 0%, transparent 52%), " +
    "radial-gradient(120% 100% at 50% 100%, #9a6cff 0%, transparent 60%), " +
    "linear-gradient(160deg, #21306b 0%, #101736 100%)",
  dusk:
    "radial-gradient(110% 80% at 15% 12%, #ff9d6c 0%, transparent 55%), " +
    "radial-gradient(120% 90% at 85% 20%, #d76aa8 0%, transparent 55%), " +
    "linear-gradient(165deg, #5a2b57 0%, #24173a 100%)",
  ocean:
    "radial-gradient(120% 85% at 20% 10%, #3ba7d6 0%, transparent 55%), " +
    "radial-gradient(110% 90% at 80% 30%, #1c5ea8 0%, transparent 55%), " +
    "linear-gradient(170deg, #0f3b5c 0%, #071a2c 100%)",
  mono:
    "radial-gradient(120% 90% at 25% 10%, #9aa4b4 0%, transparent 58%), " +
    "linear-gradient(170deg, #4a5260 0%, #1e2430 100%)",
};

export interface BackgroundStyle {
  "--app-bg-image": string;
  "--app-bg-opacity": string;
  "--app-bg-blur": string;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

/**
 * Turns the persisted appearance settings into CSS custom properties for the
 * `.app-bg` layer. Presets are gradients, so they always cover the window;
 * there is no per-image fit to account for.
 */
export function buildBackgroundStyle(
  settings: Pick<AppSettings, "background_preset" | "background_opacity" | "background_blur">,
): BackgroundStyle {
  const preset = BACKGROUND_PRESET_GRADIENTS[settings.background_preset] ?? "";

  return {
    "--app-bg-image": preset || "none",
    "--app-bg-opacity": String(clamp(settings.background_opacity, 0, 100) / 100),
    "--app-bg-blur": `${clamp(settings.background_blur, 0, 40)}px`,
  };
}
