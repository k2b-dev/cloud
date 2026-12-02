import { z } from "zod";
import type { CapabilityOperationPresentationTranslation, CapabilityQueryDefinition } from "../contracts/capabilities";
import { type CapabilityWidgetManifest, CapabilityWidgetManifestSchema } from "../contracts/capability-widget-manifest";
import { DASHBOARD_WIDGET_SIZES, WIDGET_SETTING_TEXT_MAX_LENGTH, WIDGET_SETTINGS_MAX_FIELDS } from "../contracts/widget-limits";
import { localSchemaRef } from "./capability-sentences";

const text = z.string().trim().min(1).max(80);
const settingCopy = z.object({ label: text, options: z.record(z.string(), text).optional(), placeholder: text.optional() }).strict();
const declaration = z
  .object({
    sizes: CapabilityWidgetManifestSchema.shape.sizes,
    defaultSize: CapabilityWidgetManifestSchema.shape.defaultSize.optional(),
    suggest: z.boolean().optional(),
    settings: z.record(z.string(), settingCopy).optional(),
  })
  .strict();

/** Compile the four tile-setting shapes from the Query's projected input, preserving field order. */
export const normalizeCapabilityWidget = (
  definition: Pick<CapabilityQueryDefinition, "widget" | "input" | "target" | "inputRefs"> & { appOnly?: boolean },
  inputSchema: Record<string, unknown>,
  appId: string,
  queryLabel: string,
): CapabilityWidgetManifest | undefined => {
  if (definition.widget === undefined) return undefined;
  const label = `${queryLabel} widget`;
  if (definition.target !== undefined) throw new Error(`${label} cannot declare a target`);
  if (definition.appOnly) throw new Error(`${label} cannot be appOnly`);
  if (!(definition.input instanceof z.ZodObject)) throw new Error(`${label} input must be a Zod object schema`);
  const parsed = declaration.safeParse(definition.widget);
  if (!parsed.success) throw new Error(`${label}: ${parsed.error.message}`);
  const widget = parsed.data;
  const sizes = widget.sizes;
  const defaultSize = widget.defaultSize ?? DASHBOARD_WIDGET_SIZES.findLast((size) => sizes.includes(size))!;
  if (!sizes.includes(defaultSize)) throw new Error(`${label} defaultSize must be one of sizes`);
  const properties = z.record(z.string(), z.record(z.string(), z.unknown())).parse(inputSchema.properties);
  const copy = widget.settings ?? {};
  if (Object.keys(properties).length > WIDGET_SETTINGS_MAX_FIELDS)
    throw new Error(`${label} allows at most ${WIDGET_SETTINGS_MAX_FIELDS} settings`);
  for (const name of Object.keys(copy)) {
    if (!Object.hasOwn(properties, name)) throw new Error(`${label} settings references unknown input field "${name}"`);
  }
  const settings = Object.entries(properties).map(([name, property]) => {
    const at = `${label} setting "${name}"`;
    if (name in Object.prototype) throw new Error(`${at} must not be an Object.prototype member`);
    let field = property;
    const seen = new Set<unknown>();
    while (field.$ref !== undefined) {
      const ref = field.$ref;
      const target = !seen.has(ref) ? localSchemaRef(inputSchema, ref) : undefined;
      if (!target) throw new Error(`${at} has an unresolved or recursive schema reference`);
      seen.add(ref);
      const { $ref: _ref, ...siblings } = field;
      field = { ...target, ...siblings };
    }
    if (!Object.hasOwn(copy, name)) throw new Error(`${at} needs a label`);
    const presentation = copy[name]!;
    if (Array.isArray(inputSchema.required) && inputSchema.required.includes(name) && field.default === undefined)
      throw new Error(`${at} must be optional or have a default`);
    if (["anyOf", "oneOf", "allOf"].some((key) => key in field))
      throw new Error(`${at} must be a choice, toggle, bounded text, or inputRefs resource string`);
    const base = { name, label: presentation.label };
    const defaultValue = field.default;
    if (defaultValue !== undefined && !z.fromJSONSchema(field).safeParse(defaultValue).success)
      throw new Error(`${at} default must match its input schema`);
    if (field.type === "string" && definition.inputRefs && Object.hasOwn(definition.inputRefs, name)) {
      if (presentation.options !== undefined) throw new Error(`${at} options are only supported for choices`);
      if (presentation.placeholder !== undefined) throw new Error(`${at} placeholder is only supported for text`);
      if (defaultValue !== undefined && typeof defaultValue !== "string") throw new Error(`${at} default must be a string`);
      return {
        ...base,
        kind: "resource" as const,
        type: `${appId}.${definition.inputRefs[name]}`,
        ...(defaultValue !== undefined ? { default: defaultValue } : {}),
      };
    }
    if (field.type === "string" && Array.isArray(field.enum) && field.enum.every((value) => typeof value === "string")) {
      const values = field.enum;
      const options = presentation.options ?? {};
      if (values.some((value) => !Object.hasOwn(options, value)) || Object.keys(options).some((value) => !values.includes(value)))
        throw new Error(`${at} options must label every enum value and nothing else`);
      if (presentation.placeholder !== undefined) throw new Error(`${at} placeholder is only supported for text`);
      if (defaultValue !== undefined && typeof defaultValue !== "string") throw new Error(`${at} default must be a string`);
      return {
        ...base,
        kind: "choice" as const,
        options: values.map((value) => ({ value, label: options[value]! })),
        ...(defaultValue !== undefined ? { default: defaultValue } : {}),
      };
    }
    if (presentation.options !== undefined) throw new Error(`${at} options are only supported for choices`);
    if (field.type === "boolean") {
      if (presentation.placeholder !== undefined) throw new Error(`${at} placeholder is only supported for text`);
      if (defaultValue !== undefined && typeof defaultValue !== "boolean") throw new Error(`${at} default must be a boolean`);
      return { ...base, kind: "toggle" as const, ...(defaultValue !== undefined ? { default: defaultValue } : {}) };
    }
    if (field.type !== "string") throw new Error(`${at} must be a choice, toggle, bounded text, or inputRefs resource string`);
    if (defaultValue !== undefined && typeof defaultValue !== "string") throw new Error(`${at} default must be a string`);
    const defaults = defaultValue !== undefined ? { default: defaultValue } : {};
    if (typeof field.maxLength !== "number" || field.maxLength > WIDGET_SETTING_TEXT_MAX_LENGTH)
      throw new Error(`${at} text requires maxLength <= ${WIDGET_SETTING_TEXT_MAX_LENGTH}; resource strings must be named in inputRefs`);
    return {
      ...base,
      kind: "text" as const,
      maxLength: field.maxLength,
      ...(presentation.placeholder !== undefined ? { placeholder: presentation.placeholder } : {}),
      ...defaults,
    };
  });
  const manifest = CapabilityWidgetManifestSchema.safeParse({ sizes, defaultSize, suggest: widget.suggest ?? false, settings });
  if (!manifest.success) throw new Error(`${label}: ${manifest.error.message}`);
  return manifest.data;
};

