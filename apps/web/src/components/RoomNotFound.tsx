import { NotFoundGlitch } from "@/components/motion/not-found/glitch";

/**
 * Shown when a host page's room can't be resumed (server restarted, room
 * expired or closed). Offers a fresh room or joining another one.
 */
export function RoomNotFound({
  onCreateRoom,
  onJoinRoom,
  error,
  busy,
}: {
  onCreateRoom: () => void;
  onJoinRoom: () => void;
  /** Why creating a new room failed (e.g. the local relay would not start). */
  error?: string;
  /** A new room is being created: further clicks are ignored by the caller. */
  busy?: boolean;
}) {
  return (
    <section className="grid min-h-dvh place-items-center bg-canvas p-6 text-ink">
      <div className="text-center">
      <NotFoundGlitch
        code="404"
        title="Room not found"
        description="This room has ended or no longer exists. Create a new room or join one with a code."
        homeHref="/"
        homeLabel="Create room"
        onHomeClick={onCreateRoom}
        browseHref="/join"
        browseLabel="Join room"
        onBrowseClick={onJoinRoom}
      />
      {busy && <p className="mt-4 text-sm text-muted">Creating a new room…</p>}
      {error && <p className="mt-4 text-sm text-danger">{error}</p>}
      </div>
    </section>
  );
}
