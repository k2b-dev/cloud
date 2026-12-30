import { expect, test } from "bun:test";
import { generateSpecs } from "hono-openapi";
import { app } from "../config";
import api from ".";

test("the generated API reference describes every route", async () => {
  const document = await generateSpecs(api);
  const described = Object.entries(document.paths ?? {}).flatMap(([path, methods]) =>
    Object.entries(methods ?? {}).map(([method, operation]) => ({ route: `${method.toUpperCase()} ${path}`, operation })),
  );
  const served = api.routes
    // The socket of the live updates speaks a protocol of its own, which the reference cannot describe.
    .filter(({ method, path }) => method !== "ALL" && path !== "/live")
    .map(({ method, path }) => `${method} ${path.replace(/:(\w+)/g, "{$1}")}`);
  expect(described.map(({ route }) => route).sort()).toEqual([...new Set(served)].sort());
  for (const { route, operation } of described) {
    const { summary, description, responses, security } = operation as {
      summary?: string;
      description?: string;
      responses?: Record<string, { content?: unknown }>;
      security?: unknown[];
    };
    expect({ route, summary: Boolean(summary), description: Boolean(description), security: security?.length }).toEqual({
      route,
      summary: true,
      description: true,
      security: 1,
    });
    const success = Object.entries(responses ?? {}).filter(([status]) => status.startsWith("2"));
    expect({ route, answers: success.length, content: Boolean(success[0]?.[1].content) }).toEqual({ route, answers: 1, content: true });
    expect(Object.keys(responses ?? {})).toEqual(expect.arrayContaining(["401", "403"]));
  }
});

test("one entry in the navigation leads to the pages, and nothing else to pages that do not exist yet", () => {
  const { nav, adminHref, widgets, searchLinks } = app.meta as Record<string, unknown>;
  expect({ nav, adminHref, widgets, searchLinks }).toEqual({
    nav: expect.objectContaining({ href: "/app/files", requiresAuth: true, requiresRoles: ["user"] }),
    adminHref: undefined,
    widgets: undefined,
    searchLinks: undefined,
  });
  expect(app.meta.routes).toEqual(["/api/files", "/app/files", "/public/files"]);
});
