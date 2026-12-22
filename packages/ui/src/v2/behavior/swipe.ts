import { sectorOf } from "@ui-sdk/core/gesture";

/** A diagonal is deliberately undecided. The viewer owns its pull and skip distances. */
export function swipeDirection(x: number, y: number) {
  if (Math.abs(x) === Math.abs(y)) return;
  return (["up", "right", "down", "left"] as const)[sectorOf(x, y, 4, { deadZone: 0 })];
}
