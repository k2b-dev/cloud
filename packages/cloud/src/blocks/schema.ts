import { chartNumberFormatSchema, chartSchema } from "@k2b/editor/chart-schema";
import { z } from "zod";
import { CODE_REQUEST_LIMITS } from "../code/request-limits";
import { CAPABILITY_MAX_REVIEW_CONTENT_BYTES } from "../contracts/capability-limits";
import { CloudResourceReferenceSchema } from "../contracts/resource-reference";
import { formMoment, isFormDay } from "./form-dates";

/** Initial SSR rendering budget. The tree takes at most half of the response envelope. */
export const BLOCK_LIMITS = Object.freeze({
  bytes: CODE_REQUEST_LIMITS.responseBytes / 2,
  depth: 12,
  nodes: 256,
  rows: 200,
  columns: 20,
  fields: 40,
  follow: 8,
  details: 100,
  stats: 6,
  trend: 60,
  // Charts take the measured contract of Gustav's chart renderer (CLOUD_AI_CHART_MAX_*): 8 series of 480 values, 3,840
  // marks; a daily series over a year fits. An explorer holds as many rows as its charts can draw marks.
  chartSeries: 8,
  chartValues: 480,
  chartMarks: 3840,
  explorerViews: 6,
});
const text = z.string().max(BLOCK_LIMITS.bytes);
const contentText = z.string().max(CAPABILITY_MAX_REVIEW_CONTENT_BYTES);
const label = z.string().min(1).max(200);
/** A name or a line of words in a block, such as a row's subtitle or a person's name. */
export const blockLabel = label;
const ownPath = z.string().min(1).max(CODE_REQUEST_LIMITS.urlBytes);
const scalar = z.union([text, z.number().finite(), z.boolean(), z.null()]);
const fieldName = z
  .string()
  .regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/)
  .refine((value) => !["_csrf", "constructor", "prototype", "__proto__"].includes(value));
export const CodePageFieldSchema = z
  .strictObject({
    name: fieldName,
    label,
    type: z.enum(["text", "email", "number", "textarea", "select", "checkbox", "scan"]),
    value: z.union([text, z.number().finite(), z.boolean()]).optional(),
    required: z.boolean().optional(),
    /** The Code's validation message after a submit, shown at the field. */
    error: z.string().min(1).max(500).optional(),
    options: z
      .array(z.strictObject({ value: text, label }))
      .max(BLOCK_LIMITS.rows)
      .optional(),
  })
  .superRefine((field, ctx) => {
    if ((field.type === "select") !== (field.options !== undefined))
      ctx.addIssue({ code: "custom", message: "Only select fields require options" });
    if (
      field.value !== undefined &&
      (field.type === "checkbox"
        ? typeof field.value !== "boolean"
        : field.type === "number"
          ? typeof field.value !== "number"
          : typeof field.value !== "string")
    )
      ctx.addIssue({ code: "custom", message: "Field value must match its type" });
  });
