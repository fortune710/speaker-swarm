const marks: Record<string, number> = {};
const buffer: Array<{ name: string; t: number; delta?: number }> = [];

export function mark(name: string): void {
  const t = performance.now();
  const prev = marks.page_load;
  marks[name] = t;
  buffer.push({ name, t, delta: prev !== undefined ? t - prev : undefined });
  if (import.meta.env.DEV) {
    console.debug(`[telemetry] ${name}`, t, buffer[buffer.length - 1]?.delta);
  }
}

export function getTelemetryBuffer() {
  return [...buffer];
}

export function getMark(name: string): number | undefined {
  return marks[name];
}
