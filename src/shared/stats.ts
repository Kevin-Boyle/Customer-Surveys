export type Score = { n: number; score: number | null; margin: number | null; promoters: number; passives: number; detractors: number };

/** Recommendation score with a 95% margin of error. The margin treats each reply as independent. */
export function recommendationScore(values: number[], minimum: number): Score {
  const n = values.length;
  const promoters = values.filter((v) => v >= 9).length;
  const detractors = values.filter((v) => v <= 6).length;
  const base = { n, promoters, detractors, passives: n - promoters - detractors };
  if (n < minimum || n === 0) return { ...base, score: null, margin: null };
  const p = promoters / n, d = detractors / n;
  const se = Math.sqrt((p + d - (p - d) ** 2) / n);
  // When all replies agree, the usual formula gives zero. Use the rule of three so the margin is not hidden.
  const margin = se === 0 ? Math.min(100, (3 / n) * 100) : 1.96 * se * 100;
  return { ...base, score: Math.round((p - d) * 100), margin: Math.round(margin) };
}

export type Average = { n: number; mean: number | null; margin: number | null };
export function average(values: number[], minimum: number): Average {
  const n = values.length;
  if (n < minimum || n < 2) return { n, mean: null, margin: null };
  const mean = values.reduce((a, b) => a + b, 0) / n;
  const sd = Math.sqrt(values.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1));
  return { n, mean: Math.round(mean * 10) / 10, margin: Math.round(((1.96 * sd) / Math.sqrt(n)) * 10) / 10 };
}
