export const PHASES = ["single", "dual", "swap"] as const;
export type Phase = (typeof PHASES)[number];
export type Sample = { ms: number; status: number; lagMs: number };
export type Metrics = { requests: number; errors: number; p50: number; p95: number; schedulingP95: number };
export type Round = Record<Phase, Metrics>;

export const percentile = (values: number[], fraction: number): number => {
  if (!values.length || values.some((value) => !Number.isFinite(value) || value < 0)) throw new Error("Invalid measurement samples");
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(sorted.length * fraction) - 1)]!;
};

export const summarize = (samples: Sample[]): Metrics => ({
  requests: samples.length,
  errors: samples.filter(({ status }) => status !== 200).length,
  // Include failed requests, so a timeout cannot improve the latency measurement.
  p50: percentile(
    samples.map(({ ms }) => ms),
    0.5,
  ),
  p95: percentile(
    samples.map(({ ms }) => ms),
    0.95,
  ),
  schedulingP95: percentile(
    samples.map(({ lagMs }) => lagMs),
    0.95,
  ),
});

/** Observed release high-water mark plus its measured range; no fixed latency or percentage allowance. */
export const latencyLimit = (values: number[]): number => Math.max(...values) + Math.max(...values) - Math.min(...values);

export const compare = (release: Round[], candidate: Round[], deadlineMs = Number.POSITIVE_INFINITY) => {
  if (release.length !== 5 || candidate.length !== 5) throw new Error("Comparison requires five complete release/main pairs");
  const failures: string[] = [];
  const phases = PHASES.map((phase) => {
    const baseline = release.map((round) => round[phase]);
    const current = candidate.map((round) => round[phase]);
    const requests = baseline[0]!.requests;
    if (requests === 0 || [...baseline, ...current].some((metrics) => metrics.requests !== requests))
      throw new Error("Every compared phase must have the same nonzero request count");
    const limits = {
      p50: latencyLimit(baseline.map((metrics) => metrics.p50)),
      p95: latencyLimit(baseline.map((metrics) => metrics.p95)),
      errors: latencyLimit(baseline.map((metrics) => metrics.errors)),
    };
    const observed = {
      p50: percentile(
        current.map((metrics) => metrics.p50),
        0.5,
      ),
      p95: percentile(
        current.map((metrics) => metrics.p95),
        0.5,
      ),
      errors: Math.max(...current.map((metrics) => metrics.errors)),
    };
    for (const metric of ["p50", "p95", "errors"] as const)
      if (observed[metric] > limits[metric]) failures.push(`${phase}.${metric}: ${observed[metric]} > release-derived ${limits[metric]}`);
    return { phase, limits, observed, p95Interpretation: limits.p95 >= deadlineMs ? "uninformative (client deadline)" : "measured" };
  });
  return { phases, failures };
};
