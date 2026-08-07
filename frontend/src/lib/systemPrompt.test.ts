import { describe, expect, it } from "vitest";

import { renderSystemPrompt } from "./systemPrompt";

describe("renderSystemPrompt", () => {
  const fixedDate = new Date(2026, 7, 5); // 2026-08-05, month is 0-indexed

  it("returns an empty string for an empty template", () => {
    expect(renderSystemPrompt("", "deepseek-v4-flash", fixedDate)).toBe("");
  });

  it("substitutes $model and $date", () => {
    const result = renderSystemPrompt(
      "Model: $model, Date: $date.",
      "deepseek-v4-flash",
      fixedDate,
    );
    expect(result).toBe("Model: deepseek-v4-flash, Date: 2026-08-05.");
  });

  it("substitutes repeated placeholders", () => {
    const result = renderSystemPrompt("$model $model $date", "m1", fixedDate);
    expect(result).toBe("m1 m1 2026-08-05");
  });

  it("leaves text without placeholders unchanged", () => {
    const result = renderSystemPrompt("You are a helpful assistant.", "m1", fixedDate);
    expect(result).toBe("You are a helpful assistant.");
  });

  it("pads single-digit month and day", () => {
    const earlyDate = new Date(2026, 0, 9); // 2026-01-09
    const result = renderSystemPrompt("$date", "m1", earlyDate);
    expect(result).toBe("2026-01-09");
  });
});
