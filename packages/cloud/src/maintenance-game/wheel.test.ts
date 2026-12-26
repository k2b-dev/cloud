import { expect, test } from "bun:test";
import { rules, STEP } from "./rules";
import { LUGS, lugAngle, rolled } from "./wheel";

/** How far the lugs went up from one picture to the next, in lugs. The eye takes the shortest way that explains it. */
const seen = (from: number, to: number) => {
  const way = (((to - from) % 1) + 1) % 1;
  return way > 0.5 ? way - 1 : way;
};

test("the wheel turns visibly and upwards in every picture, at every speed and frame rate", () => {
  for (const pictures of [30, 60, 90, 120, 144]) {
    for (let speed = 0.5; speed <= 60; speed += 0.5) {
      let wheel = 0;
      for (let i = 0; i < 40; i++) {
        const next = rolled(wheel, speed, 1 / pictures);
        expect(seen(wheel, next)).toBeGreaterThan(0);
        expect(seen(wheel, next)).toBeLessThanOrEqual(0.4 + 1e-9);
        wheel = next;
      }
    }
  }
});

test("a lug goes from the road to the top, and all of them stand evenly around the wheel", () => {
  expect(lugAngle(0, 0)).toBe(0);
  expect(lugAngle(0, 1)).toBeGreaterThan(lugAngle(0, 0.5));
  expect(lugAngle(1, 0) - lugAngle(0, 0)).toBeCloseTo((2 * Math.PI) / LUGS);
  expect(lugAngle(0, LUGS)).toBeCloseTo(0);
});

test("the robot rolls through a whole round, also with every gift", () => {
  for (const kind of ["battery", "spring", "jet"] as const) {
    const round = rules(11, false, 7);
    round.gifts.push({ d: 2, lane: 1, x: 0, y: 0.62, kind, got: false });
    for (let i = 0; i < 8 / STEP; i++) {
      round.r.safe = 1;
      round.tick();
      if (round.r.t > 0.5) expect(round.r.v).toBeGreaterThan(1);
    }
  }
});
