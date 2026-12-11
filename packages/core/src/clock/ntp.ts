/** Classic NTP offset/RTT from four timestamps (same time base). */
export interface NtpSample {
  t0: number;
  t1: number;
  t2: number;
  t3: number;
}

export interface NtpResult {
  offsetMs: number;
  rttMs: number;
}

/**
 * offset = ((t1 - t0) + (t2 - t3)) / 2
 * rtt    = (t3 - t0) - (t2 - t1)
 */
export function computeNtp(sample: NtpSample): NtpResult {
  const { t0, t1, t2, t3 } = sample;
  const offsetMs = (t1 - t0 + (t2 - t3)) / 2;
  const rttMs = t3 - t0 - (t2 - t1);
  return { offsetMs, rttMs };
}
