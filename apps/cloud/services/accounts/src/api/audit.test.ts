import { expect, test } from "bun:test";
import { generateSpecs } from "hono-openapi";
import audit from "./audit";

test("the history endpoints document their filters, admin checks and list projections", async () => {
  const spec = await generateSpecs(audit);
  for (const [path, filter, field, omitted] of [
    ["/service-accounts", "search", "name", "kind"],
    ["/reminders", "status", "targetExpiryAt", "mail"],
    ["/deleted-accounts", "reason", "deletedAt", "meta"],
  ] as const) {
    const route = spec.paths?.[path]?.get;
    expect(route?.parameters).toContainEqual(expect.objectContaining({ name: filter, in: "query" }));
    expect(route?.responses?.["403"]).toBeDefined();
    const response = route?.responses?.["200"];
    const schema = response && "$ref" in response ? undefined : response?.content?.["application/json"]?.schema;
    expect(schema).toHaveProperty(`properties.items.items.properties.${field}`);
    expect(schema).not.toHaveProperty(`properties.items.items.properties.${omitted}`);
  }
});
