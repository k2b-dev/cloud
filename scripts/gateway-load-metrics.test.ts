import { expect, test } from "bun:test";
import { imageTags } from "./gateway-load";
import { compare, latencyLimit, type Round, summarize } from "./gateway-load-metrics";

const round = (p95: number, errors = 0): Round => {
  const metrics = { requests: 80, errors, p50: p95 / 2, p95, schedulingP95: 0 };
  return { single: { ...metrics }, dual: { ...metrics }, swap: { ...metrics } };
};
const baseline = [10, 11, 12, 13, 14].map((p95) => round(p95));

test("the latency allowance comes from observed release variation", () => {
  expect(latencyLimit([10, 11, 12, 13, 14])).toBe(18);
  expect(latencyLimit([20, 22, 24, 26, 28])).toBe(36);
  expect(
    compare(
      baseline,
      [14, 15, 16, 17, 18].map((p95) => round(p95)),
    ).failures,
  ).toEqual([]);
  const degraded = compare(
    baseline,
    [30, 31, 32, 33, 34].map((p95) => round(p95)),
  );
  expect(degraded.failures).toHaveLength(6);
  expect(degraded.phases[0]?.observed.p95).toBe(32);
});

test("a slow release swap cannot hide a new steady-state regression", () => {
  const release = baseline.map((value) => ({ ...value, swap: round(2_000, 30).swap }));
  const candidate = baseline.map((value) => ({ ...value, single: round(100).single }));
  expect(compare(release, candidate).failures).toEqual(["single.p50: 50 > release-derived 9", "single.p95: 100 > release-derived 18"]);
});

test("every additional failed request fails against an error-free release, including one isolated failure", () => {
  const candidate = baseline.map((value) => ({ ...value, swap: { ...value.swap } }));
  candidate[4]!.swap.errors = 1;
  expect(compare(baseline, candidate).failures).toEqual(["swap.errors: 1 > release-derived 0"]);
});

test("a failing release's error allowance includes its measured variation", () => {
  const release = [0, 1, 0, 2, 0].map((errors) => round(10, errors));
  expect(
    compare(
      release,
      Array.from({ length: 5 }, () => round(10, 1)),
    ).failures,
  ).toEqual([]);
  expect(
    compare(
      release,
      Array.from({ length: 5 }, () => round(10, 5)),
    ).failures,
  ).toHaveLength(3);
});

test("nonzero release error variation does not turn a null comparison red", () => {
  const release = [22, 41, 30, 35, 27].map((errors) => round(10, errors));
  const candidate = [25, 44, 32, 38, 29].map((errors) => round(10, errors));
  expect(compare(release, candidate).failures).toEqual([]);
  expect(compare(release, candidate).phases[0]?.limits.errors).toBe(60);
});

test("a timeout-dominated swap p95 is explicitly uninformative", () => {
  const release = Array.from({ length: 5 }, () => round(2_000, 30));
  expect(compare(release, release, 2_000).phases[2]?.p95Interpretation).toBe("uninformative (client deadline)");
});

test("timeouts remain in latency percentiles and non-200 responses count as failures", () => {
  const samples = Array.from({ length: 18 }, () => ({ ms: 10, status: 200, lagMs: 0 }));
  samples.push({ ms: 2_000, status: 0, lagMs: 2 }, { ms: 30, status: 503, lagMs: 1 });
  expect(summarize(samples)).toEqual({ requests: 20, errors: 2, p50: 10, p95: 30, schedulingP95: 1 });
  expect(() => summarize([])).toThrow("Invalid measurement samples");
});

test("an incomplete or unequal load cannot pass the comparison", () => {
  expect(() => compare([], baseline)).toThrow("five complete");
  const candidate = baseline.map((value) => ({ ...value, swap: { ...value.swap, requests: 79 } }));
  expect(() => compare(baseline, candidate)).toThrow("same nonzero request count");
});

test("the default image inputs identify a release and the exact main commit", () => {
  expect(imageTags("0.89.0", "a".repeat(40))).toEqual({ release: "v0.89.0", candidate: `sha-${"a".repeat(12)}` });
  expect(() => imageTags("latest", "a".repeat(40))).toThrow("release version");
  expect(() => imageTags("0.89.0", undefined)).toThrow("exact main commit");
});
