"use client";
import { useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowRight,
  ChevronDown,
  Info,
  MoreVertical,
  type LucideIcon,
} from "lucide-react";

export type Tone = "success" | "accent" | "primary" | "warning" | "risk" | "neutral";

/** Small "i" affordance next to a metric title; the explanation is exposed as a tooltip and to assistive tech. */
export function InfoHint({ text }: { text: string }) {
  return (
    <span className="vc-hint" tabIndex={0} role="note" aria-label={text} title={text}>
      <Info size={15} strokeWidth={1.8} aria-hidden />
    </span>
  );
}

export function TextLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <Link className="vc-link" href={href}>
      {children}
      <ArrowRight size={16} strokeWidth={1.9} aria-hidden />
    </Link>
  );
}

/** Card surface with the reference's title row: title, optional count/hint/status, trailing link. */
export function Panel({
  title,
  count,
  hint,
  status,
  action,
  className,
  children,
}: {
  title: string;
  count?: number;
  hint?: string;
  status?: React.ReactNode;
  action?: React.ReactNode;
  className?: string;
  children: React.ReactNode;
}) {
  const id = useId();
  return (
    <section className={"vc-panel " + (className ?? "")} aria-labelledby={id}>
      <header className="vc-panel-head">
        <h2 id={id}>{title}</h2>
        {count != null && (
          <span className="vc-count" aria-label={count + " items"}>
            {count}
          </span>
        )}
        {hint && <InfoHint text={hint} />}
        {status}
        {action && <div className="vc-panel-action">{action}</div>}
      </header>
      {children}
    </section>
  );
}

/** Native select dressed as the reference's header dropdowns (keeps keyboard + screen-reader behaviour). */
export function SelectControl({
  icon: Icon,
  label,
  value,
  onChange,
  options,
}: {
  icon: LucideIcon;
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: readonly (readonly [string, string])[];
}) {
  return (
    <label className="vc-select">
      <Icon size={20} strokeWidth={1.7} aria-hidden />
      <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map(([v, name]) => (
          <option key={v} value={v}>
            {name}
          </option>
        ))}
      </select>
      <ChevronDown size={18} strokeWidth={1.8} aria-hidden />
    </label>
  );
}

export function IconTile({ icon: Icon, tone, size = "md" }: { icon: LucideIcon; tone: Tone; size?: "md" | "lg" }) {
  return (
    <i className={`vc-tile tone-${tone} vc-tile-${size}`} aria-hidden>
      <Icon size={size === "lg" ? 24 : 20} strokeWidth={1.8} />
    </i>
  );
}

export function initials(name: string) {
  return name
    .split(/[\s._-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]!.toUpperCase())
    .join("");
}

/** Open/close state for a popover that dismisses on outside click and Escape. */
export function useDisclosure() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !ref.current?.contains(e.target as Node))
        setOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);
  return { open, setOpen, ref };
}

/** Overflow menu for a table row. Closes on outside click and Escape; items are real links. */
export function RowMenu({ label, items }: { label: string; items: { href: string; name: string }[] }) {
  const { open, setOpen, ref } = useDisclosure();
  return (
    <div className="vc-menu" ref={ref}>
      <button
        type="button"
        className="vc-iconbtn"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <MoreVertical size={18} aria-hidden />
      </button>
      {open && (
        <div role="menu">
          {items.map((i) => (
            <Link role="menuitem" key={i.href} href={i.href} onClick={() => setOpen(false)}>
              {i.name}
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
