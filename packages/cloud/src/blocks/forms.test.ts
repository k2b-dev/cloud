import { describe, expect, test } from "bun:test";
import { compileFormPattern, formPatternError } from "./form-pattern";
import {
  BLOCK_LIMITS,
  type BoundBlockView,
  bindView,
  blocksSummary,
  blocksText,
  checkFormValues,
  FORM_ERROR_KEY,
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
  { ...name, kind: "date", min: "2027-02-01", max: "2027-02-28", value: "2027-02-01" },
  { ...name, kind: "datetime", min: "2027-02-01T09:00+01:00", max: "2027-02-28T17:00:00Z", value: "2027-02-01T08:00:00.000Z" },
];
const check = (field: ViewFormField, value: unknown) => checkFormValues({ ...form, fields: [field] }, { name: value });

describe("the days and moments a form accepts", () => {
  const [day, moment] = [fields[6]!, fields[7]!];
  const free = (kind: "date" | "datetime", value: unknown) => check({ ...name, kind }, value);

  test.each([
    ["2027-02-01", undefined],
    ["2027-02-28", undefined],
    ["2027-01-31", "too_small"],
    ["2027-03-01", "too_large"],
    ["2027-02-30", "type"],
    ["2027-02-15T00:00:00.000Z", "type"],
    ["2027-2-15", "type"],
    [" 2027-02-15", "type"],
    ["2027-02-15\n", "type"],
    [20270215, "type"],
    ["2".repeat(100_000), "type"],
  ] as const)("a day: %p is %p", (value, error) => {
    expect(check(day, value)).toEqual(error ? { ok: false, errors: { name: error } } : { ok: true, values: { name: String(value) } });
  });

  test.each([
    ["2027-02-01T08:00:00.000Z", "2027-02-01T08:00:00.000Z"],
    ["2027-02-01T09:00+01:00", "2027-02-01T08:00:00.000Z"],
    ["2027-02-28T17:00Z", "2027-02-28T17:00:00.000Z"],
    ["2027-02-15T23:30:15.5-05:00", "2027-02-16T04:30:15.500Z"],
  ])("a moment: %p reaches the app as %p", (value, input) => {
    expect(check(moment, value)).toEqual({ ok: true, values: { name: input } });
  });

  test.each([
    ["2027-02-01T07:59Z", "too_small"],
    ["2027-02-01T08:59+01:00", "too_small"],
    ["2027-02-28T17:01Z", "too_large"],
    ["2027-02-15T09:00", "type"],
    ["2027-02-15", "type"],
    ["2027-02-30T09:00Z", "type"],
    ["2027-02-15T24:00Z", "type"],
    ["2027-02-15T09:00z", "type"],
    ["2027-02-15 09:00Z", "type"],
    ["2027-02-15T09:00+25:00", "type"],
    ["2027-02-15T09:00Z[Europe/Berlin]", "type"],
    [1_802_682_000_000, "type"],
    [`2027-02-15T09:00:00.${"0".repeat(100_000)}Z`, "type"],
  ] as const)("a moment: %p is refused with %p", (value, error) => {
    expect(check(moment, value)).toEqual({ ok: false, errors: { name: error } });
  });

  test("a list, an object or a truth value is no day", () => {
    for (const kind of ["date", "datetime"] as const)
      for (const value of [["2027-02-15"], { day: "2027-02-15" }, true])
        expect(free(kind, value)).toEqual({ ok: false, errors: { name: "type" } });
  });

  test("leap days, the ends of the calendar and an empty field", () => {
    for (const real of ["2028-02-29", "2000-02-29", "0001-01-01", "9999-12-31"])
      expect(free("date", real)).toEqual({ ok: true, values: { name: real } });
    for (const none of ["2027-02-29", "1900-02-29", "2027-04-31", "2027-00-10", "2027-01-00", "10000-01-01"])
      expect(free("date", none)).toEqual({ ok: false, errors: { name: "type" } });
    // the offset would move them out of the years an ISO date writes with four digits
    for (const none of ["9999-12-31T23:30-01:00", "0000-01-01T00:30+01:00"])
      expect(free("datetime", none)).toEqual({ ok: false, errors: { name: "type" } });
    for (const kind of ["date", "datetime"] as const) {
      for (const empty of ["", null, undefined]) {
        expect(free(kind, empty)).toEqual({ ok: true, values: { name: null } });
        expect(check({ ...name, kind, required: true }, empty)).toEqual({ ok: false, errors: { name: "required" } });
      }
    }
  });
});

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
    { ...fields[6], value: "2027-02-30" },
    { ...fields[6], value: "2027-02-01T08:00:00Z" },
    { ...fields[6], value: "2027-01-31" },
    { ...fields[6], value: "2027-03-01" },
    { ...fields[6], value: "01.02.2027" },
    { ...fields[6], min: "2027-13-01" },
    { ...fields[6], max: "2027-02-29" },
    { ...fields[6], min: "2027-03-01", value: undefined },
    { ...fields[7], value: "2027-02-01T09:00" },
    { ...fields[7], value: "2027-02-30T09:00Z" },
    { ...fields[7], value: "2027-02-01" },
    { ...fields[7], value: "2027-02-01T07:59:59.999Z" },
    { ...fields[7], value: "2027-02-28T17:00:00.001Z" },
    { ...fields[7], min: "2027-02-28T17:30Z", value: undefined },
    // later on the clock, but earlier as a moment
    { ...fields[7], min: "2027-02-28T17:00Z", max: "2027-02-28T17:30+01:00", value: undefined },
    { ...fields[7], step: 60 },
    { ...fields[0], name: "constructor" },
    { ...fields[0], name: "__proto__" },
    { ...fields[0], hint: "" },
  ])("rejects invalid $kind definitions and initial values", (field) => {
    expect(() => validateBlocks([{ ...form, fields: [field] }], "result", ctx)).toThrow();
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
    expect(() => validateBlocks([{ ...form, fields: [{ ...name, kind: "text", pattern }] }], "result", ctx)).toThrow();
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
    expect(() => validateBlocks([{ ...form, fields: [{ ...field, value }] }], "result", ctx)).toThrow("blocks_form_value");
    expect(performance.now() - start).toBeLessThan(50);
    expect(() => validateBlocks([{ ...form, fields: [{ ...field, pattern: "^a$" }] }], "result", ctx)).toThrow(
      "always matches the whole value",
    );
  });
});

