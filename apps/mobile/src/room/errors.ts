/** Human-readable text for a protocol error code (same wording as the web join page). */
export function describeJoinError(code?: string, message?: string): string {
  switch (code) {
    case "ROOM_NOT_FOUND":
      return "No room found for that code. Check the code and try again.";
    case "ROOM_EXPIRED":
      return "That room has expired. Ask the host to create a new one.";
    case "ROOM_FULL":
      return "That room is full.";
    case "FORBIDDEN":
      return "That join link isn't valid anymore. Ask the host for a new QR code.";
    case "UNREACHABLE":
      return "Can't reach the server. Check your connection and try again.";
    default:
      return message ?? "Couldn't join the room. Try again.";
  }
}
