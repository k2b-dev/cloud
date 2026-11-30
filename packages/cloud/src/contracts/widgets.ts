import { z } from "zod";
import type { BoundBlockView } from "../blocks/schema";
import { CAPABILITY_QUALIFIED_ID_MAX_LENGTH, CLOUD_RESOURCE_ID_MAX_LENGTH, type CloudResourceRef } from "./resource-reference";

/**
 * Widget JSON contract — what an app's widget endpoint must return when the
 * dashboard fetches it. Each block maps 1:1 to a `<Widget*>` SolidJS component
 * (see the portable `@k2b/ui` widget primitives).
 *
 * The dashboard sends the user's credential only to Core. Core calls the
 * framework-owned target handler with an exact invocation; the handler remains
 * responsible for permission gating:
 *   - `200` + body  → render
 *   - `403`         → list as unavailable at the user's access level
 *   - `204`         → skip silently because there is no content
 *   - anything else → log and render an error placeholder
 */

export const WIDGET_MAX_RESPONSE_BYTES = 128 * 1024;

const WidgetTextSchema = z.string().max(10_000);
const WidgetLabelSchema = z.string().max(500);
const WidgetIconSchema = z.string().max(120);
const WidgetClassSchema = z.string().max(500);
const isSafeWidgetHref = (value: string): boolean => {
  if (/[\\\u0000-\u001f\u007f-\u009f]/u.test(value)) return false;
  try {
    const url = new URL(value, "https://cloud.invalid");
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
};
const WidgetHrefSchema = z
  .string()
  .min(1)
  .max(2048)
  .refine(isSafeWidgetHref, "Widget links must be relative paths or HTTP(S) URLs without control characters or backslashes");

export const WidgetToneSchema = z.enum(["emerald", "amber", "red", "blue", "zinc"]);
export type WidgetTone = z.infer<typeof WidgetToneSchema>;

/** @deprecated The dashboard no longer has zones; declare `sizes` and `defaultSize` instead. */
export type DashboardWidgetZone = "focus" | "overview" | "context";
/** @deprecated The dashboard no longer has spans; declare `sizes` and `defaultSize` instead. */
export type DashboardWidgetSpan = "standard" | "wide";

/**
 * @deprecated The dashboard has no zones or widths any more. Declare `sizes` and `defaultSize` on the widget instead;
 * the dashboard reads this recommendation only to convert a board saved before sizes existed.
 */
export type DashboardWidgetPresentation = {
  defaultZone?: DashboardWidgetZone;
  defaultSpan?: DashboardWidgetSpan;
};

/**
 * The three sizes a widget can take on the dashboard board, which has four columns on wider screens and two on
 * phones: `small` is one column and one row, `medium` two columns and one row, and `large` two columns and two rows.
 * On a phone, `small` takes half the width and `medium` and `large` the full width.
 */
export const DASHBOARD_WIDGET_SIZES = ["small", "medium", "large"] as const;
export type DashboardWidgetSize = (typeof DASHBOARD_WIDGET_SIZES)[number];

/** Longest declared widget title, in characters, the same bound as a shortcut title. */
export const WIDGET_TITLE_MAX_LENGTH = 80;
/** Longest declared widget description, in characters: one sentence in the widget gallery. */
export const WIDGET_DESCRIPTION_MAX_LENGTH = 200;
/**
 * Core signs `widget.read:<widgetId>`; the invocation token's OperationSchema limits operations to 200 characters
 * matching /^[a-z][a-z0-9:._-]*$/ (services/identity/invocation-token.ts). Longer IDs or other characters cannot be invoked.
 */
export const WIDGET_ID_MAX_LENGTH = 188;
/** `<appId>/<widgetId>`; the invocation token's audience rule limits app IDs to 80 characters. */
export const WIDGET_KEY_MAX_LENGTH = 80 + 1 + WIDGET_ID_MAX_LENGTH;

/** Maximum settings a widget can declare. */
export const WIDGET_SETTINGS_MAX_FIELDS = 4;
/** Maximum setting name length, matching /^[a-z][a-zA-Z0-9]{0,31}$/. */
export const WIDGET_SETTING_NAME_MAX_LENGTH = 32;
/** Maximum options in a choice setting; at least one is required. */
export const WIDGET_SETTING_MAX_OPTIONS = 6;
/** Maximum text setting length, also used when no maxLength is declared. */
export const WIDGET_SETTING_TEXT_MAX_LENGTH = 200;
/** Maximum board entries in one widget stream request. */
export const WIDGET_REQUEST_MAX_ENTRIES = 100;
/** Maximum board entry identifier length, in characters. */
export const WIDGET_REQUEST_MAX_ID_LENGTH = 120;
const jsonCodeUnitMaxBytes = "\\u001f".length;
const resourceRefMaxBytes =
  '{"type":"","id":""}'.length + CAPABILITY_QUALIFIED_ID_MAX_LENGTH + CLOUD_RESOURCE_ID_MAX_LENGTH * jsonCodeUnitMaxBytes;
const settingMemberMaxBytes = '"":'.length + WIDGET_SETTING_NAME_MAX_LENGTH + resourceRefMaxBytes;
const settingsMaxBytes = "{}".length + WIDGET_SETTINGS_MAX_FIELDS * settingMemberMaxBytes + (WIDGET_SETTINGS_MAX_FIELDS - 1) * ",".length;
const sizeNameMaxBytes = Math.max(...DASHBOARD_WIDGET_SIZES.map((size) => size.length));
const requestEntryMaxBytes =
  '{"id":"","key":"","size":"","settings":}'.length +
  WIDGET_REQUEST_MAX_ID_LENGTH * jsonCodeUnitMaxBytes +
  WIDGET_KEY_MAX_LENGTH +
  sizeNameMaxBytes +
  settingsMaxBytes;
/**
 * Largest compact JSON POST body in UTF-8: 100 entries with maximum IDs, keys, size names and four settings.
 * Free-form entry and resource IDs need up to six bytes per UTF-16 code unit (e.g. `\u001f`); keys, size names,
 * setting names and resource types are ASCII. A resource reference is larger than 200 text characters at six bytes
 * each. Include every object's punctuation and the commas between entries and settings.
 */
export const WIDGET_REQUEST_MAX_BYTES =
  '{"widgets":['.length + WIDGET_REQUEST_MAX_ENTRIES * requestEntryMaxBytes + (WIDGET_REQUEST_MAX_ENTRIES - 1) * ",".length + "]}".length;

/** A widget's editable setting; resource values carry identity, never authorization. */
export type WidgetSettingField =
  | { kind: "choice"; label: string; options: readonly { label: string; value: string }[]; default?: string }
  | { kind: "resource"; label: string; type: string; default?: string }
  | { kind: "toggle"; label: string; default?: boolean }
  | { kind: "text"; label: string; placeholder?: string; maxLength?: number; default?: string };
/** Settings keyed by input field names, shared by discovery and request validation. */
export type WidgetSettingsDeclaration = Readonly<Record<string, WidgetSettingField>>;
/** A validated setting value; a handler must still authorize every resource reference. */
export type WidgetSettingValue = string | boolean | CloudResourceRef;
/** Validated widget settings; handlers must also work when values are missing. */
export type WidgetSettings = Readonly<Record<string, WidgetSettingValue>>;

export const isDashboardWidgetSize = (value: unknown): value is DashboardWidgetSize =>
  DASHBOARD_WIDGET_SIZES.some((size) => size === value);

/**
 * The sizes a widget offers and the size it starts with. A widget that declares no valid size offers only `large`,
 * the height every widget had before sizes existed; without a valid `defaultSize`, it starts at its largest size.
 */
export const resolveWidgetSizes = (declaration: {
  sizes?: readonly unknown[];
  defaultSize?: unknown;
}): { sizes: DashboardWidgetSize[]; defaultSize: DashboardWidgetSize } => {
  const declared = DASHBOARD_WIDGET_SIZES.filter((size) => declaration.sizes?.includes(size));
  const sizes: DashboardWidgetSize[] = declared.length > 0 ? declared : ["large"];
  const defaultSize =
    isDashboardWidgetSize(declaration.defaultSize) && sizes.includes(declaration.defaultSize) ? declaration.defaultSize : sizes.at(-1)!;
  return { sizes, defaultSize };
};

/** `requested` when the widget offers it, otherwise the widget's default size. */
export const fitWidgetSize = (
  requested: unknown,
  widget: { sizes: readonly DashboardWidgetSize[]; defaultSize: DashboardWidgetSize },
): DashboardWidgetSize => (isDashboardWidgetSize(requested) && widget.sizes.includes(requested) ? requested : widget.defaultSize);

/**
 * What the dashboard asks a widget handler for, read with `getWidgetRequest(c)`. Settings are validated against the
 * declaration; handlers must still authorize every chosen resource and work without settings.
 */
export type WidgetRequest = {
  /** The size the widget is shown in, always one the widget declares. */
  size: DashboardWidgetSize;
  /** Declared, validated values with choice and toggle defaults filled. */
  settings: WidgetSettings;
};

export const WidgetAccentSchema = z
  .object({
    tone: WidgetToneSchema,
    icon: WidgetIconSchema,
    text: WidgetLabelSchema.optional(),
  })
  .strip();

export type WidgetAccent = z.infer<typeof WidgetAccentSchema>;

export const WidgetStatBlockSchema = z
  .object({
    kind: z.literal("stat"),
    value: z.union([WidgetTextSchema, z.number()]),
    label: WidgetLabelSchema,
    sub: WidgetTextSchema.optional(),
    valueClass: WidgetClassSchema.optional(),
    accent: WidgetAccentSchema.optional(),
    grow: z.boolean().optional(),
  })
  .strip();
export type WidgetStatBlock = z.infer<typeof WidgetStatBlockSchema>;

/** A data colour as `#rrggbb`, such as the colour of an appointment's calendar. */
const WidgetColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/);
/** A short word or figure, such as "08:30", "3/4" or "8,4°". */
const WidgetShortSchema = z.string().max(24);

