export * from "./protocol";
export * from "./roles";
export * from "./clock";
export * from "./playback";
export * from "./audio";
export * from "./stream";
export * from "./dsp";
export * from "./solver";
export * from "./spatial";
export * from "./surround";
export * from "./trajectory";
export * from "./metrics";
export * from "./analysis";
export * from "./connection";

/** Smoke marker imported by web, server, and AudioWorklet. */
export const CORE_SMOKE = "swarm-core-ok" as const;

export function coreSmoke(): string {
  return CORE_SMOKE;
}
export * from "./devices";
