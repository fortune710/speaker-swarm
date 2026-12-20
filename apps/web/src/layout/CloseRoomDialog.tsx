import { Button } from "../components/ui/Button";

export interface CloseRoomDialogProps {
  open: boolean;
  /** Devices in the room besides this one. */
  others: number;
  onCancel: () => void;
  onConfirm: () => void;
}

/** Confirms ending the room: everyone else is disconnected and the code stops working. */
export function CloseRoomDialog({ open, others, onCancel, onConfirm }: CloseRoomDialogProps) {
  if (!open) return null;
  const who =
    others <= 0
      ? "No one else is in it."
      : `${others} other ${others === 1 ? "device" : "devices"} will be disconnected.`;
  return (
    <div className="fixed inset-0 z-[60] grid place-items-center bg-black/60 px-4">
      <div
        role="alertdialog"
        aria-modal="true"
        aria-label="Close room"
        className="w-full max-w-sm rounded-card border border-border-light bg-canvas p-5 text-left"
      >
        <h2 className="m-0 text-lg font-label text-ink">Close this room?</h2>
        <p className="mt-2 text-sm text-muted">
          The room ends and its code stops working. {who} You can start a new room afterwards, for example to
          change how it is reached.
        </p>
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="secondary" size="sm" onClick={onCancel}>
            Keep room
          </Button>
          <Button variant="primary" size="sm" onClick={onConfirm}>
            Close room
          </Button>
        </div>
      </div>
    </div>
  );
}
