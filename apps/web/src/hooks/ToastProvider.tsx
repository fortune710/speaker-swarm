import { useMemo, type ReactNode } from "react";
import {
  AnimatedToastStack,
  useAnimatedToastStack,
} from "@/components/motion/animated-toast-stack";
import { ToastContext } from "./toastContext";

/** Hosts the beUI toast stack and exposes it through `useToast`. */
export function ToastProvider({ children }: { children: ReactNode }) {
  const { toasts, showToast, dismissToast, pause, resume } =
    useAnimatedToastStack({ defaultDuration: 4200, limit: 4 });

  const api = useMemo(
    () => ({ showToast, dismissToast }),
    [showToast, dismissToast],
  );

  return (
    <ToastContext.Provider value={api}>
      {children}
      <AnimatedToastStack
        fixed
        position="top-center"
        toasts={toasts}
        onDismiss={dismissToast}
        onPause={pause}
        onResume={resume}
      />
    </ToastContext.Provider>
  );
}
