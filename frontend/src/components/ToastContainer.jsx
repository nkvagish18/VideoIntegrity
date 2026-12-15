import React from 'react';
import { CheckCircle2, AlertTriangle, Info, X } from 'lucide-react';

export function ToastContainer({ toasts, onDismiss }) {
  if (!toasts || toasts.length === 0) return null;

  return (
    <div
      aria-live="polite"
      className="fixed bottom-4 right-4 z-50 flex flex-col gap-2 max-w-sm w-[calc(100vw-2rem)] pointer-events-none"
    >
      {toasts.map((t) => {
        const isDanger = t.variant === 'danger';
        const isSuccess = t.variant === 'success';
        const Icon = isDanger ? AlertTriangle : isSuccess ? CheckCircle2 : Info;
        return (
          <div
            key={t.id}
            className={`pointer-events-auto animate-fs-fade p-3.5 text-xs font-mono flex items-start gap-2.5 ${
              isDanger ? 'fs-alert-danger' : isSuccess ? 'fs-alert-success' : 'fs-alert-info'
            }`}
            style={{ boxShadow: 'var(--fs-shadow-elevated)' }}
          >
            <Icon className="w-4 h-4 shrink-0 mt-0.5" />
            <div className="flex-1 min-w-0">
              {t.title && <div className="font-bold">{t.title}</div>}
              <div className="opacity-90 break-words">{t.message}</div>
            </div>
            <button
              type="button"
              onClick={() => onDismiss(t.id)}
              className="opacity-70 hover:opacity-100 p-0.5 shrink-0"
              aria-label="Dismiss notification"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
