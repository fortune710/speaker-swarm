export interface MicStartResult {
  sampleRate: number;
  /** False when the OS kept echo cancellation / noise suppression / AGC on despite the request. */
  constraintsHonored: boolean;
}

/**
 * Raw (unprocessed) microphone, used for chirp calibration only. Chunks are delivered with the
 * host-clock time of their first sample; they never leave the device.
 */
export interface MicPort {
  start(): Promise<MicStartResult>;
  stop(): void;
  onChunk(listener: (samples: Float32Array, firstSampleHostMs: number) => void): () => void;
}

/** A scalar-only measurement, matching `calibMeasurementSchema`. */
export interface ChirpMeasurement {
  emitterNodeId: string;
  rep: number;
  toaHostMs: number;
  tdoaMs: number;
  confidence: number;
  peakSample: number;
  levelDb: number;
}
