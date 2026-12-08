import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { baseCodePageOptions, toAutomations } from "./page";

// The addresses a base's Code had in mockup v3 (a settings tab and a runs page) lead to its page "Automationen", with
// their query, so a bookmark, a reload or the browser's back still lands on the Code.

const routes = new Hono()
  .get("/app/grids/v2/:baseId/-/laeufe", ...toAutomations("runs"))
  .get("/app/grids/v2/:baseId/einstellungen/code", ...toAutomations());
const BASE = "b1111111-1111-4111-8111-111111111111";

const follow = async (address: string) => {
  const response = await routes.request(`https://cloud.example.test${address}`);
  return { status: response.status, location: response.headers.get("location") };
};

describe("Grids v2 › the Code's earlier addresses", () => {
  test("the runs page opens the tab Läufe, keeping the run it named", async () => {
    expect(await follow(`/app/grids/v2/${BASE}/-/laeufe`)).toEqual({
      status: 302,
      location: `/app/grids/v2/${BASE}/-/automationen?tab=runs`,
    });
    expect(await follow(`/app/grids/v2/${BASE}/-/laeufe?run=r_42`)).toEqual({
      status: 302,
      location: `/app/grids/v2/${BASE}/-/automationen?run=r_42&tab=runs`,
    });
  });

  test("the settings tab Code opens the overview, or the tab its query names", async () => {
    expect(await follow(`/app/grids/v2/${BASE}/einstellungen/code`)).toEqual({
      status: 302,
      location: `/app/grids/v2/${BASE}/-/automationen`,
    });
    expect(await follow(`/app/grids/v2/${BASE}/einstellungen/code?tab=rights`)).toEqual({
      status: 302,
      location: `/app/grids/v2/${BASE}/-/automationen?tab=rights`,
    });
  });
});

describe("Grids v2 › what Automationen asks Core", () => {
  // Without `ui: "v2"` the loader reads the v1 page's runs and ignores `?automation=`, so the runs tab's filter would
  // show every automation's runs.
  test("the v2 page's loading, the base as owner and this page as the Code's address", () => {
    expect(baseCodePageOptions({ id: BASE, name: "Werkstatt" }, true)).toEqual({
      owner: { ref: { type: "grids.v2_base", id: BASE }, title: "Werkstatt" },
      href: `/app/grids/v2/${BASE}/-/automationen`,
      canManageOwner: true,
      ui: "v2",
    });
    expect(baseCodePageOptions({ id: BASE, name: "Werkstatt" }, false).canManageOwner).toBe(false);
  });
});
