import { z } from "zod";
import { CapabilityQualifiedIdSchema } from "./resource-reference";
import { DASHBOARD_WIDGET_SIZES, WIDGET_SETTING_TEXT_MAX_LENGTH, WIDGET_SETTINGS_MAX_FIELDS } from "./widget-limits";

/** Base-locale copy of a widget setting. */
const widgetCopy = z.string().trim().min(1).max(80);
/** What every widget setting names. */
const widgetSetting = {
  /** Top-level input field name. */
  name: z.string().min(1),
  /** Base-locale setting label. */
  label: widgetCopy,
};
/** Input schema default of a text-valued setting, when declared. */
const widgetTextDefault = z.string().optional();
/** Normalized widget fields retain input order and never contain executable application code. */
const CapabilityWidgetSettingManifestSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    ...widgetSetting,
    /** A string enum rendered as a choice. */
    kind: z.literal("choice"),
    /** Labeled choices in input enum order: the stable enum value sent to the Query and its base-locale label. */
    options: z.array(z.strictObject({ value: z.string(), label: widgetCopy })).min(1),
    default: widgetTextDefault,
  }),
  z.strictObject({
    ...widgetSetting,
    /** A boolean rendered as a toggle. */
    kind: z.literal("toggle"),
    /** Input schema default, when declared. */
    default: z.boolean().optional(),
  }),
  z.strictObject({
    ...widgetSetting,
    /** A bounded string rendered as text input. */
    kind: z.literal("text"),
    /** Maximum text length from the input schema. */
    maxLength: z.number().int().nonnegative().max(WIDGET_SETTING_TEXT_MAX_LENGTH),
    /** Optional base-locale input hint. */
    placeholder: widgetCopy.optional(),
    default: widgetTextDefault,
  }),
  z.strictObject({
    ...widgetSetting,
    /** A resource ID string declared through inputRefs. */
    kind: z.literal("resource"),
    /** Qualified resource type ID, including the owning application. */
    type: CapabilityQualifiedIdSchema,
    default: widgetTextDefault,
  }),
]);

/** Normalized dashboard declaration carried by Query manifests and the capability catalog. */
export const CapabilityWidgetManifestSchema = z
  .object({
    /** Offered tile sizes, without duplicates. */
    sizes: z
      .array(z.enum(DASHBOARD_WIDGET_SIZES))
      .min(1)
      .max(DASHBOARD_WIDGET_SIZES.length)
      .refine((sizes) => new Set(sizes).size === sizes.length, "Widget sizes must be unique"),
    /** Initial tile size, always supplied by the compiler. */
    defaultSize: z.enum(DASHBOARD_WIDGET_SIZES),
    /** Whether the gallery offers this widget first. */
    suggest: z.boolean(),
    /** Settings in input field order, with resolved kinds and base-locale copy. */
    settings: z.array(CapabilityWidgetSettingManifestSchema).max(WIDGET_SETTINGS_MAX_FIELDS),
  })
  .strict()
  .refine((widget) => widget.sizes.includes(widget.defaultSize), "Widget defaultSize must be one of sizes");

/** Serialized dashboard metadata shared by registries and catalog consumers. */
export type CapabilityWidgetManifest = z.infer<typeof CapabilityWidgetManifestSchema>;
