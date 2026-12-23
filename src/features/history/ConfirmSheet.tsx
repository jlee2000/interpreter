import { useEffect, useId, useRef } from 'react';
import { TID } from '../../core/testids';

interface ConfirmSheetProps {
  title: string;
  message: string;
  confirmLabel: string;
  busy?: boolean;
  onConfirm(): void;
  onCancel(): void;
}

/** In-app confirmation (never `window.confirm`): a bottom sheet with Cancel focused first. */
export function ConfirmSheet({ title, message, confirmLabel, busy = false, onConfirm, onCancel }: ConfirmSheetProps) {
  const titleId = useId();
  const messageId = useId();
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    cancelRef.current?.focus();
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel, busy]);

  return (
    <div
      className="overlay"
      onClick={(event) => {
        if (event.target === event.currentTarget && !busy) onCancel();
      }}
    >
      <div
        className="sheet stack history-confirm"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={messageId}
      >
        <div className="stack-sm">
          <h2 id={titleId}>{title}</h2>
          <p id={messageId} className="muted">
            {message}
          </p>
        </div>
        <div className="history-confirm-actions">
          <button
            ref={cancelRef}
            type="button"
            className="btn"
            data-testid={TID.confirmNo}
            disabled={busy}
            onClick={onCancel}
          >
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-danger"
            data-testid={TID.confirmYes}
            disabled={busy}
            onClick={onConfirm}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
