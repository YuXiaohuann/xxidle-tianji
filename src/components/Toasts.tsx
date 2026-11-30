import { CheckCircle2, Info, X, XCircle } from 'lucide-react';
import { useUIStore } from '../store/useUIStore';
import clsx from 'clsx';

export function Toasts() {
  const toasts = useUIStore((s) => s.toasts);
  const dismiss = useUIStore((s) => s.dismissToast);
  if (!toasts.length) return null;
  return (
    <div className="fixed bottom-20 right-4 z-[120] flex w-[min(360px,calc(100vw-32px))] flex-col gap-2 sm:bottom-5">
      {toasts.map((toast) => (
        <div key={toast.id} className={clsx('toast', toast.kind === 'success' && 'toast-success', toast.kind === 'error' && 'toast-error')}>
          <span className={clsx('mt-0.5', toast.kind === 'success' ? 'text-jade' : toast.kind === 'error' ? 'text-danger' : 'text-gold')}>
            {toast.kind === 'success' ? <CheckCircle2 size={15} /> : toast.kind === 'error' ? <XCircle size={15} /> : <Info size={15} />}
          </span>
          <div className="min-w-0 flex-1">
            <div className="text-[12px] text-ink">{toast.title}</div>
            {toast.message && <div className="mt-0.5 text-[10.5px] leading-4 text-muted">{toast.message}</div>}
          </div>
          <button type="button" className="text-muted hover:text-ink" onClick={() => dismiss(toast.id)} aria-label="关闭">
            <X size={13} />
          </button>
        </div>
      ))}
    </div>
  );
}
