import type { ChoiceOption, ChoiceProps } from "./index";

// An option locks with its reason and never without one, and a row of chips has no room for what stands beside or under
// an option's words. `end` and `unavailable` are the words of `Row` and of an entry of `Lookup`.

export const options: readonly ChoiceOption[] = [
  "In the shop",
  { value: "118", label: "Invoice 118", end: { text: "64.90 € → 84.90 €", meta: "2 → 3 articles" }, meta: "Linden Road 14" },
  {
    value: "121",
    label: "Invoice 121",
    meta: { icon: "map-pin", strong: "Different address:", text: "Harbour Street 3" },
    reserve: "None",
  },
  { value: "130", label: "Invoice 130", end: { text: "44.00 €" }, unavailable: "Created outside the application." },
];

export const fine: readonly ChoiceProps[] = [
  { name: "invoice", options },
  { name: "invoice", options, cards: true },
  { name: "invoice", options, multiple: true, value: ["118"] },
  // chips keep what they always took, also where the page decides whether they are chips
  { name: "day", options: [{ value: "mon", label: "Monday", short: "Mon", meta: "First" }], inline: Math.random() > 2, multiple: true },
];

// @ts-expect-error a locked option says why
export const withoutReason: ChoiceOption = { value: "130", label: "Invoice 130", unavailable: true };

// @ts-expect-error `disabled` locks the whole choice; one option takes its reason in `unavailable`
export const disabledOption: ChoiceOption = { value: "130", label: "Invoice 130", disabled: true };

// @ts-expect-error a quiet line without stronger words is a string
export const withoutStrong: ChoiceOption = { value: "a", label: "A", meta: { icon: "map-pin", text: "Harbour Street 3" } };

// @ts-expect-error a card with a picture has no place for an end
export const pictureWithEnd: ChoiceOption = { value: "a", label: "A", picture: "x", end: { text: "12 €" } };

// @ts-expect-error a chip has no room for an end
export const chipWithEnd: ChoiceProps = { name: "a", inline: true, options: [{ value: "a", label: "A", end: { text: "12 €" } }] };

// @ts-expect-error a chip has no room for a reason
export const chipLocked: ChoiceProps = { name: "a", inline: true, options: [{ value: "a", label: "A", unavailable: "Sold out" }] };

// @ts-expect-error a chip shows no quiet line, so none that people should notice
export const chipWithStrong: ChoiceProps = { name: "a", inline: true, options: [{ value: "a", label: "A", meta: { strong: "Other" } }] };
