import { expect, test } from "bun:test";
import { z } from "zod";
import { type CodeReadModelRight, CodeReadModelRightSchema } from "./code-read-model";

const first = { id: "00000000-0000-4000-8000-000000000002", number: 2, at: "2026-10-01T09:00:00.000Z" };
const active = { id: "00000000-0000-4000-8000-000000000004", number: 4, at: "2026-10-03T09:00:00.000Z" };
const right: CodeReadModelRight = {
  operation: "grids.v2.record.update",
  title: "Update record",
  targetLabel: "Workshop",
  target: { type: "grids.v2_base", id: "workshop" },
  kind: "action",
  introduced: first,
  granted: { version: active, at: "2026-10-03T10:00:00.000Z", by: { name: "Alex Example" } },
  revoked: { version: active, at: "2026-10-04T10:00:00.000Z", by: null },
  removedIn: null,
  policy: "admin",
};
const published = z.toJSONSchema(CodeReadModelRightSchema, { io: "output" });
const restored = z.fromJSONSchema(published);

test("shared version facts retain distinct introduction, approval, revocation and removal through the registry schema", () => {
  expect(published.$defs).toHaveProperty("CodeRightVersion");
  for (const value of [right, { ...right, removedIn: active }, { ...right, introduced: null, granted: null, revoked: null }]) {
    expect(restored.parse(value)).toEqual(CodeReadModelRightSchema.parse(value));
  }
});

test("registry references retain strict version and deciding-person validation", () => {
  for (const value of [
    { ...right, introduced: { ...first, number: 0 } },
    { ...right, removedIn: { ...active, id: "invalid" } },
    { ...right, granted: { ...right.granted, version: { ...active, at: "invalid" } } },
    { ...right, revoked: { ...right.revoked, version: { ...active, number: 0 } } },
    { ...right, revoked: { ...right.revoked, by: { name: "Alex Example", privateId: "hidden" } } },
  ]) {
    expect(CodeReadModelRightSchema.safeParse(value).success).toBe(false);
    expect(restored.safeParse(value).success).toBe(false);
  }
});
