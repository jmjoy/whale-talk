import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown } from "lucide-react";

export interface SelectOption<T extends string> {
  value: T;
  label: string;
}

interface SelectProps<T extends string> {
  value: T;
  options: readonly SelectOption<T>[];
  onChange: (value: T) => void;
  ariaLabel?: string;
  disabled?: boolean;
}

interface MenuPosition {
  left: number;
  width: number;
  top: number | null;
  bottom: number | null;
}

const MENU_GAP = 4;
const MENU_ROW_ESTIMATE = 34;

export function Select<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
  disabled = false,
}: SelectProps<T>) {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [menuPosition, setMenuPosition] = useState<MenuPosition | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLUListElement>(null);

  const selectedIndex = Math.max(
    0,
    options.findIndex((option) => option.value === value),
  );
  const selected = options[selectedIndex];

  const closeMenu = useCallback(() => {
    setOpen(false);
    setMenuPosition(null);
  }, []);

  const openMenu = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger || options.length === 0) return;
    const rect = trigger.getBoundingClientRect();
    const estimatedHeight = Math.min(options.length, 8) * MENU_ROW_ESTIMATE + 8;
    const openUp =
      rect.bottom + MENU_GAP + estimatedHeight > window.innerHeight &&
      rect.top > estimatedHeight + MENU_GAP;
    setMenuPosition({
      left: rect.left,
      width: Math.max(rect.width, 180),
      top: openUp ? null : rect.bottom + MENU_GAP,
      bottom: openUp ? window.innerHeight - rect.top + MENU_GAP : null,
    });
    setActiveIndex(selectedIndex);
    setOpen(true);
  }, [options.length, selectedIndex]);

  const select = useCallback(
    (next: T) => {
      onChange(next);
      closeMenu();
      triggerRef.current?.focus();
    },
    [onChange, closeMenu],
  );

  // Close on outside pointer press, Escape, scroll, resize or window blur.
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent | TouchEvent) => {
      const target = event.target as Node;
      if (rootRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      closeMenu();
    };
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") closeMenu();
    };
    const onScroll = () => closeMenu();
    document.addEventListener("mousedown", onPointerDown, true);
    document.addEventListener("touchstart", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", closeMenu);
    window.addEventListener("blur", closeMenu);
    return () => {
      document.removeEventListener("mousedown", onPointerDown, true);
      document.removeEventListener("touchstart", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", closeMenu);
      window.removeEventListener("blur", closeMenu);
    };
  }, [open, closeMenu]);

  // Move keyboard focus into the menu and keep the active option visible.
  useEffect(() => {
    if (!open) return;
    menuRef.current?.focus();
    const active = menuRef.current?.children[activeIndex] as HTMLElement | undefined;
    try {
      active?.scrollIntoView({ block: "nearest" });
    } catch {
      // Scrolling the active option into view is a nicety; some webviews and
      // test environments don't implement it.
    }
  }, [open, activeIndex]);

  const handleTriggerKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    switch (event.key) {
      case "ArrowDown":
      case "ArrowUp":
      case "Enter":
      case " ":
        event.preventDefault();
        openMenu();
        break;
      case "Escape":
        closeMenu();
        break;
    }
  };

  const handleMenuKeyDown = (event: KeyboardEvent<HTMLUListElement>) => {
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        setActiveIndex((index) => (index + 1) % options.length);
        break;
      case "ArrowUp":
        event.preventDefault();
        setActiveIndex((index) => (index - 1 + options.length) % options.length);
        break;
      case "Home":
        event.preventDefault();
        setActiveIndex(0);
        break;
      case "End":
        event.preventDefault();
        setActiveIndex(options.length - 1);
        break;
      case "Enter":
      case " ":
        event.preventDefault();
        select(options[activeIndex].value);
        break;
      case "Escape":
      case "Tab":
        event.preventDefault();
        closeMenu();
        triggerRef.current?.focus();
        break;
    }
  };

  return (
    <div className={`select-wrap ${open ? "is-open" : ""}`} ref={rootRef}>
      <button
        type="button"
        ref={triggerRef}
        className="select-trigger"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        disabled={disabled}
        onClick={() => (open ? closeMenu() : openMenu())}
        onKeyDown={handleTriggerKeyDown}
      >
        <span className="select-value">{selected?.label ?? value}</span>
        <ChevronDown size={14} aria-hidden className="select-chevron" />
      </button>
      {open && menuPosition
        ? createPortal(
            <ul
              ref={menuRef}
              role="listbox"
              tabIndex={-1}
              className="select-menu"
              style={{
                left: menuPosition.left,
                width: menuPosition.width,
                top: menuPosition.top ?? undefined,
                bottom: menuPosition.bottom ?? undefined,
              }}
              onKeyDown={handleMenuKeyDown}
            >
              {options.map((option, index) => (
                <li
                  key={option.value}
                  role="option"
                  aria-selected={option.value === value}
                  data-index={index}
                  className={[
                    "select-option",
                    option.value === value ? "is-selected" : "",
                    index === activeIndex ? "is-active" : "",
                  ]
                    .filter(Boolean)
                    .join(" ")}
                  onMouseEnter={() => setActiveIndex(index)}
                  onClick={() => select(option.value)}
                >
                  <Check size={14} aria-hidden className="select-check" />
                  <span>{option.label}</span>
                </li>
              ))}
            </ul>,
            document.body,
          )
        : null}
    </div>
  );
}
