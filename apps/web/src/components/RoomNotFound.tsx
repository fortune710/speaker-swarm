import { NotFoundGlitch } from "@/components/motion/not-found/glitch";

/**
 * Shown when a host page's room can't be resumed (server restarted, room
 * expired or closed). Offers a fresh room or joining another one.
 */
export function RoomNotFound({
  onCreateRoom,
  onJoinRoom,
}: {
  onCreateRoom: () => void;
  onJoinRoom: () => void;
}) {
  return (
    <section className="grid min-h-dvh place-items-center bg-canvas p-6 text-ink">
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
    </section>
  );
}
