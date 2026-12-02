import { beforeAll, expect, spyOn } from "bun:test";
import { testFor } from "../../../../scripts/fixtures/test-infra";
import * as settings from "../services/settings";
import { loadWidgetsWithin, type WidgetLoadRequest } from "./widgets-within";
import { answer, core, prepareSigner } from "./widgets-within.test-fixture";

// The time of Core's widget stream itself (signing and fan-out against the test Postgres, four providers that answer at
// once), as a dashboard's server render reads it: the part of the dashboard's widget budget that no app's handler
// measures (scripts/fixtures/widget-timing.ts times the handlers). The CI log then holds one line:
//   widget-timing core/stream widgets=4 calls=20 p50=<ms> p95=<ms> max=<ms>

const CALLS = 20;
const requests: WidgetLoadRequest[] = [
  { id: "a", key: "spaces/today", size: "medium" },
  { id: "b", key: "weather/current", size: "small" },
  { id: "c", key: "quotes/quote" },
  { id: "d", key: "notebooks/recent", size: "medium" },
];

spyOn(settings, "get").mockResolvedValue("https://cloud.test");
beforeAll(prepareSigner);

const percentile = (sorted: readonly number[], share: number) => sorted[Math.max(0, Math.ceil(share * sorted.length) - 1)]!;

testFor("database")("Core's widget stream for four widgets is timed over 20 calls", async () => {
  const { caller } = core({ spaces: answer("Heute"), weather: answer("Wetter"), quotes: answer("Zitat"), notebooks: answer("Zuletzt") });
  const times: number[] = [];
  for (let call = 0; call < CALLS; call++) {
    const started = performance.now();
    const within = await loadWidgetsWithin(caller, requests, { budgetMs: 10_000 });
    times.push(performance.now() - started);
    expect(within.pending).toEqual([]);
  }
  const sorted = [...times].sort((a, b) => a - b);
  console.log(
    `widget-timing core/stream widgets=${requests.length} calls=${CALLS} p50=${percentile(sorted, 0.5).toFixed(1)} p95=${percentile(sorted, 0.95).toFixed(1)} max=${sorted.at(-1)!.toFixed(1)}`,
  );
});
