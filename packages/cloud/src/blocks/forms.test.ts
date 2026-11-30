import { describe, expect, test } from "bun:test";
import { formPatternError } from "./form-pattern";
import {
  BLOCK_LIMITS,
  type BoundBlockView,
  bindView,
  blocksSummary,
  blocksText,
  checkFormValues,
  type FormFieldError,
  formInput,
  type ViewForm,
  type ViewFormField,
  ViewFormFieldSchema,
  ViewFormSchema,
  validateBlocks,
} from "./index";
import { type CodePageNode, CodePageNodeSchema } from "./schema";
import { bindCheckedView } from "./view-schema-light";

const ctx = { appId: "catalog", appPrefixes: ["/app/catalog"] };
const name = { name: "name", label: "Name" };
const form: ViewForm = {
  kind: "Form",
  id: "search",
  title: "Find objects",
  submit: "Search",
  fields: [{ ...name, kind: "text" }],
  then: { query: "catalog.query.search" },
  input: { category: "vases" },
};
const options = [
  { value: "a", label: "A" },
  { value: "b", label: "B" },
];
const fields: ViewFormField[] = [
  { ...name, kind: "text", pattern: "[A-Z]{2}\\d{4}", minLength: 6, maxLength: 6, placeholder: "AB1234", value: "AB1234" },
  { ...name, kind: "multiline", maxLength: 100, value: "Line one\nLine two" },
  { ...name, kind: "markdown", maxLength: 100, value: "**Details**" },
  { ...name, kind: "number", min: 0.1, max: 1, step: 0.1, unit: "kg", value: 0.3 },
  { ...name, kind: "choice", mode: "one", options, value: "a" },
  { ...name, kind: "choice", mode: "many", options, value: ["a", "b"] },
];
const check = (field: ViewFormField, value: unknown) => checkFormValues({ ...form, fields: [field] }, { name: value });

describe("view form schema", () => {
  test.each(fields)("accepts a $kind field and its initial value", (field) => {
    expect(ViewFormFieldSchema.safeParse({ ...field, required: true, hint: "Enter a value" }).success).toBe(true);
    expect(ViewFormSchema.safeParse({ ...form, fields: [field] }).success).toBe(true);
  });

  test.each([
    { ...fields[0], value: "xx" },
    { ...fields[0], value: "AB12345" },
    { ...fields[0], value: "ab1234" },
    { ...fields[0], value: "      ", required: true },
    { ...fields[0], minLength: 7 },
    { ...fields[0], maxLength: 201 },
    { ...fields[0], minLength: -1 },
    { ...fields[1], value: "x".repeat(101) },
    { ...fields[1], maxLength: 10_001 },
    { ...fields[2], value: 1 },
    { ...fields[2], maxLength: 10_001 },
    { ...fields[3], value: -1 },
    { ...fields[3], value: 2 },
    { ...fields[3], value: 0.25 },
    { ...fields[3], min: 2 },
    { ...fields[3], step: 0 },
    { ...fields[3], step: -1 },
    { ...fields[3], value: Number.NaN },
    { ...fields[3], max: Number.POSITIVE_INFINITY },
    { ...fields[4], value: ["a"] },
    { ...fields[4], value: "c" },
    { ...fields[4], options: [] },
    { ...fields[4], options: [options[0], options[0]] },
    { ...fields[5], value: "a" },
    { ...fields[5], value: ["a", "a"] },
    { ...fields[5], value: ["c"] },
    { ...fields[5], value: [], required: true },
    { ...fields[0], name: "constructor" },
    { ...fields[0], name: "__proto__" },
    { ...fields[0], hint: "" },
  ])("rejects invalid $kind definitions and initial values", (field) => {
    expect(ViewFormFieldSchema.safeParse(field).success).toBe(false);
  });

  test("enforces form and collection bounds and disjoint fixed input", () => {
    for (const patch of [
      { fields: [] },
      { fields: [form.fields[0], form.fields[0]] },
      { input: { name: "fixed" } },
      { fields: Array.from({ length: BLOCK_LIMITS.fields + 1 }, (_, i) => ({ ...form.fields[0], name: `f${i}` })) },
      { then: {} },
      { then: { query: "catalog.query.search", action: "catalog.action.save" } },
      { then: { query: "catalog.action.save" } },
      { then: { action: "catalog.query.search" } },
      { then: { query: "catalog.query." } },
      { then: { query: "catalog.query.Search" } },
      { then: { action: "https://elsewhere/action" } },
      { action: "/app/catalog" },
    ])
      expect(ViewFormSchema.safeParse({ ...form, ...patch }).success).toBe(false);
    expect(ViewFormSchema.safeParse({ ...form, then: { action: "catalog.action.save-item" } }).success).toBe(true);
    expect(ViewFormSchema.safeParse({ ...form, input: undefined }).success).toBe(true);
    expect(
      ViewFormFieldSchema.safeParse({
        ...fields[4],
        options: Array.from({ length: BLOCK_LIMITS.rows + 1 }, (_, i) => ({ value: `${i}`, label: `${i}` })),
      }).success,
    ).toBe(false);
  });

  test("allows one form in results and previews, with a capability of the same app", () => {
    for (const host of ["result", "preview"] as const) {
      for (const then of [{ query: "catalog.query.search" }, { action: "catalog.action.save" }]) {
        expect(validateBlocks([{ ...form, then }], host, ctx)).toEqual([{ ...form, then }]);
      }
      for (const then of [{ query: "other.query.search" }, { action: "catalogue.action.save" }]) {
        expect(() => validateBlocks([{ ...form, then }], host, ctx)).toThrow("blocks_then_capability");
      }
      expect(() => validateBlocks([form, { kind: "Section", title: "More", children: [{ ...form, id: "second" }] }], host, ctx)).toThrow(
        "blocks_host",
      );
    }
    expect(() => validateBlocks([form], "review", ctx)).toThrow("blocks_host");
    expect(() => validateBlocks([form], "page", ctx)).toThrow("blocks_host");
  });

  test("Code pages keep their own forms and field types", () => {
    const pageForm = {
      kind: "Form",
      title: "Edit",
      action: "/code/c/edit",
      fields: [{ name: "email", label: "Email", type: "email" }],
      submit: "Save",
    } satisfies CodePageNode;
    expect(CodePageNodeSchema.safeParse(pageForm).success).toBe(true);
    expect(validateBlocks([pageForm], "page", { appId: "c", appPrefixes: [] })).toEqual([pageForm]);
    expect(() => validateBlocks([pageForm], "result", ctx)).toThrow("blocks_host");
    expect(CodePageNodeSchema.safeParse(form).success).toBe(false);
  });

  test("forms have no binding positions on the server or in the browser", () => {
    const literal = { ...form, input: { source: { from: ["literal"] } } };
    const view = { version: 1, blocks: [literal] };
    expect(bindView(view, {}).blocks).toEqual([literal]);
    expect(bindCheckedView(view, {}).blocks).toEqual([literal]);
    const nested = { version: 1, blocks: [{ kind: "Section", title: "Form", children: [literal] }] } satisfies BoundBlockView;
    expect(bindCheckedView(nested, {})).toEqual(nested);
    expect(() => bindView({ ...view, blocks: [{ ...form, fields: { from: ["fields"] } }] }, { fields: form.fields })).toThrow();
  });
});

