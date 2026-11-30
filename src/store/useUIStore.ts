import { create } from 'zustand';

export type ToastKind = 'success' | 'error' | 'info';

export interface Toast {
  id: number;
  kind: ToastKind;
  title: string;
  message?: string;
}

interface UIState {
  toasts: Toast[];
  importOpen: boolean;
  priceOpen: boolean;
  pushToast: (toast: Omit<Toast, 'id'>) => void;
  dismissToast: (id: number) => void;
  openImport: () => void;
  closeImport: () => void;
  openPriceSettings: () => void;
  closePriceSettings: () => void;
}

let toastId = 0;

export const useUIStore = create<UIState>((set) => ({
  toasts: [],
  importOpen: false,
  priceOpen: false,
  pushToast: (toast) => {
    const id = ++toastId;
    set((s) => ({ toasts: [...s.toasts, { ...toast, id }].slice(-4) }));
    window.setTimeout(() => {
      set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
    }, 4200);
  },
  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
  openImport: () => set({ importOpen: true }),
  closeImport: () => set({ importOpen: false }),
  openPriceSettings: () => set({ priceOpen: true }),
  closePriceSettings: () => set({ priceOpen: false }),
}));
