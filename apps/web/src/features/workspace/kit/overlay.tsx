"use client";
import { useEffect, useId, useRef } from "react";
import { X } from "lucide-react";

/**
 * Native <dialog> wrapper: showModal() gives focus containment, Escape handling and an inert
 * background without extra dependencies. Focus returns to the opener when it closes.
 */
function useModal(open: boolean, onClose: () => void) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      const opener = document.activeElement as HTMLElement | null;
      d.showModal();
      return () => opener?.focus?.();
    }
    if (!open && d.open) d.close();
  }, [open]);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    const cancel = (e: Event) => {
      e.preventDefault();
      onClose();
    };
    d.addEventListener("cancel", cancel);
    return () => d.removeEventListener("cancel", cancel);
  }, [onClose]);
  return ref;
}

/** Right-hand detail drawer for quick previews and inspectors. */
export function Drawer({
  open,
  onClose,
  title,
  eyebrow,
  children,
  footer,
}: {
  open: boolean;
  onClose: () => void;
  title: React.ReactNode;
  eyebrow?: React.ReactNode;
  children: React.ReactNode;
  footer?: React.ReactNode;
}) {
  const ref = useModal(open, onClose),
    id = useId();
  return (
    <dialog
      ref={ref}
      className="vc-drawer"
      aria-labelledby={id}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      {open && (
        <div className="vc-drawer-panel">
          <header>
            <div>
              {eyebrow && <small>{eyebrow}</small>}
              <h2 id={id}>{title}</h2>
            </div>
            <button type="button" className="vc-iconbtn" aria-label="Close" onClick={onClose}>
              <X size={18} />
            </button>
          </header>
          <div className="vc-drawer-body">{children}</div>
          {footer && <footer>{footer}</footer>}
        </div>
      )}
    </dialog>
  );
}

/** Confirmation step for consequential actions. */
export function ConfirmDialog({
  open,
  title,
  children,
  confirmLabel,
  tone = "primary",
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  children: React.ReactNode;
  confirmLabel: string;
  tone?: "primary" | "risk";
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const ref = useModal(open, onCancel),
    id = useId();
  return (
    <dialog ref={ref} className="vc-dialog" aria-labelledby={id}>
      {open && (
        <form
          method="dialog"
          onSubmit={(e) => {
            e.preventDefault();
            onConfirm();
          }}
        >
          <h2 id={id}>{title}</h2>
          <div className="vc-dialog-body">{children}</div>
          <footer>
            <button type="button" className="vc-btn vc-btn-outline" onClick={onCancel} autoFocus>
              Cancel
            </button>
            <button type="submit" className={"vc-btn " + (tone === "risk" ? "vc-btn-risk" : "vc-btn-primary")}>
              {confirmLabel}
            </button>
          </footer>
        </form>
      )}
    </dialog>
  );
}