/** Validate translated setting copy against the declared fields and stable enum values. */
export const compileCapabilityWidgetTranslation = (
  value: unknown,
  widget: CapabilityWidgetManifest | undefined,
  label: string,
  strict: boolean,
): CapabilityOperationPresentationTranslation["widget"] => {
  if (value === undefined || (!strict && !widget)) return undefined;
  if (!widget) throw new Error(`${label} requires a widget Query`);
  const translatedSetting = settingCopy.partial();
  const schema = z.object({ settings: z.record(z.string(), strict ? translatedSetting : translatedSetting.strip()).optional() });
  const parsed = (strict ? schema.strict() : schema).safeParse(value);
  if (!parsed.success) throw new Error(`${label}: ${parsed.error.message}`);
  for (const [name, copy] of Object.entries(parsed.data.settings ?? {})) {
    const field = widget.settings.find((field) => field.name === name);
    if (!field) throw new Error(`${label} references unknown setting "${name}"`);
    if (copy.placeholder !== undefined && field.kind !== "text") throw new Error(`${label}.${name} placeholder requires a text setting`);
    for (const option of Object.keys(copy.options ?? {})) {
      if (field.kind !== "choice" || !field.options.some((entry) => entry.value === option))
        throw new Error(`${label}.${name} references unknown option "${option}"`);
    }
  }
  return parsed.data;
};
