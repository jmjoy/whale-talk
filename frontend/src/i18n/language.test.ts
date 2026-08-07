import { describe, expect, it } from "vitest";

import { resolveLanguage, setSystemLocale } from "./index";

describe("resolveLanguage", () => {
  afterEach(() => setSystemLocale(null));

  it("uses the detected system locale for auto", () => {
    setSystemLocale("zh-CN");
    expect(resolveLanguage("auto")).toBe("zh-CN");

    setSystemLocale("zh_CN.UTF-8");
    expect(resolveLanguage("auto")).toBe("zh-CN");

    setSystemLocale("en-US");
    expect(resolveLanguage("auto")).toBe("en");
  });

  it("respects explicit language preferences", () => {
    setSystemLocale("zh-CN");
    expect(resolveLanguage("en")).toBe("en");
    expect(resolveLanguage("zh-CN")).toBe("zh-CN");
  });
});
