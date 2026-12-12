import { expectTypeOf } from "bun:test";
import { err, fail } from "@k2b/stdlib";

type AppMessageArgs = {
  "common.itemMissing": undefined;
  "common.denied": void;
  "common.labelLength": { max: number };
  "common.choice": { choices: string[] };
};

declare module "@k2b/stdlib" {
  interface ErrorCatalog extends AppMessageArgs {}
}

const missing = err.notFound({ key: "common.itemMissing" });
expectTypeOf(missing.key).toEqualTypeOf<"common.itemMissing">();
expectTypeOf(missing.params).toEqualTypeOf<undefined>();
fail(err.forbidden({ key: "common.denied" }));
const invalid = err.badInput({ key: "common.labelLength", params: { max: 100 }, message: "Too long" });
expectTypeOf(invalid.code).toEqualTypeOf<"BAD_INPUT">();
expectTypeOf(invalid.key).toEqualTypeOf<"common.labelLength">();
expectTypeOf(invalid.params).toEqualTypeOf<{ max: number }>();
fail(invalid);
expectTypeOf(err.notFound("Item")).toEqualTypeOf<{ code: "NOT_FOUND"; message: string; status: 404 }>();
err.forbidden();

// @ts-expect-error The key must exist in the application catalog.
err.badInput({ key: "common.lableLength", params: { max: 100 } });
// @ts-expect-error The label length message needs parameters.
err.badInput({ key: "common.labelLength" });
// @ts-expect-error The maximum must be a number.
err.badInput({ key: "common.labelLength", params: { max: "100" } });
// @ts-expect-error Parameters for a different key are invalid.
err.badInput({ key: "common.labelLength", params: { choices: ["a"] } });
// @ts-expect-error The catalog sets the complete parameter shape.
err.badInput({ key: "common.labelLength", params: { max: 100, extra: true } });
declare const key: "common.labelLength" | "common.choice";
// @ts-expect-error The key could require choices instead of a maximum.
err.badInput({ key, params: { max: 100 } });
// @ts-expect-error An undefined entry takes no parameters.
err.notFound({ key: "common.itemMissing", params: {} });
// @ts-expect-error A void entry takes no parameters.
err.forbidden({ key: "common.denied", params: { max: 100 } });