export const WidgetListItemSchema = z
  .object({
    icon: WidgetIconSchema.optional(),
    iconTone: WidgetToneSchema.optional(),
    label: WidgetLabelSchema,
    sub: WidgetTextSchema.optional(),
    meta: WidgetLabelSchema.optional(),
    href: WidgetHrefSchema.optional(),
    /** The time the entry starts, such as "08:30"; the row leads with it. */
    time: WidgetShortSchema.optional(),
    /** The entry's own data colour, such as its calendar's; its mark takes it. */
    color: WidgetColorSchema.optional(),
    /** `past` is quieter, `current` (running now) is tinted. */
    state: z.enum(["past", "current"]).optional(),
    /** The person the entry is about, such as who asks for an account: the row leads with their face. */
    person: z.object({ name: WidgetLabelSchema }).strip().optional(),
    /** The people of the entry, at most 8; the row shows them as a stack. */
    people: z
      .array(z.object({ name: WidgetLabelSchema }).strip())
      .max(8)
      .optional(),
    /** Whole units of something filled out of a total, such as the staff of a shift: ticks and "3/4". */
    units: z
      .object({ filled: z.number().int().min(0).max(24), total: z.number().int().min(1).max(24) })
      .strip()
      .refine((units) => units.filled <= units.total, "filled exceeds total")
      .optional(),
    /** The one deed of the entry, such as "Prüfen": a framed button at its end. */
    action: z.object({ label: WidgetShortSchema, href: WidgetHrefSchema }).strip().optional(),
  })
  .strip();
