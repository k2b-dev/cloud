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
    .filter(({ method }) => method !== "ALL")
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

test("the application has an API and shows nowhere to a person", () => {
  const { nav, adminHref, widgets, searchLinks } = app.meta as Record<string, unknown>;
  expect({ nav, adminHref, widgets, searchLinks }).toEqual({
    nav: undefined,
    adminHref: undefined,
    widgets: undefined,
    searchLinks: undefined,
  });
  expect(app.meta.routes?.every((route) => route.startsWith("/api/files") || route.startsWith("/public/files"))).toBe(true);
});