describe("form patterns", () => {
  test.each([
    "[A-Z]{2}\\d{4}",
    "[a-z]+",
    "(?:ab)+",
    "(a|b)*",
    "[()+*?]+",
    "\\(a\\+\\)\\+",
    "(?:a+)-b+",
    "(a+)+",
    "(a|b*)*",
    "(?:x{2,})+",
    "((a+))?",
    "([a-z]+){2}",
    "(?:a+)?",
  ])("accepts %s", (pattern) => {
    expect(formPatternError(pattern)).toBeUndefined();
    expect(ViewFormFieldSchema.safeParse({ ...name, kind: "text", pattern }).success).toBe(true);
  });
  test.each([
    "(a)\\1",
    "(?<x>a)\\k<x>",
    "(?<=a)b",
    "(?<!a)b",
    "a(?=b)",
    "a(?!b)",
    "a".repeat(201),
    "[",
    "\\p{L}{2,}",
    "(?<part>[A-Z]+)-\\d+",
    "a{2,4}?",
    "^a$",
    "\\a",
    "a{101}",
    "(a{100}){100}",
  ])("rejects %s", (pattern) => {
    expect(formPatternError(pattern)).toBeDefined();
    expect(ViewFormFieldSchema.safeParse({ ...name, kind: "text", pattern }).success).toBe(false);
  });
  test("requires a whole-value match including any final newline", () => {
    const field: ViewFormField = { ...name, kind: "text", pattern: "[A-Z]{2}\\d{4}" };
    expect(check(field, "AB1234").ok).toBe(true);
    for (const value of ["xAB1234", "AB1234x", "AB1234\n"]) expect(check(field, value)).toEqual({ ok: false, errors: { name: "pattern" } });
  });
  test("submissions and initial values use the bounded matcher", () => {
    const field: ViewFormField = { ...name, kind: "text", pattern: "(a|aa)+b" };
    const value = "a".repeat(200);
    const start = performance.now();
    expect(check(field, value)).toEqual({ ok: false, errors: { name: "pattern" } });
    expect(ViewFormFieldSchema.safeParse({ ...field, value }).success).toBe(false);
    expect(performance.now() - start).toBeLessThan(50);
    const result = ViewFormFieldSchema.safeParse({ ...field, pattern: "^a$" });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.issues[0]?.message).toContain("always matches the whole value");
  });
});

