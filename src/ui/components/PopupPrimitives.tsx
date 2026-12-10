import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { Button } from "@ui-sdk/react/button";
import { CheckIcon, ChevronDownIcon } from "./Icons";

export interface SelectOptionItem {
  value: string;
  label: string;
}

function computeFloatingStyle(
  triggerEl: HTMLElement | null,
  align: "start" | "end",
  sideOffset: number,
  minWidth?: number,
): CSSProperties {
  if (!triggerEl || typeof window === "undefined") return {};
  const rect = triggerEl.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const width = Math.max(rect.width, minWidth ?? 192);
  const clampedW = Math.min(width, Math.max(160, vw - 24));
  const rawLeft = align === "end" ? rect.right - clampedW : rect.left;
  const left = Math.max(12, Math.min(rawLeft, vw - clampedW - 12));
  const spaceBelow = vh - rect.bottom - sideOffset - 12;
  const spaceAbove = rect.top - sideOffset - 12;
  const openAbove = spaceBelow < 160 && spaceAbove > spaceBelow;
  const maxHeight = Math.max(120, Math.min(352, openAbove ? spaceAbove : spaceBelow));
  const transformOrigin = `${openAbove ? "bottom" : "top"} ${align === "end" ? "right" : "left"}`;
  if (openAbove) {
    return {
      position: "fixed",
      left: `${Math.round(left)}px`,
      bottom: `${Math.round(vh - rect.top + sideOffset)}px`,
      minWidth: `${Math.round(rect.width)}px`,
      maxHeight: `${Math.round(maxHeight)}px`,
      transformOrigin,
      zIndex: 40,
    };
  }
  return {
    position: "fixed",
    left: `${Math.round(left)}px`,
    top: `${Math.round(rect.bottom + sideOffset)}px`,
    minWidth: `${Math.round(rect.width)}px`,
    maxHeight: `${Math.round(maxHeight)}px`,
    transformOrigin,
    zIndex: 40,
  };
}

function useFloatingDismiss(
  open: boolean,
  onClose: (restoreFocus: boolean) => void,
  triggerRef: RefObject<HTMLElement | null>,
  popupRef: RefObject<HTMLElement | null>,
  align: "start" | "end",
  sideOffset: number,
  minWidth?: number,
): CSSProperties {
  const [style, setStyle] = useState<CSSProperties>(() => ({
    position: "fixed",
    top: "-9999px",
    left: "-9999px",
    zIndex: 40,
  }));

  const updatePos = useCallback(() => {
    setStyle(computeFloatingStyle(triggerRef.current, align, sideOffset, minWidth));
  }, [triggerRef, align, sideOffset, minWidth]);

  useLayoutEffect(() => {
    if (!open) return;
    updatePos();
    const onResizeOrScroll = () => updatePos();
    window.addEventListener("resize", onResizeOrScroll, { passive: true });
    window.addEventListener("scroll", onResizeOrScroll, { passive: true, capture: true });
    return () => {
      window.removeEventListener("resize", onResizeOrScroll);
      window.removeEventListener("scroll", onResizeOrScroll, true);
    };
  }, [open, updatePos]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target) || popupRef.current?.contains(target)) return;
      onClose(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose(true);
      }
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open, onClose, triggerRef, popupRef]);

  return style;
}

export interface UiSelectProps {
  items: readonly SelectOptionItem[];
  value: string;
  onValueChange: (val: string) => void;
  ariaLabel: string;
  triggerClassName?: string;
  triggerPrefix?: string;
  align?: "start" | "end";
}

