import { ROOM_CODE_ALPHABET, ROOM_CODE_LENGTH } from "./types";

/**
 * Normalize user-entered codes: uppercase and map look-alikes into the
 * unambiguous alphabet (no I/L/O/0/1).
 * - 0/O → Q (O excluded from alphabet; Q is the nearest substitute)
 * - 1/I/L → J
 */
export function normalizeRoomCode(input: string): string {
  return input
    .trim()
    .toUpperCase()
    .replace(/[0O]/g, "Q")
    .replace(/[1IL]/g, "J");
}

export function isValidRoomCode(code: string): boolean {
  if (code.length !== ROOM_CODE_LENGTH) return false;
  for (const ch of code) {
    if (!ROOM_CODE_ALPHABET.includes(ch)) return false;
  }
  return true;
}

export function generateRoomCode(randomInt: (maxExclusive: number) => number): string {
  let code = "";
  for (let i = 0; i < ROOM_CODE_LENGTH; i++) {
    code += ROOM_CODE_ALPHABET[randomInt(ROOM_CODE_ALPHABET.length)]!;
  }
  return code;
}
