import { v2Props } from "../topics/build-results";
import type { Value } from "./code/template";
import type { AnyShowcase, OptionSettings } from "./showcase";

/** One control beside the preview. Its kind follows from the start value and from the type of the prop. */
export type Option = { name: string; label: string; help?: string } & (
  | { kind: "text" | "switch" }
  | { kind: "number"; min: number; max: number; step?: number }
  | { kind: "icon"; values: string[] }
  | { kind: "pick"; values: { value: string; label: string }[] }
);

const ICONS_IN_A_ROW = 7;
const commonIcons = ["plus", "download", "trash", "star", "sparkles"];

/** `fullWidth` is "Full width". */
const labelOf = (name: string) => {
  const words = name.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
  return words[0]!.toUpperCase() + words.slice(1);
};

/** The controls of an example. `parts` names the documented components its options are props of. */
export function optionsOf(slug: string, item: AnyShowcase, parts: readonly string[]): Option[] {
  const docs = parts.flatMap((part) => (v2Props[part] ? [v2Props[part]] : []));
  const props = docs.flatMap((doc) => [...doc.rows, ...doc.groups.flatMap((group) => group.rows)]);
  const used = (name: string) => [item.start, ...Object.values(item.variants)].map((values) => values[name]);
  const options = item.options.map((entry): Option => {
    const settings: OptionSettings = typeof entry === "string" ? { name: entry } : entry;
    const { name } = settings;
    const start: Value = item.start[name];
    const prop = props.find((row) => row.name === name);
    const base = { name, label: settings.label ?? labelOf(name), ...(prop?.description ? { help: prop.description } : {}) };
    const fail = (why: string): never => {
      throw new Error(`showcase/components/${slug}.tsx: option \`${name}\` ${why}`);
    };
    if (typeof start === "boolean") return { ...base, kind: "switch" };
    if (typeof start === "number") {
      const { min, max, step } = settings;
      return min === undefined || max === undefined
        ? fail("is a number and needs `min` and `max`")
        : { ...base, kind: "number", min, max, ...(step ? { step } : {}) };
    }
    if (typeof start !== "string") return fail("needs a value in `start`");
    const values = settings.values ?? prop?.values;
    if (name === "icon") {
      const own = new Set(["", ...(Array.isArray(values) ? values : used(name).filter((icon) => typeof icon === "string"))]);
      if (!Array.isArray(values)) for (const icon of commonIcons) if (own.size < ICONS_IN_A_ROW) own.add(icon);
      return { ...base, kind: "icon", values: [...own] };
    }
    if (!values) return { ...base, kind: "text" };
    const list = Array.isArray(values)
      ? values.map((value: string) => ({ value, label: value }))
      : Object.entries(values).map(([value, label]) => ({ value, label }));
    return { ...base, kind: "pick", values: list };
  });
  return typeof item.opens === "string" ? [{ name: "open", label: item.opens, kind: "switch" }, ...options] : options;
}