export function UiSelect({
  items,
  value,
  onValueChange,
  ariaLabel,
  triggerClassName = "hg-select-trigger",
  triggerPrefix,
  align = "start",
}: UiSelectProps) {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(() => Math.max(0, items.findIndex((i) => i.value === value)));
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const listId = useId();

  const close = useCallback((restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) triggerRef.current?.focus({ preventScroll: true });
  }, []);

  const posStyle = useFloatingDismiss(open, close, triggerRef, popupRef, align, 6);

  const selected = items.find((i) => i.value === value) ?? items[0];

  const selectIndex = (idx: number) => {
    const item = items[idx];
    if (!item) return;
    onValueChange(item.value);
    close(true);
  };

  useEffect(() => {
    if (open) {
      const idx = items.findIndex((i) => i.value === value);
      setActiveIndex(idx >= 0 ? idx : 0);
      popupRef.current?.focus({ preventScroll: true });
    }
  }, [open, items, value]);

  const handleTriggerKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      setOpen(true);
    }
  };

  const handleListKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (items.length === 0) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIndex((prev) => (prev + 1) % items.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIndex((prev) => (prev - 1 + items.length) % items.length);
    } else if (e.key === "Home") {
      e.preventDefault();
      setActiveIndex(0);
    } else if (e.key === "End") {
      e.preventDefault();
      setActiveIndex(items.length - 1);
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      selectIndex(activeIndex);
    } else if (e.key === "Tab") {
      triggerRef.current?.focus({ preventScroll: true });
      setOpen(false);
    }
  };

  const activeOptionId = open && items[activeIndex] ? `${listId}-opt-${activeIndex}` : undefined;

  return (
    <div className="hg-select-wrap">
      <Button
        ref={triggerRef}
        type="button"
        className={triggerClassName}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={handleTriggerKeyDown}
      >
        {triggerPrefix ? <span className="hg-trigger-prefix">{triggerPrefix}</span> : null}
        <span>{selected?.label ?? value}</span>
        <ChevronDownIcon />
      </Button>
      {open && typeof document !== "undefined" ? createPortal(
        <div
          ref={popupRef}
          id={listId}
          role="listbox"
          tabIndex={-1}
          aria-label={ariaLabel}
          aria-activedescendant={activeOptionId}
          className="hg-popup hg-popup-list"
          style={posStyle}
          onKeyDown={handleListKeyDown}
        >
          {items.map((item, idx) => {
            const isSelected = item.value === value;
            const isActive = idx === activeIndex;
            return (
              <div
                key={item.value}
                id={`${listId}-opt-${idx}`}
                role="option"
                aria-selected={isSelected}
                data-selected={isSelected ? "" : undefined}
                data-highlighted={isActive ? "" : undefined}
                className="hg-popup-item"
                onMouseEnter={() => setActiveIndex(idx)}
                onClick={() => selectIndex(idx)}
              >
                <span>{item.label}</span>
                {isSelected ? (
                  <span className="hg-item-check" aria-hidden="true">
                    <CheckIcon />
                  </span>
                ) : null}
              </div>
            );
          })}
        </div>,
        document.body,
      ) : null}
    </div>
  );
}

const TABBABLE_SELECTOR = [
  'button:not([disabled]):not([tabindex="-1"])',
  'a[href]:not([tabindex="-1"])',
  'input:not([disabled]):not([type="hidden"]):not([tabindex="-1"])',
  'select:not([disabled]):not([tabindex="-1"])',
  'textarea:not([disabled]):not([tabindex="-1"])',
  '[tabindex]:not([tabindex="-1"])',
].join(", ");

function getTabbables(container: HTMLElement): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>(TABBABLE_SELECTOR)].filter((el) => {
    if (el.tabIndex < 0) return false;
    if (el.hasAttribute("hidden") || el.closest("[hidden], [inert], [aria-hidden='true']")) return false;
    const style = window.getComputedStyle(el);
    return style.display !== "none" && style.visibility !== "hidden";
  });
}

export interface UiPopoverProps {
  triggerClassName: string;
  triggerAriaLabel?: string;
  triggerContent: ReactNode;
  contentClassName: string;
  title: string;
  description?: string;
  align?: "start" | "end";
  children: ReactNode;
}

export function UiPopover({
  triggerClassName,
  triggerAriaLabel,
  triggerContent,
  contentClassName,
  title,
  description,
  align = "end",
  children,
}: UiPopoverProps) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const descId = useId();

  const close = useCallback((restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) triggerRef.current?.focus({ preventScroll: true });
  }, []);

  const posStyle = useFloatingDismiss(open, close, triggerRef, popupRef, align, 6, 260);

  useEffect(() => {
    if (!open) return;
    const panel = popupRef.current;
    if (!panel) return;
    const firstFocusable = getTabbables(panel)[0];
    (firstFocusable ?? panel).focus({ preventScroll: true });
  }, [open]);

  const handleDialogKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Tab") return;
    const panel = popupRef.current;
    if (!panel) return;
    const focusables = getTabbables(panel);
    const first = focusables[0] ?? panel;
    const last = focusables[focusables.length - 1] ?? panel;
    const active = document.activeElement;
    if ((e.shiftKey && (active === first || active === panel)) || (!e.shiftKey && (active === last || active === panel))) {
      triggerRef.current?.focus({ preventScroll: true });
      setOpen(false);
    }
  };

  return (
    <div className="hg-popover-wrap">
      <Button
        ref={triggerRef}
        type="button"
        className={triggerClassName}
        aria-label={triggerAriaLabel}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? `${titleId}-panel` : undefined}
        onClick={() => setOpen((o) => !o)}
      >
        {triggerContent}
      </Button>
      {open && typeof document !== "undefined" ? createPortal(
        <div
          ref={popupRef}
          id={`${titleId}-panel`}
          role="dialog"
          tabIndex={-1}
          aria-labelledby={titleId}
          aria-describedby={description ? descId : undefined}
          className={contentClassName}
          style={posStyle}
          onKeyDown={handleDialogKeyDown}
        >
          <h2 id={titleId} className="hg-popup-title">{title}</h2>
          {description ? <p id={descId} className="hg-popup-desc">{description}</p> : null}
          {children}
        </div>,
        document.body,
      ) : null}
    </div>
  );
}

export { useFloatingDismiss };
