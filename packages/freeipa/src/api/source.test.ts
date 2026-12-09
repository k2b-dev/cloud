import { expect, test } from "bun:test";
import { generateSpecs } from "hono-openapi";

import routes, { startedByOf } from "./source";

test("the OpenAPI spec takes the ticket in the start request only, write-only, and no answer carries it", async () => {
  const spec = await generateSpecs(routes);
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

test("a takeover names the person who starts it, and the service account only when an agent acts", () => {
  const person = { id: "11111111-1111-4111-8111-111111111111" };
  const agent = { id: "22222222-2222-4222-8222-222222222222" };
  expect(startedByOf({ kind: "user", user: person })).toEqual({ userId: person.id, serviceAccountId: null });
  expect(startedByOf({ kind: "service_account", serviceAccount: agent, delegatedUser: person })).toEqual({
    userId: person.id,
    serviceAccountId: agent.id,
  });
  expect(startedByOf({ kind: "service_account", serviceAccount: agent, delegatedUser: null })).toEqual({
    userId: null,
    serviceAccountId: agent.id,
  });
});
