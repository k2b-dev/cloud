import { expect, test } from "bun:test";
import { swipeDirection } from "./swipe";

test("the viewer takes only the dominant axis and owns the distance threshold", () => {
  expect(swipeDirection(0, 0)).toBeUndefined();
  expect(swipeDirection(43, -43)).toBeUndefined();
  expect(swipeDirection(-43, 43)).toBeUndefined();
  expect(swipeDirection(2, -1)).toBe("right");
  expect(swipeDirection(-103, 70)).toBe("left");
  expect(swipeDirection(10, 11)).toBe("down");
  expect(swipeDirection(-6, -19)).toBe("up");
});