export type WidgetListItem = z.infer<typeof WidgetListItemSchema>;

export const WidgetListBlockSchema = z
  .object({
    kind: z.literal("list"),
    items: z.array(WidgetListItemSchema).max(100),
    emptyMessage: WidgetTextSchema.optional(),
    grow: z.boolean().optional(),
  })
  .strip();
export type WidgetListBlock = z.infer<typeof WidgetListBlockSchema>;

export const WidgetStatusBlockSchema = z
  .object({
    kind: z.literal("status"),
    tone: z.enum(["ok", "warn", "error", "info"]),
    title: WidgetLabelSchema,
    message: WidgetTextSchema.optional(),
    icon: WidgetIconSchema.optional(),
    grow: z.boolean().optional(),
  })
  .strip();
export type WidgetStatusBlock = z.infer<typeof WidgetStatusBlockSchema>;

export const WidgetPillSchema = z
  .object({
    label: WidgetLabelSchema,
    value: z.union([WidgetTextSchema, z.number()]),
    tone: WidgetToneSchema.optional(),
    href: WidgetHrefSchema.optional(),
  })
  .strip();
export type WidgetPill = z.infer<typeof WidgetPillSchema>;

export const WidgetPillsBlockSchema = z
  .object({
    kind: z.literal("pills"),
    pills: z.array(WidgetPillSchema).max(50),
    grow: z.boolean().optional(),
  })
  .strip();
