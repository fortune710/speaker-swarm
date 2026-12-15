export type PermissionState = "undetermined" | "denied" | "blocked" | "granted";

/** The subset of an Expo permission response this app needs. */
export interface PermissionResponseLike {
  granted: boolean;
  canAskAgain: boolean;
  status: string;
}

/** Collapse an Expo permission response into the four states the UI cares about. */
export function toPermissionState(response: PermissionResponseLike | null | undefined): PermissionState {
  if (!response) return "undetermined";
  if (response.granted) return "granted";
  if (response.status === "undetermined") return "undetermined";
  return response.canAskAgain ? "denied" : "blocked";
}

export function permissionActionLabel(state: PermissionState): string {
  switch (state) {
    case "granted":
      return "Allowed";
    case "blocked":
      return "Open Settings";
    default:
      return "Allow";
  }
}

export type PermissionKind = "microphone" | "camera" | "notifications";

/** Plain-language reasons shown in-app, before the system prompt appears. */
export const PERMISSION_COPY: Record<PermissionKind, { title: string; reason: string }> = {
  microphone: {
    title: "Microphone",
    reason:
      "Used only during room calibration, to hear the chirps that locate your speakers. " +
      "It switches off the moment calibration ends and audio never leaves your device.",
  },
  camera: {
    title: "Camera",
    reason: "Used to scan the host's QR code so you can join a room in a couple of seconds.",
  },
  notifications: {
    title: "Notifications",
    reason:
      "Lets Swarm Speaker keep playing with the screen locked, and shows a notification so you can leave the room.",
  },
};
