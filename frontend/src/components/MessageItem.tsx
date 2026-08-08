import { memo, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Brain, ChevronDown, CircleStop } from "lucide-react";

import { formatMessageTime } from "../lib/time";
import type { ChatMessage, CollapseReasoningMode } from "../types";
import { CopyButton } from "./CopyButton";
import { Markdown } from "./Markdown";

interface Props {
  message: ChatMessage;
  collapseReasoning: CollapseReasoningMode;
  highlighted: boolean;
  stopped?: boolean;
}

/** Whether a message's reasoning block should start expanded, given the mode. */
function initialExpanded(mode: CollapseReasoningMode, streaming: boolean): boolean {
  if (mode === "always_collapsed") return false;
  if (mode === "always_expanded") return true;
  // collapsed_after_done: expanded while streaming, collapsed once loaded
  // already-completed history starts collapsed too.
  return streaming;
}

export const MessageItem = memo(function MessageItem({
  message,
  collapseReasoning,
  highlighted,
  stopped = false,
}: Props) {
  const { t, i18n } = useTranslation();
  const streaming = message.status === "streaming";
  const [reasoningExpanded, setReasoningExpanded] = useState(() =>
    initialExpanded(collapseReasoning, streaming),
  );
  const wasStreaming = useRef(streaming);

  // The moment a message finishes streaming, force the expanded state to
  // match the mode, overriding whatever the user toggled mid-stream.
  useEffect(() => {
    if (wasStreaming.current && !streaming) {
      setReasoningExpanded(collapseReasoning === "always_expanded");
    }
    wasStreaming.current = streaming;
  }, [streaming, collapseReasoning]);

  // When the global mode changes (e.g. in Settings) while this message is not
  // streaming, re-align it immediately instead of waiting for the next
  // streaming cycle.
  useEffect(() => {
    if (streaming) return;
    if (collapseReasoning === "always_collapsed") setReasoningExpanded(false);
    else if (collapseReasoning === "always_expanded") setReasoningExpanded(true);
    // collapsed_after_done: leave the user's manual choice alone once done.
  }, [collapseReasoning, streaming]);

  const className = [
    "message",
    message.role,
    streaming ? "streaming" : "",
    message.status === "error" ? "error" : "",
    highlighted ? "highlighted" : "",
  ]
    .filter(Boolean)
    .join(" ");

  const timestamp = formatMessageTime(message.created_at, i18n.language);

  return (
    <div id={`msg-${message.id}`} className={className}>
      {message.role === "assistant" && message.reasoning ? (
        <details
          className="reasoning"
          open={reasoningExpanded}
          onToggle={(event) => setReasoningExpanded(event.currentTarget.open)}
        >
          <summary>
            <Brain size={14} />
            <span>{t("chat.thinking")}</span>
            <ChevronDown className="reasoning-chevron" size={14} />
          </summary>
          <div className="reasoning-content">{message.reasoning}</div>
        </details>
      ) : null}

      {/* While the reply is still streaming and no text has arrived yet, the
          reply panel stays hidden and a typing indicator shows instead. */
      !(streaming && !message.content) ? (
        <div className="message-body">
          {message.role === "user" ? (
            <div className="user-text">{message.content}</div>
          ) : (
            <Markdown content={message.content} />
          )}
          {stopped ? (
            <div className="message-stopped">
              <CircleStop size={13} />
              <span>{t("chat.stopped")}</span>
            </div>
          ) : null}
          {message.status === "error" && message.error ? (
            <div className="message-error">
              {t("chat.errorPrefix")}: {message.error}
            </div>
          ) : null}
        </div>
      ) : null}

      {streaming && !message.content && !stopped ? (
        <div className="typing-indicator" aria-label={t("chat.thinking")}>
          <span className="typing-dot" />
          <span className="typing-dot" />
          <span className="typing-dot" />
        </div>
      ) : null}

      {streaming ? null : (
        <div className="message-meta">
          {timestamp ? <span>{timestamp}</span> : null}
          <div className="message-actions">
            {message.content ? <CopyButton text={message.content} /> : null}
          </div>
        </div>
      )}
    </div>
  );
});