/** Use the current portable chart description. Its owner moves from editor to ui/charts with the chart lane. */
export const CodeChartDescriptionSchema = chartSchema({
  maxSeries: BLOCK_LIMITS.chartSeries,
  maxValues: BLOCK_LIMITS.chartValues,
  maxMarks: BLOCK_LIMITS.chartMarks,
});
export type CodeChartDescription = z.infer<typeof CodeChartDescriptionSchema>;
/** A Tabler icon class such as `ti ti-package`; a name only, never markup. */
export const blockIcon = z.string().regex(/^ti ti-[a-z0-9]+(?:-[a-z0-9]+)*$/);
/** Colours with meaning in @k2b/ui; the AI colour is not among them. */
export const blockColor = z.enum(["zinc", "blue", "emerald", "amber", "red"]);
/** A panel's share of the six grid columns; narrow pages give every panel more room, phones the whole row. */
const width = z.enum(["third", "half", "twoThirds", "full"]).optional();
/** A panel's content height: small 200 px, medium 300 px, large 400 px; a row of panels lines up when they share it. */
const height = z.enum(["sm", "md", "lg"]).optional();
/** Titles and labels as the shared description panels hold them. */
const panelTitle = z.string().min(1).max(160).regex(/\S/);
export const blockShortLabel = z.string().min(1).max(80).regex(/\S/);
const formField = { name: fieldName, label, required: z.boolean().optional(), hint: label.optional() };
const day = z.string().refine(isFormDay, "A day is a real date as YYYY-MM-DD");
const moment = z.string().refine((value) => formMoment(value) !== undefined, "A moment is an ISO date and time with Z or an offset");
export const ViewFormFieldSchema = z
  .discriminatedUnion("kind", [
    z.strictObject({
      ...formField,
      kind: z.literal("text"),
      /** Use the shared matcher. Never pass this raw to HTML input.pattern: its v-flag semantics differ. */
      pattern: z.string().max(200).optional(),
      /** String lengths count UTF-16 code units, as HTML maxlength does. */
      minLength: z.number().int().min(0).max(200).optional(),
      /** UTF-16 code units, as HTML maxlength. */
      maxLength: z.number().int().min(0).max(200).optional(),
      placeholder: label.optional(),
      value: z.string().max(200).optional(),
    }),
    z.strictObject({
      ...formField,
      kind: z.literal("multiline"),
      /** UTF-16 code units, as HTML maxlength. */
      maxLength: z.number().int().min(0).max(10_000).optional(),
      value: z.string().max(10_000).optional(),
    }),
    z.strictObject({
      ...formField,
      kind: z.literal("markdown"),
      /** UTF-16 code units, as HTML maxlength. */
      maxLength: z.number().int().min(0).max(10_000).optional(),
      value: z.string().max(10_000).optional(),
    }),
    z.strictObject({
      ...formField,
      kind: z.literal("number"),
      min: z.number().finite().optional(),
      max: z.number().finite().optional(),
      step: z.number().finite().positive().optional(),
      unit: blockShortLabel.optional(),
      value: z.number().finite().optional(),
    }),
    /** A day of the calendar, `YYYY-MM-DD` everywhere: the same for every reader, in no zone. Both limits are allowed days. */
    z.strictObject({ ...formField, kind: z.literal("date"), min: day.optional(), max: day.optional(), value: day.optional() }),
    /** One moment, entered and shown in the reader's zone. The app receives it as `YYYY-MM-DDTHH:mm:ss.sssZ`. */
    z.strictObject({
      ...formField,
      kind: z.literal("datetime"),
      min: moment.optional(),
      max: moment.optional(),
      value: moment.optional(),
    }),
    z.strictObject({
      ...formField,
      kind: z.literal("choice"),
      mode: z.enum(["one", "many"]),
      options: z
        .array(z.strictObject({ value: text, label }))
        .min(1)
        .max(BLOCK_LIMITS.rows),
      value: z.union([text, z.array(text).max(BLOCK_LIMITS.rows)]).optional(),
    }),
  ])
  .superRefine((field, ctx) => {
    if (field.kind === "text" && (field.minLength ?? 0) > (field.maxLength ?? 200))
      ctx.addIssue({ code: "custom", path: ["minLength"], message: "Minimum length exceeds maximum length" });
    if (field.kind === "number" && field.min !== undefined && field.max !== undefined && field.min > field.max)
      ctx.addIssue({ code: "custom", path: ["min"], message: "Minimum exceeds maximum" });
    if ((field.kind === "date" || field.kind === "datetime") && field.min !== undefined && field.max !== undefined) {
      const read = field.kind === "date" ? (limit: string) => limit : (limit: string) => formMoment(limit) ?? limit;
      if (read(field.min) > read(field.max)) ctx.addIssue({ code: "custom", path: ["min"], message: "Minimum exceeds maximum" });
    }
    if (field.kind === "choice" && new Set(field.options.map((option) => option.value)).size !== field.options.length)
      ctx.addIssue({ code: "custom", path: ["options"], message: "Option values must be unique" });
  });
