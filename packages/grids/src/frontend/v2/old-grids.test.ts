import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { prepareNoTransformRouterTest } from "../../../../../scripts/fixtures/no-transform";

prepareNoTransformRouterTest();
const { ssr } = await import("../../config");
const { oldGridsRoutes, OLD_GRIDS_CODE } = await import("./old-grids");
const { default: api, OLD_API_PREFIXES } = await import("../../api/index");

const spies: { mockRestore: () => void }[] = [];
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
});

/** The pages Grids answered, by status and the options of its error page. */
const pages = () => {
  const answered: { status: number; options?: Parameters<typeof ssr.error>[2] }[] = [];
  spies.push(
    spyOn(ssr, "error").mockImplementation(async (_c, status, options) => {
      answered.push({ status, options });
      return new Response(null, { status });
    }),
  );
  return answered;
};
const open = (path: string) => oldGridsRoutes.request(`https://cloud.example.test${path}`, { headers: { "accept-language": "de" } });

describe("addresses of the old Grids", () => {
  test("the preview's addresses under /app/grids/v2 move to /app/grids, with their query", async () => {
    for (const [from, to] of [
      ["/app/grids/v2", "/app/grids"],
      ["/app/grids/v2?recent=true", "/app/grids?recent=true"],
      [
        "/app/grids/v2/3f0c7c1e-8e0a-4d1e-9d6a-2f1f4b9b6c11/-/sql?q=gemerkt",
        "/app/grids/3f0c7c1e-8e0a-4d1e-9d6a-2f1f4b9b6c11/-/sql?q=gemerkt",
      ],
      ["/app/grids/v2/papierkorb", "/app/grids/papierkorb"],
    ]) {
      const response = await open(from!);
      expect([response.status, response.headers.get("location")]).toEqual([301, `https://cloud.example.test${to}`]);
    }
  });

  test("an old base, its admin pages, shared forms and documents and published apps get one page that says so", async () => {
    const answered = pages();
    const addresses = {
      cloud: [
        "/app/grids/AbC123",
        "/app/grids/AbC123/table/Tbl001/view/Vw0001",
        "/app/grids/AbC123/document/Tbl001/Tpl001",
        "/app/grids/AbC123/documents",
        "/app/grids/AbC123/query",
        "/app/grids/AbC123/workflows/Wf0001",
        "/admin/grids",
        "/admin/grids/AbC123/record-event-failures",
      ],
      minimal: ["/share/grids/forms/token", "/share/grids/documents/token", "/share/grids/documents/token/download", "/apps/App001/start"],
    };
    for (const path of [...addresses.cloud, ...addresses.minimal]) expect((await open(path)).status).toBe(404);
    expect(answered).toHaveLength(addresses.cloud.length + addresses.minimal.length);
    for (const [index, { status, options }] of answered.entries()) {
      const minimal = index >= addresses.cloud.length;
      expect(status).toBe(404);
      expect(options?.title).toBe("Das gibt es nicht mehr");
      expect(options?.description).toContain("alten Grids");
      expect(options?.layout).toBe(minimal ? "minimal" : undefined);
      expect(options?.action).toEqual(minimal ? undefined : { label: "Grids öffnen", href: "/app/grids", icon: "table" });
    }
  });

  test("a base of the new Grids is not an old address", async () => {
    const answered = pages();
    for (const path of ["/app/grids", "/app/grids/3f0c7c1e-8e0a-4d1e-9d6a-2f1f4b9b6c11", "/app/grids/papierkorb"])
      expect((await open(path)).status).toBe(404);
    expect(answered).toEqual([]);
  });

  test("every old API address answers 404 with the stable code, without compression", async () => {
    for (const prefix of OLD_API_PREFIXES)
      for (const [method, path] of [
        ["GET", prefix],
        ["POST", `${prefix}/AbC123/anything`],
      ] as const) {
        const response = await api.request(path, { method });
        expect([path, response.status]).toEqual([path, 404]);
        expect(await response.json()).toMatchObject({ code: OLD_GRIDS_CODE });
        expect(response.headers.get("Cache-Control")).toMatch(/(?:^|,)\s*no-transform(?:\s*,|$)/i);
      }
  });
});
