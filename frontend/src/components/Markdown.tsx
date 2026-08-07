import { memo, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import rehypeHighlight from "rehype-highlight";
import remarkGfm from "remark-gfm";

import { CopyButton } from "./CopyButton";

/** Reads the fenced-code language from the `language-xxx` class hljs adds. */
function languageFromClass(className: unknown): string {
  if (typeof className !== "string") return "";
  const match = /language-([\w+-]+)/.exec(className);
  return match ? match[1] : "";
}

/** Collects the plain text of a rendered node tree, for the copy button. */
function nodeText(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(nodeText).join("");
  if (typeof node === "object" && "props" in node) {
    const props = (node as { props?: { children?: ReactNode } }).props;
    return nodeText(props?.children);
  }
  return "";
}

export const Markdown = memo(function Markdown({ content }: { content: string }) {
  return (
    <div className="markdown">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        // `ignoreMissing` keeps unknown languages from throwing mid-stream,
        // when a fence may still be incomplete.
        rehypePlugins={[[rehypeHighlight, { ignoreMissing: true, detect: true }]]}
        components={{
          a: ({ href, children }) => (
            <span className="md-link" title={href}>
              {children}
            </span>
          ),
          pre: ({ children }) => {
            const code = Array.isArray(children) ? children[0] : children;
            const props =
              code && typeof code === "object" && "props" in code
                ? (code as { props: { className?: string; children?: ReactNode } }).props
                : undefined;
            const language = languageFromClass(props?.className);
            return (
              <div className="code-block">
                <div className="code-block-header">
                  <span>{language || "text"}</span>
                  <CopyButton text={nodeText(children)} />
                </div>
                <pre>{children}</pre>
              </div>
            );
          },
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
});