describe("submission values", () => {
  test.each(
    (
      [
        [{ ...name, kind: "text", required: true }, undefined, "required"],
        [{ ...name, kind: "text", required: true }, " \n ", "required"],
        [{ ...name, kind: "text" }, 1, "type"],
        [{ ...name, kind: "text", pattern: "[A-Z]+" }, "lower", "pattern"],
        [{ ...name, kind: "text", minLength: 3 }, "ab", "too_short"],
        [{ ...name, kind: "text", maxLength: 2 }, "abc", "too_long"],
        [{ ...name, kind: "text" }, "x".repeat(201), "too_long"],
        [{ ...name, kind: "multiline" }, "x".repeat(10_001), "too_long"],
        [{ ...name, kind: "markdown" }, "x".repeat(10_001), "too_long"],
        [{ ...name, kind: "number", required: true }, null, "required"],
        [{ ...name, kind: "number" }, "1", "type"],
        [{ ...name, kind: "number" }, Number.NaN, "type"],
        [{ ...name, kind: "number" }, Number.POSITIVE_INFINITY, "type"],
        [{ ...name, kind: "number", min: 1 }, 0, "too_small"],
        [{ ...name, kind: "number", max: 1 }, 2, "too_large"],
        [{ ...name, kind: "number", step: 0.1 }, 0.25, "step"],
        [{ ...name, kind: "choice", mode: "one", options }, "c", "option"],
        [{ ...name, kind: "choice", mode: "one", options }, ["a"], "type"],
        [{ ...name, kind: "choice", mode: "many", options }, "a", "type"],
        [{ ...name, kind: "choice", mode: "many", options }, [1], "type"],
        [{ ...name, kind: "choice", mode: "many", options }, ["a", "a"], "option"],
        [{ ...name, kind: "choice", mode: "many", options }, ["c"], "option"],
        [{ ...name, kind: "choice", mode: "many", options, required: true }, [], "required"],
      ] satisfies [ViewFormField, unknown, FormFieldError][]
    ).map(([field, value, error]) => ({ field, value, error })),
  )("checks $field.kind: $error", ({ field, value, error }) => {
    expect(check(field, value)).toEqual({ ok: false, errors: { name: error } });
  });

  test("preserves strings and choices, accepts JSON numbers, and makes missing optional values null", () => {
    const all: ViewForm = {
      ...form,
      fields: fields.map((field, i) => ({ ...field, name: `f${i}` })).concat({ kind: "text", name: "missing", label: "Optional" }),
    };
    const values = { f0: "AB1234", f1: "  a\nb  ", f2: "**Hello**", f3: 0.3, f4: "a", f5: ["b", "a"] };
    const result = checkFormValues(all, values);
    expect(result).toEqual({ ok: true, values: { ...values, missing: null } });
    expect(check({ ...name, kind: "number", step: 0.1 }, 0.3).ok).toBe(true);
    expect(check({ ...name, kind: "number", min: 0.1, step: 0.2 }, 0.3).ok).toBe(true);
    expect(check({ ...name, kind: "text", required: true }, " a ")).toEqual({ ok: true, values: { name: " a " } });
    expect(checkFormValues(form, {})).toEqual({ ok: true, values: { name: null } });
    expect(checkFormValues(form, { name: null })).toEqual({ ok: true, values: { name: null } });
    expect(checkFormValues(form, { name: "" })).toEqual({ ok: true, values: { name: "" } });
  });

  test("rejects unknown keys and invalid payloads without invoking getters or inheriting values", () => {
    expect(checkFormValues(form, { extra: "x" })).toEqual({ ok: false, errors: { extra: "unknown_field" } });
    expect(checkFormValues(form, JSON.parse('{"__proto__":"x"}'))).toEqual({
      ok: false,
      errors: JSON.parse('{"__proto__":"unknown_field"}'),
    });
    for (const values of [null, [], "text", 1, new Date("2026-01-01"), Object.create({ name: "inherited" })])
      expect(checkFormValues(form, values)).toEqual({ ok: false, errors: { search: "type" } });
    const values = Object.defineProperty({}, "name", {
      enumerable: true,
      get: () => {
        throw new Error("must not run");
      },
    });
    expect(checkFormValues(form, values)).toEqual({ ok: false, errors: { name: "type" } });
  });

  test("merges fixed input with the checked values without mutating either", () => {
    const values = { name: "Vase", missing: null };
    expect(formInput(form, values)).toEqual({ category: "vases", ...values });
    expect(formInput({ ...form, input: undefined }, values)).toEqual(values);
    expect(form.input).toEqual({ category: "vases" });
    expect(values).toEqual({ name: "Vase", missing: null });
  });

  test("terminals and the model describe the open form", () => {
    const shown: ViewForm = {
      ...form,
      description: "Choose the search details",
      fields: [
        { ...name, kind: "text", value: "Vase" },
        { name: "count", label: "Count", kind: "number" },
      ],
    };
    expect(blocksText([shown])).toBe("Find objects\nChoose the search details\nName (text): Vase\nCount (number): —\nSearch");
    expect(blocksSummary([{ kind: "Section", title: "Search", children: [shown] }])).toBe('Shown: open form "Find objects" (2 fields)');
  });
});
