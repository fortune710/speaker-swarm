export interface SlewConfig {
  kp: number;
  ki: number;
  minRate: number;
  maxRate: number;
  deadbandMs: number;
  hardResyncMs: number;
  smooth: number;
}

const DEFAULTS: SlewConfig = {
  kp: 0.0004,
  ki: 0.00002,
  minRate: 0.999,
  maxRate: 1.001,
  deadbandMs: 1,
  hardResyncMs: 40,
  smooth: 0.3,
};

/**
 * PI playback-rate slewing. Clamped to [0.999, 1.001], ±1 ms deadband,
 * hard resync above ~40 ms error.
 */
export class SlewController {
  private readonly cfg: SlewConfig;
  private integral = 0;
  private rate = 1;
  private hardResync = false;

  constructor(config: Partial<SlewConfig> = {}) {
    this.cfg = { ...DEFAULTS, ...config };
  }

  /**
   * @param errorMs measured position − desired position (positive = ahead)
   * @returns new playback rate in [minRate, maxRate]
   */
  update(errorMs: number): { rate: number; hardResync: boolean } {
    this.hardResync = Math.abs(errorMs) >= this.cfg.hardResyncMs;
    if (this.hardResync) {
      this.integral = 0;
      this.rate = 1;
      return { rate: this.rate, hardResync: true };
    }

    if (Math.abs(errorMs) <= this.cfg.deadbandMs) {
      this.integral *= 0.9;
      const target = 1;
      this.rate = this.rate + (target - this.rate) * this.cfg.smooth;
      return { rate: this.rate, hardResync: false };
    }

    // Negative error (behind) → speed up
    const e = -errorMs;
    this.integral += e;
    let raw = 1 + this.cfg.kp * e + this.cfg.ki * this.integral;
    raw = Math.min(this.cfg.maxRate, Math.max(this.cfg.minRate, raw));
    this.rate = this.rate + (raw - this.rate) * this.cfg.smooth;
    this.rate = Math.min(this.cfg.maxRate, Math.max(this.cfg.minRate, this.rate));
    return { rate: this.rate, hardResync: false };
  }

  getRate(): number {
    return this.rate;
  }

  reset(): void {
    this.integral = 0;
    this.rate = 1;
    this.hardResync = false;
  }
}
