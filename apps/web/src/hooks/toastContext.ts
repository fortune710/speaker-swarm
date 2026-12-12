import { createContext, useContext } from "react";
import type { ToastInput } from "@/components/motion/animated-toast-stack/types";

export interface ToastApi {
  /** Shows a toast and returns its id. */
  showToast: (input: ToastInput) => string;
  dismissToast: (id: string) => void;
}

export const ToastContext = createContext<ToastApi | null>(null);

/** Access the app-wide toast stack. Must be used under `ToastProvider`. */
export function useToast(): ToastApi {
  const v = useContext(ToastContext);
  if (!v) throw new Error("useToast outside ToastProvider");
  return v;
}
