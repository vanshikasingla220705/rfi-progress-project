import { ReactNode, useEffect } from 'react';
import { ApiError } from '../api';
import { STATUS_LABEL } from '../format';

export function StatusBadge({ status }: { status: string }) {
  return <span className={`badge b-${status}`}>{STATUS_LABEL[status] ?? status}</span>;
}

export function RiskBadge({ reason }: { reason?: string | null }) {
  return (
    <span className="badge b-RISK" title={reason ?? ''}>
      At risk
    </span>
  );
}

/** Shows an API error the way the server explained it, including every rule that failed. */
export function ErrorMsg({ error }: { error: unknown }) {
  if (!error) return null;
  const e = error as ApiError;
  const violations: { message: string }[] = e.details?.violations ?? [];
  const errors: string[] = e.details?.errors ?? [];
  const list = violations.length > 1 ? violations.map((v) => v.message) : errors;
  return (
    <div className="msg msg-error" role="alert">
      <p>{e.message}</p>
      {list.length > 0 && (
        <ul>
          {list.map((m, i) => (
            <li key={i}>{m}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={title}>
        <h2>{title}</h2>
        {children}
      </div>
    </div>
  );
}

export function Toast({ message, onDone }: { message: ReactNode; onDone: () => void }) {
  useEffect(() => {
    const t = setTimeout(onDone, 4500);
    return () => clearTimeout(t);
  }, [onDone]);
  return (
    <div className="toast" role="status">
      {message}
    </div>
  );
}

export function Loading() {
  return <div className="empty">Loading…</div>;
}
