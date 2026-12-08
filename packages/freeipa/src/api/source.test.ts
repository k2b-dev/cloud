import { expect, test } from "bun:test";
import { generateSpecs } from "hono-openapi";
import source from "./source";

test("the OpenAPI spec takes the ticket in the start request only, write-only, and no answer carries it", async () => {
  const spec = await generateSpecs(source);
  const start = spec.paths?.["/switch"]?.post;
  expect(start?.requestBody).toMatchObject({
    content: { "application/json": { schema: { properties: { ticket: { type: "string", writeOnly: true } } } } },
  });
  for (const [path, operations] of Object.entries(spec.paths ?? {}))
    for (const [method, operation] of Object.entries(operations ?? {})) {
      const responses = typeof operation === "object" && operation && "responses" in operation ? operation.responses : undefined;
      expect({ at: `${method} ${path}`, ticket: JSON.stringify(responses ?? {}).includes('"ticket"') }).toEqual({
        at: `${method} ${path}`,
        ticket: false,
      });
    }
});
