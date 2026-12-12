function median(values: number[]): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 0 ? (s[m - 1]! + s[m]!) / 2 : s[m]!;
}

function mad(values: number[], med: number): number {
  return median(values.map((v) => Math.abs(v - med)));
}

export interface MultiChirpAggregate {
  medianToaSec: number;
  madSpreadSec: number;
  count: number;
  values: number[];
}

/** Median-of-N aggregation with MAD spread. */
export function aggregateToAs(toaSecList: number[]): MultiChirpAggregate {
  const values = toaSecList.filter((v) => Number.isFinite(v));
  const med = median(values);
  return {
    medianToaSec: med,
    madSpreadSec: mad(values, med) * 1.4826,
    count: values.length,
    values,
  };
}

export function variance(values: number[]): number {
  if (values.length < 2) return 0;
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  return values.reduce((a, b) => a + (b - mean) ** 2, 0) / (values.length - 1);
}
