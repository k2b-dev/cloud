import type { Value } from "./code/template";
import type { AnyShowcase } from "./showcase";

export type Chosen = Readonly<Record<string, Value>>;

/** `Icon only` is `?variant=icon-only`. */
export const variantSlug = (name: string) => name.toLowerCase().replaceAll(" ", "-");

export const variantValues = (item: Pick<AnyShowcase, "start" | "variants">, name: string): Chosen => ({
  ...item.start,
  ...item.variants[name],
});

/** What an address says: a variant, and as `p.busy=true` every option that differs from it. */
export function readChoice(item: Pick<AnyShowcase, "start" | "variants">, query: URLSearchParams) {
  const names = Object.keys(item.variants);
  const variant = names.find((name) => variantSlug(name) === query.get("variant")) ?? names[0]!;
  const values: Record<string, Value> = { ...variantValues(item, variant) };
  for (const [name, start] of Object.entries(item.start)) {
    const text = query.get(`p.${name}`);
    if (text === null) continue;
    if (typeof start === "boolean") values[name] = text === "true";
    else if (typeof start === "number") values[name] = Number.isFinite(Number(text)) ? Number(text) : start;
    else values[name] = text;
  }
  return { variant, values };
}

export function writeChoice(item: Pick<AnyShowcase, "start" | "variants">, variant: string, values: Chosen) {
  const query = new URLSearchParams();
  if (variant !== Object.keys(item.variants)[0]) query.set("variant", variantSlug(variant));
  for (const [name, value] of Object.entries(variantValues(item, variant)))
    if (values[name] !== value) query.set(`p.${name}`, String(values[name]));
  const text = query.toString();
  return text ? `?${text}` : "";
}
