import { useCallback } from "react";
import { useToast } from "./toastContext";

/**
 * Shares the room link with the native share sheet (`navigator.share`).
 * Where that isn't available, or it fails, a toast says so and offers
 * "Copy link" instead. Cancelling the share sheet does nothing.
 */
export function useShareRoom({
  title,
  url,
  onCopy,
}: {
  title: string;
  url: string;
  onCopy: () => void;
}): () => Promise<void> {
  const { showToast } = useToast();

  return useCallback(async () => {
    if (typeof navigator.share === "function") {
      try {
        await navigator.share({ title, url });
        return;
      } catch (err) {
        // The user closed the share sheet: not an error.
        if (err instanceof DOMException && err.name === "AbortError") return;
      }
    }
    showToast({
      status: "info",
      title: "Sharing isn't available here",
      description: "Copy the link and send it to people yourself.",
      action: { label: "Copy link", onClick: onCopy },
    });
  }, [title, url, onCopy, showToast]);
}
