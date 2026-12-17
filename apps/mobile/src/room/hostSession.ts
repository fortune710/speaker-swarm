import type { RoomSession } from "./roomReducer";

/** The fields of a `room.created` reply that make up a host's session. */
export interface RoomCreatedFields {
  code: string;
  nodeId: string;
  resumeToken: string;
  joinToken: string;
  role: "host";
}

/**
 * A host's session from the server's `room.created`. The join token is kept because the QR link
 * needs it, and the resume token because a dropped socket rejoins with it (the server sends the
 * host no `room.joined` on creation, so this is the only place both are seen).
 */
export function sessionFromCreated(msg: RoomCreatedFields): RoomSession {
  return {
    code: msg.code,
    nodeId: msg.nodeId,
    role: msg.role,
    resumeToken: msg.resumeToken,
    joinToken: msg.joinToken,
  };
}
