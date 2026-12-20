import type { NearbyRoom, NearbyTransport } from "@swarm/core/connection";
import { Button } from "../components/ui/Button";

const BADGE: Record<NearbyTransport, string> = { lan: "Wi-Fi", bluetooth: "Bluetooth", cloud: "Internet" };

export interface NearbyRoomsListProps {
  rooms: readonly NearbyRoom[];
  canJoin: (room: NearbyRoom) => boolean;
  onJoin: (room: NearbyRoom) => void;
  busy?: boolean;
}

/** Rooms found over Wi-Fi and Bluetooth, one row per room code with a badge per route. */
export function NearbyRoomsList({ rooms, canJoin, onJoin, busy }: NearbyRoomsListProps) {
  return (
    <div className="mx-auto mt-6 max-w-sm rounded-card border border-border-light px-4 py-3 text-left">
      <p className="m-0 text-sm font-label text-ink">Nearby rooms</p>
      {rooms.length === 0 ? (
        <p className="m-0 mt-1 text-xs text-muted">Looking for rooms on your Wi-Fi and over Bluetooth…</p>
      ) : (
        <ul className="m-0 mt-2 flex list-none flex-col gap-2 p-0">
          {rooms.map((r) => {
            const joinable = canJoin(r);
            return (
              <li key={r.code} className="flex items-center justify-between gap-3">
                <span className="min-w-0">
                  <span className="block truncate text-sm text-ink">{r.name ? `${r.name} · ${r.code}` : `Room ${r.code}`}</span>
                  <span className="block text-xs text-muted">
                    {r.transports.map((t) => BADGE[t]).join(" · ")}
                    {joinable ? "" : " · this app cannot join this way yet"}
                  </span>
                </span>
                <Button size="sm" variant="secondary" disabled={!joinable || busy} onClick={() => onJoin(r)}>
                  Join
                </Button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
