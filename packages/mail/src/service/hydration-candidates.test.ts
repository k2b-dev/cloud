import { expect, test } from "bun:test";
import { advanceHydrationProbe, type HydrationProbe, hydrationProbeTurn } from "./hydration-candidates";

test("continuous arrivals alternate with deep progress, including the retry phase", () => {
  const position = (index: number) => ({ date: "2026-01-01 10:00:00.123456+00", id: String(index) });
  let probe: HydrationProbe = { retry: true, after: position(0) };
  let deepTurns = 0;
  for (let index = 0; index < 10; index++) {
    probe = { ...probe, arrivals: {} }; // Each turn receives another genuine request.
    const turn = hydrationProbeTurn(probe);
    expect(turn.arrivals).toBe(index % 2 === 0);
    if (turn.arrivals) {
      expect(turn.cursor).toEqual({ retry: false });
      probe = advanceHydrationProbe(probe, { retry: false, after: position(99) }, true);
      expect(probe.after).toEqual(position(deepTurns));
    } else {
      expect(turn.cursor).toEqual({ retry: true, after: position(deepTurns) });
      probe = advanceHydrationProbe(probe, { retry: true, after: position(++deepTurns) }, false);
    }
  }
  expect(deepTurns).toBe(5);
  expect(probe).toEqual({ retry: true, after: position(5), arrivals: {} });
});
