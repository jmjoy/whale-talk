import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { Markdown } from "./Markdown";

// react-i18next is only used by the nested CopyButton; the default i18n
// instance from src/i18n is initialised on import.
import "../i18n";

describe("Markdown", () => {
  it("highlights fenced code and labels the language", () => {
    const content = ["```ts", "const answer: number = 42;", "```"].join("\n");
    const { container } = render(<Markdown content={content} />);

    const code = container.querySelector("pre code");
    expect(code).not.toBeNull();
    expect(code?.className).toContain("hljs");
    expect(code?.className).toContain("language-ts");
    // highlight.js wraps tokens in spans, which is what our theme colours target.
    expect(container.querySelectorAll("pre code span.hljs-keyword").length).toBeGreaterThan(0);
    expect(container.querySelector(".code-block-header")?.textContent).toContain("ts");
  });

  it("wraps code blocks in a header with a copy button", () => {
    render(<Markdown content={"```\nplain text\n```"} />);
    expect(screen.getByRole("button")).toBeInTheDocument();
  });

  it("renders gfm tables and inline code", () => {
    const content = ["| a | b |", "| - | - |", "| 1 | 2 |", "", "inline `code` here"].join("\n");
    const { container } = render(<Markdown content={content} />);
    expect(container.querySelector("table")).not.toBeNull();
    expect(container.querySelectorAll("th")).toHaveLength(2);
    const inline = container.querySelector("p code");
    expect(inline?.textContent).toBe("code");
  });

  it("renders links as non-navigating spans", () => {
    const { container } = render(<Markdown content="[docs](https://example.com)" />);
    expect(container.querySelector("a")).toBeNull();
    expect(container.querySelector(".md-link")?.textContent).toBe("docs");
  });

  it("does not throw on an unterminated fence mid-stream", () => {
    expect(() => render(<Markdown content={"```rust\nfn main() {"} />)).not.toThrow();
  });
});
