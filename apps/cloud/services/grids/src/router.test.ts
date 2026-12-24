import { afterEach, expect, spyOn, test } from "bun:test";
import { prepareNoTransformRouterTest } from "../../../../../scripts/fixtures/no-transform";

prepareNoTransformRouterTest();
const { ssr } = await import("./config");
const { gridsRouter } = await import("./router");

const spies: { mockRestore: () => void }[] = [];
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
});

/** The error pages Grids answered, by their title. */
const errorPages = () => {
  const titles: (string | undefined)[] = [];
  spies.push(
    spyOn(ssr, "error").mockImplementation(async (_c, status, options) => {
      titles.push(options?.title);
      return new Response(null, { status });
    }),
  );
  return titles;
};
const open = (path: string) => gridsRouter.request(`https://cloud.example.test${path}`, { headers: { "accept-language": "de" } });

// The whole router, as Grids starts it: if the old addresses moved behind the pages, or the pages took a
// six-character address, one of these would answer differently.
test("the router sends an old base to the old Grids' page, a base of the new Grids to its page, and the preview on", async () => {
  const titles = errorPages();
  const old = await open("/app/grids/AbC123/table/Tbl001");
  expect([old.status, titles]).toEqual([404, ["Das gibt es nicht mehr"]]);

  titles.length = 0;
  const base = await open("/app/grids/3f0c7c1e-8e0a-4d1e-9d6a-2f1f4b9b6c11");
  expect(titles).not.toContain("Das gibt es nicht mehr");
  expect(base.status).not.toBe(301);

  const preview = await open("/app/grids/v2/3f0c7c1e-8e0a-4d1e-9d6a-2f1f4b9b6c11?y=1");
  expect([preview.status, preview.headers.get("location")]).toEqual([301, "/app/grids/3f0c7c1e-8e0a-4d1e-9d6a-2f1f4b9b6c11?y=1"]);

  const api = await gridsRouter.request("https://cloud.example.test/api/grids/tables");
  expect([api.status, ((await api.json()) as { code?: string }).code]).toEqual([404, "grids_v1_removed"]);
});

// The old API's bases and admin addresses belong to the new Grids now and ask for a sign-in instead of answering the
// old API's 404.
test("the bases and admin routes of the new Grids are not taken for the old API", async () => {
  const answer = async (path: string) => {
    const response = await gridsRouter.request(`https://cloud.example.test/api/grids${path}`);
    return [path, response.status, ((await response.json().catch(() => ({}))) as { code?: string }).code];
  };
  expect(await answer("/admin/bases/3f0c7c1e-8e0a-4d1e-9d6a-2f1f4b9b6c11/backup-usage")).not.toContain("grids_v1_removed");
  expect((await answer("/admin/bases/3f0c7c1e-8e0a-4d1e-9d6a-2f1f4b9b6c11/backup-usage"))[1]).toBe(401);
  expect((await answer("/admin/settings"))[1]).toBe(401);
  expect((await answer("/bases"))[1]).toBe(401);
  expect(await answer("/admin/bases/AbC123/access")).not.toContain("grids_v1_removed");
});
