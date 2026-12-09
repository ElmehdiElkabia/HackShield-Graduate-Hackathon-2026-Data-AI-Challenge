import Link from "next/link";
import { ChevronRight } from "lucide-react";

export type Crumb = { label: string; href?: string };

export function Breadcrumbs({ items }: { items: Crumb[] }) {
  return (
    <nav aria-label="Breadcrumb" className="vc-crumbs">
      <ol>
        {items.map((c, i) => (
          <li key={i}>
            {c.href && i < items.length - 1 ? <Link href={c.href}>{c.label}</Link> : <span aria-current={i === items.length - 1 ? "page" : undefined}>{c.label}</span>}
            {i < items.length - 1 && <ChevronRight size={13} aria-hidden />}
          </li>
        ))}
      </ol>
    </nav>
  );
}

/** Standard page header: breadcrumbs, title (with optional inline badges), description, meta row and actions. */
export function PageHeader({
  crumbs,
  title,
  badges,
  sub,
  meta,
  actions,
}: {
  crumbs?: Crumb[];
  title: React.ReactNode;
  badges?: React.ReactNode;
  sub?: React.ReactNode;
  meta?: React.ReactNode;
  actions?: React.ReactNode;
}) {
  return (
    <header className="vc-pagehead">
      <div className="vc-pagehead-main">
        {crumbs && <Breadcrumbs items={crumbs} />}
        <div className="vc-pagehead-title">
          <h1>{title}</h1>
          {badges}
        </div>
        {sub && <p>{sub}</p>}
        {meta && <div className="vc-pagehead-meta">{meta}</div>}
      </div>
      {actions && <div className="vc-pagehead-actions">{actions}</div>}
    </header>
  );
}

/** Small heading row inside a card or column. */
export function SectionHeader({
  title,
  count,
  aside,
  id,
}: {
  title: string;
  count?: number;
  aside?: React.ReactNode;
  id?: string;
}) {
  return (
    <div className="vc-sectionhead">
      <h2 id={id}>
        {title}
        {count != null && <span className="vc-tally">{count}</span>}
      </h2>
      {aside}
    </div>
  );
}

/** Compact definition list (label / value rows). */
export function KeyValues({ items, columns = 1 }: { items: [string, React.ReactNode][]; columns?: 1 | 2 }) {
  return (
    <dl className={"vc-kv" + (columns === 2 ? " vc-kv-2" : "")}>
      {items.map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}