export type WidgetPillsBlock = z.infer<typeof WidgetPillsBlockSchema>;

/**
 * Compact empty state for unavailable or absent widget content.
 * The dashboard renders this through the shared Core Placeholder component.
 */
export const WidgetPlaceholderBlockSchema = z
  .object({
    kind: z.literal("placeholder"),
    title: WidgetLabelSchema,
    description: WidgetTextSchema.optional(),
    icon: WidgetIconSchema.optional(),
  })
  .strip();
export type WidgetPlaceholderBlock = z.infer<typeof WidgetPlaceholderBlockSchema>;

/**
 * Hero block — single big centred message. Use for spotlight content like a
 * quote or a single weather location. Always grows to fill available space.
 */
export const WidgetHeroBlockSchema = z
  .object({
    kind: z.literal("hero"),
    title: WidgetTextSchema,
    subtitle: WidgetTextSchema.optional(),
    icon: WidgetIconSchema.optional(),
    tone: WidgetToneSchema.optional(),
  })
  .strip();
export type WidgetHeroBlock = z.infer<typeof WidgetHeroBlockSchema>;

/**
 * A day as a bar over an hour axis (`from` to `to`, whole hours): each span is an appointment in its colour, `now`
 * (hours with a fraction, from the widget's server, so the first picture and the browser agree) a line.
 */
export const WidgetTimelineBlockSchema = z
  .object({
    kind: z.literal("timeline"),
    label: WidgetLabelSchema,
    from: z.number().int().min(0).max(23),
    to: z.number().int().min(1).max(24),
    now: z.number().min(0).max(24).optional(),
    spans: z
      .array(
        z
          .object({
            start: z.number().min(0).max(24),
            end: z.number().min(0).max(24),
            label: WidgetLabelSchema,
            color: WidgetColorSchema.optional(),
          })
          .strip(),
      )
      .max(48),
  })
  .strip()
  .refine((block) => block.from < block.to, "from must be before to");
export type WidgetTimelineBlock = z.infer<typeof WidgetTimelineBlockSchema>;

/**
 * One figure that answers the widget's question, such as the temperature now: big, with a symbol, a line of words
 * under it, a range on a scale (today's low and high) and a quiet foot.
 */
export const WidgetFigureBlockSchema = z
  .object({
    kind: z.literal("figure"),
    value: WidgetShortSchema,
    icon: WidgetIconSchema.optional(),
    text: WidgetLabelSchema.optional(),
    range: z
      .object({
        min: z.number(),
        max: z.number(),
        low: z.number(),
        high: z.number(),
        label: WidgetLabelSchema,
        /** Colours along the scale, such as blue when cold and green when mild; without them the app's colour. */
        stops: z
          .array(z.object({ at: z.number(), color: WidgetColorSchema }).strip())
          .max(8)
          .optional(),
      })
      .strip()
      .refine((range) => range.min < range.max, "min must be below max")
      .optional(),
    foot: WidgetLabelSchema.optional(),
  })
  .strip();
