"use client";
import { ChevronDown, Search, X } from "lucide-react";

export function Toolbar({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <div className={"vc-toolbar " + (className ?? "")} role="group" aria-label="Filters">
      {children}
    </div>
  );
}

export function SearchField({
  value,
  onChange,
  placeholder,
  label,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
  label: string;
}) {
  return (
    <label className="vc-search">
      <Search size={16} aria-hidden />
      <input type="search" aria-label={label} placeholder={placeholder} value={value} onChange={(e) => onChange(e.target.value)} />
      {value && (
        <button type="button" aria-label="Clear search" onClick={() => onChange("")}>
          <X size={14} />
        </button>
      )}
    </label>
  );
}

/** Compact filter dropdown: native select with the filter name as a prefix. */
export function FilterSelect({
  label,
  value,
  onChange,
  options,
  stacked = false,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: readonly (readonly [string, string])[];
  /** Label above a full-width control, for narrow panels such as the review queues. */
  stacked?: boolean;
}) {
  const active = value !== options[0]?.[0];
  return (
    <label className={"vc-filter" + (stacked ? " is-stacked" : "") + (active ? " is-active" : "")}>
      <span>{label}</span>
      <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} title={options.find(([v]) => v === value)?.[1]}>
        {options.map(([v, n]) => (
          <option key={v} value={v}>
            {n}
          </option>
        ))}
      </select>
      <ChevronDown size={14} aria-hidden />
    </label>
  );
}

/** Underlined view tabs with counts (filter scopes, detail sections). */
export function Tabs<T extends string>({
  items,
  value,
  onChange,
  label,
  variant = "line",
}: {
  items: readonly { value: T; label: string; count?: number; disabled?: boolean }[];
  value: T;
  onChange: (v: T) => void;
  label: string;
  variant?: "line" | "segment";
}) {
  return (
    <div className={"vc-tabs vc-tabs-" + variant} role="tablist" aria-label={label}>
      {items.map((t) => (
        <button
          key={t.value}
          type="button"
          role="tab"
          aria-selected={t.value === value}
          disabled={t.disabled}
          tabIndex={t.value === value ? 0 : -1}
          onClick={() => onChange(t.value)}
          onKeyDown={(e) => {
            if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
            const enabled = items.filter((i) => !i.disabled);
            const at = enabled.findIndex((i) => i.value === value);
            const next = enabled[(at + (e.key === "ArrowRight" ? 1 : enabled.length - 1)) % enabled.length];
            onChange(next.value);
            const buttons = e.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>("[role=tab]");
            buttons?.[items.indexOf(next)]?.focus();
          }}
        >
          {t.label}
          {t.count != null && <span className="vc-tally">{t.count}</span>}
        </button>
      ))}
    </div>
  );
}

export function Chip({
  active,
  onClick,
  children,
  disabled,
  count,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
  disabled?: boolean;
  count?: number;
}) {
  return (
    <button type="button" className="vc-chip" aria-pressed={active} disabled={disabled} onClick={onClick}>
      {children}
      {count != null && <span>{count}</span>}
    </button>
  );
}

export function Pager({
  page,
  size,
  total,
  onPage,
  noun,
}: {
  page: number;
  size: number;
  total: number;
  onPage: (p: number) => void;
  noun: string;
}) {
  const from = total ? page * size + 1 : 0,
    to = Math.min(total, (page + 1) * size);
  return (
    <div className="vc-pager">
      <span>
        {total ? `Showing ${from}–${to} of ${total} ${noun}` : `No ${noun}`}
      </span>
      <div>
        <button type="button" className="vc-btn vc-btn-ghost" disabled={!page} onClick={() => onPage(page - 1)}>
          Previous
        </button>
        <button type="button" className="vc-btn vc-btn-ghost" disabled={to >= total} onClick={() => onPage(page + 1)}>
          Next
        </button>
      </div>
    </div>
  );
}
