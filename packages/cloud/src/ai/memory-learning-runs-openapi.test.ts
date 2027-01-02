import { expect, test } from "bun:test";
import { generateSpecs } from "hono-openapi";
import { aiRoutes } from "./routes";

test("the learning activity's OpenAPI names both ways to page, that they exclude each other, and the next cursor", async () => {
  const spec = await generateSpecs(aiRoutes);
  const operation = spec.paths?.["/memory-learning-runs"]?.get;
  expect(operation?.security).toBeDefined();
  expect(operation?.description).toContain("both answer 400");
  const parameters = (operation?.parameters ?? []) as { name: string; in: string; description?: string }[];
  const parameter = (name: string) => parameters.find((entry) => entry.name === name && entry.in === "query");
  expect(parameter("before")?.description).toContain("nextCursor");
  expect(parameter("page")?.description).toContain("`before` is the stable way");
  expect(parameter("perPage")).toBeDefined();
  expect(operation?.responses?.["200"]).toMatchObject({
    content: {
      "application/json": {
        schema: {
          type: "object",
          required: expect.arrayContaining(["agent", "runs", "perPage", "total", "nextCursor"]),
          properties: { nextCursor: { type: ["string", "null"] } },
        },
      },
    },
  });
  expect(operation?.responses?.["400"]).toBeDefined();
});
