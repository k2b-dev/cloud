import type { ComponentProps } from "solid-js";
import { Choice, type ChoiceDetailedOption, type ChoiceDetailedProps, type ChoiceOption, type ChoiceProps } from "./index";

// An option locks with its reason and never without one, and a row of chips has no room for what stands beside or under
// an option's words. `end` and `unavailable` are the words of `Row` and of an entry of `Lookup`.

export const options: readonly ChoiceDetailedOption[] = [
  { value: "118", label: "Invoice 118", end: { text: "64.90 € → 84.90 €", meta: "2 → 3 articles" }, meta: "Linden Road 14" },
  {
    value: "121",
    label: "Invoice 121",
    meta: { icon: "map-pin", strong: "Different address:", text: "Harbour Street 3" },
    reserve: "None",
  },
  { value: "130", label: "Invoice 130", end: { text: "44.00 €" }, unavailable: "Created outside the application." },
];

export const details: readonly ChoiceDetailedProps[] = [
  { name: "invoice", options },
  { name: "invoice", options: ["In the shop", ...options], cards: true },
  { name: "invoice", options, multiple: true, value: ["118"] },
];

// What an application wrote before options could hold more: a list or a wrapper with the types it knows, also where the
// page decides whether the options are chips.
const plain: ChoiceOption[] = ["In the shop", { value: "mon", label: "Monday", short: "Mon", meta: "First" }];
const read = (): readonly ChoiceOption[] => plain;
export const before = [
  () => Choice({ name: "day", options: plain, inline: true, multiple: true }),
  () => Choice({ name: "day", options: read(), inline: true }),
  (props: { options: ChoiceProps["options"]; compact: boolean }) => Choice({ name: "day", options: props.options, inline: props.compact }),
  (props: ComponentProps<typeof Choice>) => Choice(props),
  (props: ComponentProps<typeof Choice>["options"], compact: boolean) => Choice({ name: "day", options: props, inline: compact }),
];
// and what it writes now
export const now = [
  () => Choice({ name: "invoice", options, onChange: (value) => value.length }),
  () => Choice({ name: "invoice", options: [...plain, ...options], multiple: true, onChange: (values) => values.join() }),
  (props: ChoiceDetailedProps) => Choice(props),
];

// @ts-expect-error a locked option says why
export const withoutReason: ChoiceDetailedOption = { value: "130", label: "Invoice 130", unavailable: true };

// @ts-expect-error `disabled` locks the whole choice; one option takes its reason in `unavailable`
export const disabledOption: ChoiceDetailedOption = { value: "130", label: "Invoice 130", disabled: true };

// @ts-expect-error a quiet line without stronger words is a string
export const withoutStrong: ChoiceDetailedOption = { value: "a", label: "A", meta: { icon: "map-pin", text: "Harbour Street 3" } };

// @ts-expect-error a card with a picture has no place for an end
export const pictureWithEnd: ChoiceDetailedOption = { value: "a", label: "A", picture: "x", end: { text: "12 €" } };

// @ts-expect-error a chip has no room for an end
export const chipWithEnd = () => Choice({ name: "a", inline: true, options: [{ value: "a", label: "A", end: { text: "12 €" } }] });

// @ts-expect-error a chip has no room for a reason
export const chipLocked = () => Choice({ name: "a", inline: true, options: [{ value: "a", label: "A", unavailable: "Sold out" }] });

// @ts-expect-error a chip shows no quiet line, so none that people should notice
export const chipWithStrong = () => Choice({ name: "a", inline: true, options: [{ value: "a", label: "A", meta: { strong: "Other" } }] });

// also from a list, whose fields TypeScript does not check one by one
const sold = [{ value: "a", label: "A", unavailable: "Sold out" }];
// @ts-expect-error a chip has no room for a reason
export const chipFromList = () => Choice({ name: "a", inline: true, options: sold });
// @ts-expect-error nor for any other detail
export const chipFromTyped = () => Choice({ name: "a", inline: true, options });
