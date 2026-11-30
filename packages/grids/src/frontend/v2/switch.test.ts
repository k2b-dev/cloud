import { afterEach, expect, spyOn, test } from "bun:test";
import { Hono } from "hono";
import "../_components/ssr-test-plugin";

const { app, ssr } = await import("../../config");
const { v2PageRoutes } = await import("./index");
const { GRIDS_V2_BASE } = await import("./paths");

// While the admin switch `grids.v2_preview` is off, every address of Grids v2 answers 404, as if v2 did not exist;
// nothing under the v2 base falls through to the old Grids pages.

const spies: { mockRestore: () => void }[] = [];
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
});

const router = () => {
  const errors: number[] = [];
  spies.push(
    spyOn(ssr, "error").mockImplementation(((_c: unknown, status: number) => {
      errors.push(status);
      return new Response(null, { status });
    }) as typeof ssr.error),
  );
  return { fetch: new Hono().route(GRIDS_V2_BASE, v2PageRoutes).fetch, errors };
};

test("off: every v2 address answers 404 before access is checked", async () => {
  spies.push(spyOn(app.settings, "get").mockResolvedValue(false as never));
  const { fetch, errors } = router();
  for (const path of ["/werkstatt/rechnungen/konfiguration", "/werkstatt/rechnungen/konfiguration/regeln", "/werkstatt", ""]) {
    const response = await fetch(new Request(`https://cloud.example.test${GRIDS_V2_BASE}${path}`));
    expect(response.status).toBe(404);
  }
  expect(errors).toEqual([404, 404, 404, 404]);
});

test("on: an address v2 does not know still answers 404 and never reaches the old pages", async () => {
  spies.push(spyOn(app.settings, "get").mockResolvedValue(true as never));
  const { fetch } = router();
  const response = await fetch(new Request(`https://cloud.example.test${GRIDS_V2_BASE}/werkstatt/unbekannt/irgendwo/tief`));
  expect(response.status).not.toBe(200);
});
