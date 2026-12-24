import { Combobox, Field, type LookupLoad } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { showcase } from "../showcase";

const customers = [
  "Clara Brandt",
  "Henrik Vogel",
  "Jonas Roth",
  "Lea Brandt",
  "Lena Weber",
  "Mira Kaya",
  "Paul Fischer",
  "Peter Lang",
  "Selma Berg",
  "Tom Adler",
  "Vera Lindner",
].map((name, index) => ({
  value: `C-${1040 + index}`,
  label: name,
  meta: `C-${1040 + index}`,
  face: { avatar: { name } },
}));
const brands = ["Acme", "Falk & Sons", "Northwind", "Southwind", "Westfalia"].map((name) => ({ value: name, label: name }));

const has = (text: string, query: string) => text.toLowerCase().includes(query.trim().toLowerCase());
const findCustomers: LookupLoad = async (query, { limit }) => ({
  items: customers.filter((item) => has(`${item.label} ${item.meta}`, query)).slice(0, limit),
});
const findBrands: LookupLoad = async (query, { limit }) => ({ items: brands.filter((item) => has(item.label, query)).slice(0, limit) });
const failToFind = async () => {
  throw new Error("No connection");
};

export default showcase(Combobox, {
  lead: "A field that suggests matches while someone types.",
  start: {
    label: "Customer",
    value: "Lea Brandt",
    placeholder: "Search customers",
    allowCustom: false,
    fails: false,
    error: false,
    disabled: false,
  },
  options: [
    "label",
    "placeholder",
    { name: "allowCustom", label: "Any text" },
    { name: "fails", label: "Search fails" },
    "error",
    "disabled",
  ],
  variants: {
    Customer: {},
    Empty: { value: "" },
    "Any text": { label: "Brand", value: "Northwind", placeholder: "Type a brand", allowCustom: true },
    Error: { error: true },
    Disabled: { disabled: true },
  },
  defaults: { allowCustom: true },
  place: "field",
  height: 380,
  example: (p) => {
    const [text, setText] = createSignal(p.error ? "" : p.value);
    const [id, setId] = createSignal(p.error || !p.value ? "" : "C-1043");
    return (
      <Field
        label={p.label}
        hint={p.allowCustom ? "Choose a brand or type a new one." : id() ? `Customer number ${id()}` : "Type a name or a customer number."}
        error={p.error && !p.allowCustom ? (id() ? undefined : "Choose a customer.") : undefined}
      >
        <Combobox
          value={text()}
          onChange={
            p.allowCustom
              ? setText
              : (next, item) => {
                  setText(next);
                  if (item) setId(item.value);
                }
          }
          onClear={p.allowCustom ? undefined : () => setId("")}
          load={p.fails ? failToFind : p.allowCustom ? findBrands : findCustomers}
          allowCustom={p.allowCustom}
          placeholder={p.placeholder}
          disabled={p.disabled}
        />
      </Field>
    );
  },
});