export type ViewFormField = z.infer<typeof ViewFormFieldSchema>;
export const ViewFormSchema = z
  .strictObject({
    kind: z.literal("Form"),
    id: fieldName,
    title: label,
    description: text.optional(),
    fields: z.array(ViewFormFieldSchema).min(1).max(BLOCK_LIMITS.fields),
    submit: label,
    then: z.union([
      z.strictObject({
        query: z
          .string()
          .max(280)
          .regex(/^[a-z][a-z0-9-]*\.query\.[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/),
      }),
      z.strictObject({
        action: z
          .string()
          .max(280)
          .regex(/^[a-z][a-z0-9-]*\.action\.[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/),
      }),
    ]),
    input: z.record(fieldName, z.unknown()).optional(),
  })
  .superRefine((form, ctx) => {
    const names = new Set<string>();
    for (const [index, field] of form.fields.entries()) {
      if (names.has(field.name)) ctx.addIssue({ code: "custom", path: ["fields", index, "name"], message: "Duplicate field name" });
      names.add(field.name);
      if (form.input && Object.hasOwn(form.input, field.name))
        ctx.addIssue({ code: "custom", path: ["input", field.name], message: "Fixed input overlaps a form field" });
    }
  });
export type ViewForm = z.infer<typeof ViewFormSchema>;
/** A table's number format; units belong in the column label, as the shared tables show them. */
const tableFormat = z
  .strictObject({
    style: z.enum(["number", "percent", "currency"]).optional(),
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/)
      .optional(),
    decimals: z.number().int().min(0).max(10).optional(),
    compact: z.boolean().optional(),
  })
  .refine((format) => (format.style === "currency") === (format.currency !== undefined), "A currency format names its currency.");
const numberFormat = chartNumberFormatSchema();
/** One key figure: its value, how it changed and what it compares with, as the shared key-figure tiles show it. */
const stat = z.strictObject({
  label: blockShortLabel,
  value: z.union([z.number().finite(), blockShortLabel, z.null()]),
  format: numberFormat.optional(),
  icon: blockIcon.optional(),
  /** The colour of `icon`'s chip. */
  tone: blockColor.optional(),
  /** Change since the comparison: a share (0.082 is 8.2 %) or, with `unit: "points"`, percentage points. */
  delta: z
    .strictObject({ value: z.number().finite(), unit: z.literal("points").optional(), better: z.enum(["up", "down"]).optional() })
    .optional(),
  compare: z.strictObject({ label: blockShortLabel, value: z.number().finite() }).optional(),
  /** One quiet line under the figure, such as "your share" or "debited on 28.11.". */
  note: blockShortLabel.optional(),
  trend: z.array(z.number().finite()).max(BLOCK_LIMITS.trend).optional(),
});
const pageLeaf = z.discriminatedUnion("kind", [
  /** `format: "markdown"` draws the text through Cloud's safe Markdown renderer: no raw HTML, no remote images. */
  z.strictObject({ kind: z.literal("Text"), text, format: z.literal("markdown").optional() }),
  z.strictObject({ kind: z.literal("Heading"), text: label, level: z.union([z.literal(2), z.literal(3), z.literal(4)]).optional() }),
  z.strictObject({
    kind: z.literal("Table"),
    title: panelTitle,
    subtitle: z.string().min(1).max(300).optional(),
    columns: z
      .array(
        z.strictObject({
          key: fieldName,
          label: blockShortLabel,
          /** What the column holds; it decides alignment, text and sorting. A status shows a badge from `states`. */
          type: z.enum(["text", "number", "date", "status", "bar", "amount", "flow", "delta"]).optional(),
          format: tableFormat.optional(),
          states: z
            .record(
              fieldName,
              z.strictObject({
                label: blockShortLabel,
                tone: z.enum(["info", "ok", "warning", "error", "degraded", "running", "neutral"]),
              }),
            )
            .optional(),
          /** Columns that give way first on a narrow screen: 3 below 560 px, then 2 below 420 px. */
          priority: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(),
        }),
      )
      .min(1)
      .max(BLOCK_LIMITS.columns),
    rows: z.array(z.record(z.string(), scalar)).max(BLOCK_LIMITS.rows),
    /** Shown instead of rows when there are none. */
    empty: label.optional(),
    /** A search field in the panel's head; the reader's query stays in the browser. */
    search: z.boolean().optional(),
    width,
  }),
  z.strictObject({
    kind: z.literal("Form"),
    title: label,
    action: ownPath,
    fields: z.array(CodePageFieldSchema).min(1).max(BLOCK_LIMITS.fields),
    submit: label,
    width,
  }),
  z.strictObject({
    kind: z.literal("Detail"),
    title: panelTitle,
    items: z
      .array(z.strictObject({ label: blockShortLabel, value: scalar, format: numberFormat.optional() }))
      .min(1)
      .max(BLOCK_LIMITS.details),
    width,
    height,
  }),
  /** A drawn chart, or, while there is nothing to draw, its title and what the empty frame says. */
  z.strictObject({
    kind: z.literal("Chart"),
    description: CodeChartDescriptionSchema.optional(),
    title: panelTitle.optional(),
    empty: label.optional(),
    width,
    height,
  }),
  z.strictObject({ kind: z.literal("Stats"), items: z.array(stat).min(1).max(BLOCK_LIMITS.stats) }),
  z.strictObject({ kind: z.literal("Link"), label, href: ownPath }),
  z.strictObject({ kind: z.literal("Button"), label, action: ownPath, values: z.record(fieldName, text).optional() }),
  z.strictObject({
    kind: z.literal("Notice"),
    tone: z.enum(["info", "success", "warning", "danger"]),
    title: label,
    text: text.optional(),
  }),
]);
type CodePageSection = {
  kind: "Section";
  title: string;
  description?: string;
  icon?: string;
  color?: z.infer<typeof blockColor>;
  children: CodePageNode[];
};
export type CodePageNode = z.infer<typeof pageLeaf> | CodePageSection;
export const CodePageNodeSchema: z.ZodType<CodePageNode> = z.lazy(() =>
  z.union([
    pageLeaf,
    z.strictObject({
      kind: z.literal("Section"),
      title: label,
      description: label.optional(),
      icon: blockIcon.optional(),
      color: blockColor.optional(),
      children: z.array(CodePageNodeSchema).max(BLOCK_LIMITS.nodes),
    }),
  ]),
);

export { BLOCK_LIMITS as CODE_PAGE_LIMITS };

/** Literal own-property paths, never expressions or prototype traversal. */
export const BlockPathSchema = z
  .array(
    z
      .string()
      .max(500)
      .refine((key) => !["__proto__", "constructor", "prototype"].includes(key)),
  )
  .max(16);
export const BlockBindingSchema = z.strictObject({ from: BlockPathSchema });
export type BlockBinding = z.infer<typeof BlockBindingSchema>;
const collection = z.array(z.unknown()).max(BLOCK_LIMITS.rows);
const states = z.record(
  fieldName,
  z.strictObject({ label: blockShortLabel, tone: z.enum(["info", "ok", "warning", "error", "degraded", "running", "neutral"]) }),
);
const detailItem = z.strictObject({
  label: blockShortLabel,
  value: z.union([contentText, z.number().finite(), z.boolean(), z.null()]),
  before: z.union([contentText, z.number().finite(), z.boolean(), z.null()]).optional(),
  format: numberFormat.optional(),
  type: z.literal("status").optional(),
  states: states.optional(),
});
const table = pageLeaf.options[2].extend({
  columns: z
    .array(
      pageLeaf.options[2].shape.columns.element
        .extend({
          key: fieldName.optional(),
          path: BlockPathSchema.optional(),
          /** `ref`: a Cloud object `{ type, id, title? }`, shown by its name for the reader and opened through Cloud. */
          type: z.enum(["text", "number", "date", "datetime", "status", "bar", "amount", "flow", "delta", "ref"]).optional(),
        })
        .refine((column) => (column.key !== undefined) !== (column.path !== undefined), "A column names exactly one key or path"),
    )
    .min(1)
    .max(BLOCK_LIMITS.columns),
  rows: collection,
  /** One more row under the rows, such as their sum; its cells follow the columns' paths and never sort with the rows. */
  footer: z.record(z.string(), z.unknown()).optional(),
  rowId: BlockPathSchema.optional(),
  rowHref: BlockPathSchema.optional(),
});
const detail = pageLeaf.options[4].extend({ items: z.array(detailItem).min(1).max(BLOCK_LIMITS.details) });
const cards = z.strictObject({
  kind: z.literal("Cards"),
  title: panelTitle,
  items: collection,
  card: z.strictObject({
    id: BlockPathSchema,
    title: BlockPathSchema,
    subtitle: BlockPathSchema.optional(),
    image: BlockPathSchema.optional(),
    imageAlt: BlockPathSchema.optional(),
    badges: BlockPathSchema.optional(),
    facts: z
      .array(z.strictObject({ label, value: BlockPathSchema }))
      .max(BLOCK_LIMITS.details)
      .optional(),
    rating: BlockPathSchema.optional(),
    price: BlockPathSchema.optional(),
    href: BlockPathSchema.optional(),
  }),
  choose: fieldName.optional(),
  empty: label.optional(),
  width,
});
const choice = z.strictObject({
  kind: z.literal("Choice"),
  id: fieldName,
  title: label,
  description: contentText.optional(),
  mode: z.enum(["one", "many"]),
  options: collection.min(1),
  option: z.strictObject({ id: BlockPathSchema, title: BlockPathSchema, subtitle: BlockPathSchema.optional() }),
  submit: label,
  // Qualified query identity is <app>.query.<local-id>. Core checks catalog existence and input later.
  then: z.strictObject({ query: z.string().max(280), input: z.record(fieldName, z.unknown()), field: fieldName }).optional(),
});
const draft = z.strictObject({
  kind: z.literal("Draft"),
  context: z
    .array(
      z.strictObject({
        label,
        value: z.union([
          contentText,
          z
            .array(
              z
                .strictObject({ name: label.optional(), address: label.optional() })
                .refine((person) => person.name !== undefined || person.address !== undefined),
            )
            .max(BLOCK_LIMITS.rows),
        ]),
      }),
    )
    .max(BLOCK_LIMITS.details)
    .optional(),
  fields: z
    .array(CodePageFieldSchema.safeExtend({ type: z.enum(["text", "textarea", "select"]), value: contentText.optional() }))
    .min(1)
    .max(BLOCK_LIMITS.fields),
});
/** A data colour as `#rrggbb`, such as the colour of a calendar; meaning stays with `blockColor` and states. */
export const blockDataColor = z.string().regex(/^#[0-9a-fA-F]{6}$/);
/** A short word or figure, such as "08:30", "3/4" or "8,4°". */
export const blockShort = z.string().min(1).max(24).regex(/\S/);
/** A day as a bar over whole hours: each span at its time and in its colour, `now` as a line. */
const timeline = z
  .strictObject({
    kind: z.literal("Timeline"),
    /** What the bar shows, in one sentence for a person who cannot see it. */
    label,
    from: z.number().int().min(0).max(23),
    to: z.number().int().min(1).max(24),
    /** Now in hours with a fraction, from the server, so the first picture and the browser agree. */
    now: z.number().min(0).max(24).optional(),
    spans: z
      .array(
        z
          .strictObject({
            start: z.number().min(0).max(24),
            end: z.number().min(0).max(24),
            label,
            color: blockDataColor.optional(),
          })
          .refine((span) => span.start < span.end, "A span starts before it ends"),
      )
      .max(48),
  })
  .refine((block) => block.from < block.to, "from must be before to");
/** The kinds for widgets: they stand in results and search previews, not in approvals or Code pages. */
export const WIDGET_BLOCK_KINDS: ReadonlySet<string> = new Set(["Timeline", "List", "Figure", "Ticks", "Status", "Links"]);
/** The fields each form of a list draws beside `id` and `title`; the mapping decides the form. */
const LIST_FORMS = {
  units: ["meta", "units", "href"],
  time: ["subtitle", "time", "color", "state", "people", "href"],
  rows: ["subtitle", "meta", "icon", "color", "person", "people", "href", "action"],
} as const;
/**
 * Rows of things, each with its title and, by what the mapping names, a lead (symbol, colour or face), a time in
 * front, a quiet note, people, filled units or one link-deed. Mappings are paths relative to each item, as in `Cards`.
 * A field its form does not draw is rejected.
 */
const list = z.strictObject({
  kind: z.literal("List"),
  title: panelTitle.optional(),
  items: collection,
  row: z
    .strictObject({
      id: BlockPathSchema,
      title: BlockPathSchema,
      subtitle: BlockPathSchema.optional(),
      /** A quiet note after the title, such as "vor 12 min". */
      meta: BlockPathSchema.optional(),
      /** A time in front of the row, such as "08:30": the row reads as an agenda entry. */
      time: BlockPathSchema.optional(),
      /** A Tabler icon class (`ti ti-notebook`) for the row's mark. */
      icon: BlockPathSchema.optional(),
      /** The item's data colour (`#rrggbb`), such as its calendar's. */
      color: BlockPathSchema.optional(),
      /** Beside `time` only: `past` is quieter, `current` (running now) is tinted. */
      state: BlockPathSchema.optional(),
      /** The name of the person the row is about: the row leads with their face. */
      person: BlockPathSchema.optional(),
      /** The names of the row's people, at most 8: a stack of faces at the end. */
      people: BlockPathSchema.optional(),
      /** `{ filled, total }` whole units, such as the staff of a shift: ticks and "3/4". */
      units: BlockPathSchema.optional(),
      href: BlockPathSchema.optional(),
      /** The one deed of each row: a framed link at its end, such as "Prüfen". */
      action: z.strictObject({ label: blockShort, href: BlockPathSchema }).optional(),
    })
    .superRefine((row, ctx) => {
      const form = row.units ? "units" : row.time ? "time" : "rows";
      const drawn: readonly string[] = ["id", "title", ...LIST_FORMS[form]];
      for (const [field, path] of Object.entries(row))
        if (path !== undefined && !drawn.includes(field))
          ctx.addIssue({ code: "custom", path: [field], message: `A list drawn by its ${form} does not show ${field}` });
    }),
  empty: label.optional(),
});
/** One figure that answers the question, big, with a symbol, a line of words, a range on its scale and a quiet foot. */
const figure = z.strictObject({
  kind: z.literal("Figure"),
  value: blockShort,
  icon: blockIcon.optional(),
  text: label.optional(),
  range: z
    .strictObject({
      min: z.number().finite(),
      max: z.number().finite(),
      low: z.number().finite(),
      high: z.number().finite(),
      label,
      /** Colours along the scale, such as blue when cold and green when mild. */
      stops: z
        .array(z.strictObject({ at: z.number().finite(), color: blockDataColor }))
        .max(8)
        .optional(),
    })
    .refine((range) => range.min < range.max, "min must be below max")
    // a share of the scale is computed from its length, so the length is a number too
    .refine((range) => Number.isFinite(range.max - range.min), "The scale is too long")
    .optional(),
  foot: label.optional(),
});
/** A history in equal slots, oldest first, such as the last 24 hours of a service. */
const ticks = z.strictObject({
  kind: z.literal("Ticks"),
  label,
  slots: z
    .array(z.enum(["ok", "warn", "bad", "none"]))
    .min(1)
    .max(96),
  foot: label.optional(),
});
/** One or a few states as a dot and words, such as "14 Dienste antworten". */
const status = z.strictObject({
  kind: z.literal("Status"),
  items: z
    .array(z.strictObject({ tone: z.enum(["ok", "warning", "error", "neutral"]), text: label }))
    .min(1)
    .max(BLOCK_LIMITS.stats),
});
/** A quiet line of places, each with its tinted mark, such as a person's shortcuts. */
const links = z.strictObject({
  kind: z.literal("Links"),
  label,
  items: z
    .array(z.strictObject({ label, href: ownPath, icon: blockIcon.optional(), color: blockDataColor.optional() }))
    .min(1)
    .max(24),
});
/** A column id of an explorer: free text as Gustav writes it, never a prototype key. */
const explorerId = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .refine((value) => !["__proto__", "constructor", "prototype"].includes(value));
/** A Cloud object in a reference cell: its type and id, and the title it carries for the reader. */
export const BlockReferenceSchema = CloudResourceReferenceSchema.pick({ type: true, id: true, title: true });
const explorerCell = z.union([text, z.number().finite(), z.null(), BlockReferenceSchema]);
const explorerAxes = { id: explorerId, label: blockShortLabel, x: explorerId };
const explorerYs = z.union([explorerId, z.array(explorerId).min(1).max(BLOCK_LIMITS.chartSeries)]);
/**
 * One dataset, several charts of it and the table of the rows shown, with an optional filter (a column whose values
 * the reader shows or hides), a step (a column the reader steps through, such as the year) and a comparison of two
 * steps. Rows are objects keyed by column id; their checks live in `./explorer`.
 */
const explorer = z.strictObject({
  kind: z.literal("Explorer"),
  title: panelTitle,
  subtitle: z.string().min(1).max(300).optional(),
  columns: z
    .array(
      z.strictObject({
        id: explorerId,
        label: blockShortLabel.optional(),
        type: z.enum(["text", "number", "date", "datetime", "ref"]),
        format: numberFormat.optional(),
      }),
    )
    .min(1)
    .max(BLOCK_LIMITS.columns),
  rows: z.array(z.record(z.string(), explorerCell)).max(BLOCK_LIMITS.chartMarks),
  views: z
    .array(
      z.discriminatedUnion("kind", [
        z.strictObject({ ...explorerAxes, kind: z.literal("bar"), y: explorerId }),
        z.strictObject({ ...explorerAxes, kind: z.literal("line"), y: explorerYs, series: explorerId.optional() }),
        z.strictObject({ ...explorerAxes, kind: z.literal("scatter"), y: explorerYs, series: explorerId.optional() }),
        z.strictObject({ ...explorerAxes, kind: z.literal("heatmap"), y: explorerId, value: explorerId }),
      ]),
    )
    .min(1)
    .max(BLOCK_LIMITS.explorerViews),
  controls: z.strictObject({ filter: explorerId.optional(), step: explorerId.optional(), compare: z.boolean().optional() }).optional(),
});
const sharedLeaves = [
  timeline,
  figure,
  ticks,
  status,
  links,
  pageLeaf.options[0].extend({ text: contentText }),
  pageLeaf.options[1],
  pageLeaf.options[3],
  pageLeaf.options[7],
  pageLeaf.options[8],
  pageLeaf.options[9].extend({ text: contentText.optional() }),
] as const;
const image = z.strictObject({
  kind: z.literal("Image"),
  src: z.string().min(1).max(8192),
  alt: contentText,
  ratio: z.number().finite().positive().optional(),
  caption: contentText.optional(),
});
const boundLeaf = z.union([
  ...sharedLeaves,
  ViewFormSchema,
  table,
  detail,
  pageLeaf.options[5],
  pageLeaf.options[6],
  cards,
  list,
  explorer,
  image,
  choice,
  draft,
]);
type BlockSection = {
  kind: "Section";
  title: string;
  description?: string;
  icon?: string;
  color?: z.infer<typeof blockColor>;
  children: Block[];
};
type BlockInputSection = {
  kind: "Section";
  title: string;
  description?: string;
  icon?: string;
  color?: z.infer<typeof blockColor>;
  children: BlockInput[];
};
export type Block = z.infer<typeof boundLeaf> | BlockSection;
const section = <T extends z.ZodType>(node: T) =>
  z.strictObject({
    kind: z.literal("Section"),
    title: label,
    description: label.optional(),
    icon: blockIcon.optional(),
    color: blockColor.optional(),
    children: z.array(node).max(BLOCK_LIMITS.nodes),
  });
export const BlockSchema: z.ZodType<Block> = z.lazy(() => z.union([boundLeaf, section(BlockSchema)]));

/** Chart bindings occupy only the chart's declared value/list positions; bind.ts checks those positions. */
type Bindable<T> = T extends readonly (infer V)[]
  ? Bindable<V>[] | BlockBinding
  : T extends object
    ? { [K in keyof T]: Bindable<T[K]> }
    : T;
export type BindableChartDescription = Bindable<CodeChartDescription>;
const inputLeaf = z.union([
  ...sharedLeaves,
  ViewFormSchema,
  table.extend({ rows: z.union([table.shape.rows, BlockBindingSchema]) }),
  detail.extend({ items: z.union([detail.shape.items, BlockBindingSchema]) }),
  pageLeaf.options[6].extend({ items: z.union([pageLeaf.options[6].shape.items, BlockBindingSchema]) }),
  cards.extend({ items: z.union([collection, BlockBindingSchema]) }),
  list.extend({ items: z.union([collection, BlockBindingSchema]) }),
  explorer.extend({ rows: z.union([explorer.shape.rows, BlockBindingSchema]) }),
  image,
  choice.extend({ options: z.union([choice.shape.options, BlockBindingSchema]) }),
  draft,
  pageLeaf.options[5].extend({
    description: z
      .custom<BindableChartDescription>((value) => value !== null && typeof value === "object" && !Array.isArray(value))
      .optional(),
  }),
]);

export type BlockInput = z.infer<typeof inputLeaf> | BlockInputSection;
export const BlockInputSchema: z.ZodType<BlockInput> = z.lazy(() => z.union([inputLeaf, section(BlockInputSchema)]));
export const BlockViewSchema = z.strictObject({ version: z.literal(1), blocks: z.array(BlockInputSchema).max(BLOCK_LIMITS.nodes) });
export const BoundBlockViewSchema = z.strictObject({ version: z.literal(1), blocks: z.array(BlockSchema).max(BLOCK_LIMITS.nodes) });
export type BlockView = z.infer<typeof BlockViewSchema>;
export type BoundBlockView = z.infer<typeof BoundBlockViewSchema>;
export type CodePageField = z.infer<typeof CodePageFieldSchema>;
