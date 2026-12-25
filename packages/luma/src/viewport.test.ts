import { expect, test } from "bun:test";
import { clampView, fitView, isMouseWheel, isSameView, maxZoom, zoomView } from "./viewport";

const area = { width: 1000, height: 800 };

test("a picture fits between the covered parts and is never enlarged", () => {
  expect(fitView({ width: 4000, height: 2000 }, area, { top: 100, right: 200, bottom: 100, left: 0 })).toEqual({ zoom: 0.2, x: 0, y: 200 });
  expect(fitView({ width: 100, height: 100 }, area, { top: 0, right: 0, bottom: 0, left: 0 })).toEqual({ zoom: 1, x: 450, y: 350 });
  const panorama = fitView({ width: 100_000, height: 2000 }, area, { top: 0, right: 0, bottom: 0, left: 0 });
  expect(panorama).toEqual({ zoom: 0.01, x: 0, y: 390 });
  // Zooming out from there does not enlarge it.
  expect(zoomView(panorama, 0.005, { x: 0, y: 0 }).zoom).toBe(0.01);
});

test("zooming keeps the place under the pointer, and some of the picture always stays visible", () => {
  const view = { zoom: 0.5, x: 100, y: 50 };
  const zoomed = zoomView(view, 1, { x: 300, y: 250 });
  expect(zoomed).toEqual({ zoom: 1, x: -100, y: -150 });
  expect(zoomView(view, 99, { x: 0, y: 0 }).zoom).toBe(maxZoom);
  expect(isSameView(zoomView(zoomed, 0.5, { x: 300, y: 250 }), view)).toBe(true);
  expect(clampView({ zoom: 1, x: 5000, y: -5000 }, { width: 400, height: 300 }, area)).toEqual({ zoom: 1, x: 928, y: -228 });
});

test("a mouse wheel is told apart from a trackpad", () => {
  expect(isMouseWheel({ deltaMode: 0, deltaX: 0, deltaY: 120 })).toBe(true);
  expect(isMouseWheel({ deltaMode: 1, deltaX: 0, deltaY: 3 })).toBe(true);
  expect(isMouseWheel({ deltaMode: 0, deltaX: 0, deltaY: 4.5 })).toBe(false);
  expect(isMouseWheel({ deltaMode: 0, deltaX: 12, deltaY: 60 })).toBe(false);
});
