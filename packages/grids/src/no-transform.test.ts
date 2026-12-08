import { describe, expect, test } from "bun:test";
import { prepareNoTransformRouterTest } from "../../../scripts/fixtures/no-transform";

prepareNoTransformRouterTest();
const { default: api } = await import("./api/index");
const { v2PageRoutes: pages } = await import("./frontend/v2/index");

describe("compression boundaries", () => {
  for (const path of ["/v2/bases", "/v2/transfers", "/v2/trash/bases", "/bases", "/gql"]) {
    test(`api/index ${path} opts out`, async () => {
      const response = await api.request(path);
      expect(response.status).toBeLessThan(500);
      expect(response.headers.get("Cache-Control")).toMatch(/(?:^|,)\s*no-transform(?:\s*,|$)/i);
    });
  }
  for (const path of ["/", "/3f0c7c1e-8e0a-4d1e-9d6a-2f1f4b9b6c11"]) {
    test(`frontend/v2/index ${path} opts out`, async () => {
      const response = await pages.request(path);
      expect(response.status).toBeLessThan(500);
      expect(response.headers.get("Cache-Control")).toMatch(/(?:^|,)\s*no-transform(?:\s*,|$)/i);
    });
  }
});
