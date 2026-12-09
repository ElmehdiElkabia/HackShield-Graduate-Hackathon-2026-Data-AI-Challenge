import { AlertTriangle, Inbox, type LucideIcon } from "lucide-react";

export function EmptyState({
  icon: Icon = Inbox,
  title,
  children,
  action,
  compact = false,
}: {
  icon?: LucideIcon;
  title: string;
  children?: React.ReactNode;
  action?: React.ReactNode;
  compact?: boolean;
}) {
  return (
    <div className={"vc-emptystate" + (compact ? " is-compact" : "")}>
      <i aria-hidden>
        <Icon size={compact ? 18 : 22} strokeWidth={1.7} />
      </i>
      <b>{title}</b>
      {children && <p>{children}</p>}
      {action}
    </div>
  );
}

export function ErrorState({ message, action }: { message: string; action?: React.ReactNode }) {
  return (
    <div className="vc-errorstate" role="alert">
      <AlertTriangle size={18} aria-hidden />
      <div>
        <b>Unable to load this view</b>
        <p>{message}</p>
      </div>
      {action}
    </div>
  );
}

/** Content-shaped loading placeholder. */
export function Skeleton({ rows = 6, header = true }: { rows?: number; header?: boolean }) {
  return (
    <div className="vc-skeleton" aria-busy="true" aria-label="Loading">
      {header && <span className="is-title" />}
      <div className="vc-card">
        {Array.from({ length: rows }, (_, i) => (
          <span key={i} style={{ width: 60 + ((i * 17) % 35) + "%" }} />
        ))}
      </div>
    </div>
  );
}

/** Inline notice distinguishing fixtures, session-only actions and unavailable data. */
export function Notice({
  tone = "neutral",
  icon: Icon,
  children,
}: {
  tone?: "neutral" | "warning" | "accent" | "risk";
  icon?: LucideIcon;
  children: React.ReactNode;
}) {
  return (
    <div className={"vc-notice is-" + tone} role="note">
      {Icon && <Icon size={16} aria-hidden />}
      <div>{children}</div>
    </div>
  );
}