describe("submission values", () => {
  test.each([
    [1000, 0.01, 1000.01],
    [-5, 0.05, -4.95],
    [1e20, 1e-7, 1e20],
    [-1e15, 0.01, -999999999999999.9],
    [0, 1e-7, 3e-7],
    [1e-7, 1e-8, 1.2e-7],
    [0, 1e-300, 3e-300],
    [0, 5e-324, 1e-323],
    [-1e308, 1e308, 1e308],
  ])("checks decimal steps exactly from %s by %s", (min, step, value) => {
    expect(check({ ...name, kind: "number", min, step }, value)).toEqual({ ok: true, values: { name: value } });
  });
  test.each([
    [1000, 0.01, 1000.015],
    [-5, 0.05, -4.94],
    [0, 0.1, 0.30000000000000004],
    [0, 3, 1e308],
  ])("rejects decimal values off their exact step", (min, step, value) => {
    expect(check({ ...name, kind: "number", min, step }, value)).toEqual({ ok: false, errors: { name: "step" } });
  });
  test("string length bounds count UTF-16 code units", () => {
    expect(check({ ...name, kind: "text", minLength: 2, maxLength: 2, pattern: "." }, "😀")).toEqual({ ok: true, values: { name: "😀" } });
    expect(check({ ...name, kind: "text", maxLength: 1 }, "😀")).toEqual({ ok: false, errors: { name: "too_long" } });
  });
  test.each(["text", "multiline", "markdown", "choice"] as const)("normalizes empty optional %s to null", (kind) => {
    const field: ViewFormField =
      kind === "choice"
        ? { ...name, kind, mode: "one", options }
        : kind === "text"
          ? { ...name, kind, minLength: 5, pattern: "[A-Z]+" }
          : { ...name, kind };
    for (const value of ["", " \t\n "]) {
      expect(check(field, value)).toEqual({ ok: true, values: { name: null } });
      expect(check({ ...field, required: true }, value)).toEqual({ ok: false, errors: { name: "required" } });
    }
  });
  test("uses a reserved key for whole-payload errors, even when the form id is a field name", () => {
    expect(FORM_ERROR_KEY).toBe("$form");
    expect(checkFormValues({ ...form, id: "name" }, [])).toEqual({ ok: false, errors: { $form: "type" } });
  });
  test("terminal form choices show initial option labels", () => {
    expect(blocksText([{ ...form, fields: [{ ...name, kind: "choice", mode: "many", options, value: ["b", "a"] }] }])).toContain(
      "Name (choice): B, A",
    );
  });
  test("caps the per-view pattern work before testing initial values", () => {
    const pattern = "(?:.?){98}.*()";
    const bad: ViewForm = {
      ...form,
      fields: [
        { ...name, kind: "text", pattern },
        { ...name, name: "second", kind: "text", pattern },
        { ...name, name: "third", kind: "text", pattern: "a{99}" },
        { ...name, name: "last", kind: "text", pattern: "" },
      ],
    };
    expect(
      bad.fields.reduce(
        (sum, field) => sum + (field.kind === "text" && field.pattern !== undefined ? compileFormPattern(field.pattern).stateCount : 0),
        0,
      ),
    ).toBe(1001);
    expect(() => validateBlocks([bad], "result", ctx)).toThrow("blocks_limit");
  });
  test("budgets a worst-case full view and rejects repeated forms before semantic checks", () => {
    const patterns = ["(?:.?){98}.*()", "(?:.?){98}.*()", "(?:.?){11}.*()", ...Array.from({ length: 37 }, () => ".*")];
    const counts = patterns.map((source) => compileFormPattern(source).stateCount);
    expect(counts).toEqual([400, 400, 52, ...Array.from({ length: 37 }, () => 4)]);
    expect(counts.reduce((sum, n) => sum + n, 0)).toBe(1000);
    const worst: ViewForm = {
      ...form,
      fields: patterns.map((pattern, i) => ({ ...name, name: `f${i}`, kind: "text", pattern, value: "a".repeat(200) })),
    };
    const values = Object.fromEntries(worst.fields.map((field) => [field.name, field.value]));
    const start = performance.now();
    expect(validateBlocks([worst], "result", ctx)).toHaveLength(1);
    expect(checkFormValues(worst, values).ok).toBe(true);
    expect(performance.now() - start).toBeLessThan(250);
    const startBad = performance.now();
    expect(() =>
      validateBlocks(
        Array.from({ length: 5 }, () => ({
          ...worst,
          fields: worst.fields.map((field) => ({ ...field, pattern: "(?:.?){100}".repeat(4) })),
        })),
        "result",
        ctx,
      ),
    ).toThrow("blocks_host");
    expect(performance.now() - startBad).toBeLessThan(50);
  });
  test("binding parses only shapes; validation owns pattern compilation and initial checks", () => {
    const bad = { ...form, fields: [{ ...name, kind: "text", pattern: "^a$", value: "bad" }] };
    expect(() => bindView({ version: 1, blocks: [bad] }, {})).not.toThrow();
    expect(() => validateBlocks([bad], "result", ctx)).toThrow("always matches the whole value");
    const excess = { ...bad, fields: Array.from({ length: BLOCK_LIMITS.fields + 1 }, (_, i) => ({ ...bad.fields[0], name: `f${i}` })) };
    expect(() => validateBlocks([excess], "result", ctx)).toThrow("blocks_limit");
  });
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
    const dates = { f6: "2027-02-14", f7: "2027-02-14T08:00:00.000Z" };
    const values = { f0: "AB1234", f1: "  a\nb  ", f2: "**Hello**", f3: 0.3, f4: "a", f5: ["b", "a"], ...dates };
    const result = checkFormValues(all, values);
    expect(result).toEqual({ ok: true, values: { ...values, missing: null } });
    expect(check({ ...name, kind: "number", step: 0.1 }, 0.3).ok).toBe(true);
    expect(check({ ...name, kind: "number", min: 0.1, step: 0.2 }, 0.3).ok).toBe(true);
    expect(check({ ...name, kind: "text", required: true }, " a ")).toEqual({ ok: true, values: { name: " a " } });
    expect(checkFormValues(form, {})).toEqual({ ok: true, values: { name: null } });
    expect(checkFormValues(form, { name: null })).toEqual({ ok: true, values: { name: null } });
    expect(checkFormValues(form, { name: "" })).toEqual({ ok: true, values: { name: null } });
  });

  test("rejects unknown keys and invalid payloads without invoking getters or inheriting values", () => {
    expect(checkFormValues(form, { extra: "x" })).toEqual({ ok: false, errors: { extra: "unknown_field" } });
    expect(checkFormValues(form, JSON.parse('{"__proto__":"x"}'))).toEqual({
      ok: false,
      errors: JSON.parse('{"__proto__":"unknown_field"}'),
    });
    for (const values of [null, [], "text", 1, new Date("2026-01-01"), Object.create({ name: "inherited" })])
      expect(checkFormValues(form, values)).toEqual({ ok: false, errors: { [FORM_ERROR_KEY]: "type" } });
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
