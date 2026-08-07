import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, Copy } from "lucide-react";

import { copyText } from "../lib/clipboard";

interface Props {
  text: string;
  /** Shows the "Copy" / "Copied" caption next to the icon. */
  withLabel?: boolean;
}

type State = "idle" | "copied" | "failed";

export function CopyButton({ text, withLabel = false }: Props) {
  const { t } = useTranslation();
  const [state, setState] = useState<State>("idle");
  const timer = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    [],
  );

  const flash = (next: State) => {
    setState(next);
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setState("idle"), 1800);
  };

  const handleClick = async () => {
    try {
      await copyText(text);
      flash("copied");
    } catch {
      flash("failed");
    }
  };

  const label =
    state === "copied"
      ? t("common.copied")
      : state === "failed"
        ? t("common.copyFailed")
        : t("common.copy");

  return (
    <button
      type="button"
      className={`icon-button ${state === "copied" ? "is-done" : ""}`}
      title={label}
      aria-label={label}
      onClick={() => void handleClick()}
    >
      {state === "copied" ? <Check size={14} /> : <Copy size={14} />}
      {withLabel ? <span>{label}</span> : null}
    </button>
  );
}
