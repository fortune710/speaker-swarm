export * from "./protocol";
export * from "./roles";
export * from "./clock";
export * from "./playback";
export * from "./audio";
export * from "./dsp";

/** Smoke marker imported by web, server, and AudioWorklet. */
export const CORE_SMOKE = "swarm-core-ok" as const;

export function coreSmoke(): string {
  return CORE_SMOKE;
}