export type WidgetFigureBlock = z.infer<typeof WidgetFigureBlockSchema>;

/** A history in equal slots, such as the last 24 hours of a service: one tick per slot by its state. */
export const WidgetSlotsBlockSchema = z
  .object({
    kind: z.literal("slots"),
    label: WidgetLabelSchema,
    slots: z
      .array(z.enum(["ok", "warn", "bad", "none"]))
      .min(1)
      .max(96),
    foot: WidgetLabelSchema.optional(),
  })
  .strip();
export type WidgetSlotsBlock = z.infer<typeof WidgetSlotsBlockSchema>;

/** Discriminated union of every block type the dashboard can render. */
export const WidgetBlockSchema = z.discriminatedUnion("kind", [
  WidgetStatBlockSchema,
  WidgetListBlockSchema,
  WidgetStatusBlockSchema,
  WidgetPillsBlockSchema,
  WidgetPlaceholderBlockSchema,
  WidgetHeroBlockSchema,
  WidgetTimelineBlockSchema,
  WidgetFigureBlockSchema,
  WidgetSlotsBlockSchema,
]);
export type WidgetBlock = z.infer<typeof WidgetBlockSchema>;

/**
 * Top-level shape returned by a widget endpoint. The dashboard renders the
 * `<Widget>` container with the given title/icon/href/meta, then stacks the
 * blocks vertically — composition is open: any number, any order.
 */
export const WidgetResponseSchema = z
  .object({
    title: WidgetLabelSchema,
    icon: WidgetIconSchema.optional(),
    href: WidgetHrefSchema.optional(),
    meta: WidgetLabelSchema.optional(),
    /**
     * What matters today in a few words, such as "4 Termine heute": the start page joins the headlines of its widgets
     * into the line under its greeting.
     */
    headline: z.string().max(80).optional(),
    blocks: z.array(WidgetBlockSchema).max(24),
  })
  .strip();
export type WidgetResponse = z.infer<typeof WidgetResponseSchema>;
/** A capability widget sends only its checked, bound view and tile presentation to the browser. */
export type WidgetViewResponse = Pick<WidgetResponse, "title" | "icon" | "href" | "meta" | "headline"> & { view: BoundBlockView };
/** The two widget providers share one stream while older handlers remain supported. */
export type WidgetAnswerResponse = WidgetResponse | WidgetViewResponse;

/** A widget's stable key on the dashboard and in the widget stream: `<appId>/<widgetId>`. */
export const widgetKey = (appId: string, widgetId: string): string => `${appId}/${widgetId}`;

/**
 * How one widget answered in the widget stream: `ok` carries its response, `empty` is a `204`, `forbidden` a `403`,
 * `timeout` means it did not answer within its own budget, and `error` covers every other failure.
 */
export type WidgetStreamStatus = "ok" | "empty" | "forbidden" | "timeout" | "error";

/**
 * One line of `GET` or `POST /api/widgets/v1` (`application/x-ndjson`). GET names widget keys in registry order; POST
 * names entry ids in request order. One `widget` line follows per entry in the order they finish; `done` closes the
 * stream. Every name in `start` gets exactly one line. Only POST widget lines include a board entry id.
 */
export type WidgetStreamLine =
  | { type: "start"; widgets: string[] }
  | {
      type: "widget";
      /** Board entry id, set only for POST entries. */
      id?: string;
      key: string;
      status: "ok";
      widget: WidgetAnswerResponse;
      ms: number;
    }
  | {
      type: "widget";
      /** Board entry id, set only for POST entries. */
      id?: string;
      key: string;
      status: Exclude<WidgetStreamStatus, "ok">;
      ms: number;
    }
  | { type: "done"; status: "complete" | "partial" };
