import { Button, Check, Chip, ColorInput, Input, Menu, type MenuEntry, Popover, Select, TagsInput, useLocale } from "@k2b/ui/v2";
import { createMemo, createSignal, For, on, Show } from "solid-js";
import { BASE_COLOR_HEX, BASE_COLORS, optionColor } from "../bases/identity";
import { describeColumn, FIELD_ICONS } from "../describe";
import { decimalText, product } from "../exact";
import { v2Messages } from "../messages";
import type { Field, FormulaExample, ListColumn, Rounding } from "../model";
import FieldEditorView, { ChoiceColor, ChoiceColors, type EditorRow } from "./FieldEditorView";

export type FieldEditorProps = {
  field: Field;
  fields: Field[];
  /** The other tables of the base, for a reference. */
  tables: string[];
  /** Stored rows the example of a formula column multiplies, by `<field>/<column>`. */
  examples: Record<string, FormulaExample>;
  onChange: (next: Field) => void;
  /** The type menu's entries, for "Typ ändern". */
  types: (pick: (type: Field["type"]) => void) => MenuEntry[];
  onChangeType: (type: Field["type"]) => void;
  onDelete: () => void;
  /** The address of the list without the open field; the close × and, on the phone, the way back. */
  closeHref: string;
  onClose: (event: MouseEvent) => void;
};

const ROUNDINGS: Rounding[] = ["half-up", "half-even", "toward-zero"];
/** The colours a choice may show in: the platform palette, as Grids draws a base's colour. */
const OPTION_SWATCHES = BASE_COLORS.map((color) => BASE_COLOR_HEX[color]);

/** A choice field without the colour of one choice; no `colors` once none is left, as the schema reads it back. */
const withoutColor = (field: Extract<Field, { type: "select" }>, choice: string): Field => {
  const { colors: _before, ...plain } = field;
  const colors = Object.fromEntries(Object.entries(field.colors ?? {}).filter(([key]) => key !== choice));
  return Object.keys(colors).length ? { ...plain, colors } : plain;
};
const CURRENCIES = ["EUR", "CHF", "USD", "GBP"];

/** A whole number typed into a field, or the fallback while it is no number. */
const whole = (value: string, fallback: number) => (/^\d+$/.test(value.trim()) ? Number(value) : fallback);

type FormulaListColumn = Extract<ListColumn, { type: "formula" }>;

/** Narrows a field to one type, without a cast. */
const isType = <K extends Field["type"]>(field: Field, type: K): field is Extract<Field, { type: K }> => field.type === type;

/**
 * The editor of one field (mockup part 4 A): its name, the settings of its type, and for a list its columns with the
 * open column's settings. The controls are v2's; their arrangement is the drawing `FieldEditorView`. Every change goes
 * into the table's draft; nothing is stored before the schema change dialog.
 */
export default function FieldEditor(props: FieldEditorProps) {
  const locale = useLocale();
  const t = () => v2Messages.resolve([locale()]).t;
  const field = () => props.field;
  const required = (): EditorRow => ({
    label: "",
    control: (
      <Check
        label={t().requiredField}
        checked={field().required === true}
        onChange={(checked) => props.onChange({ ...field(), required: checked })}
      />
    ),
  });
  const number = (label: string, value: () => number, apply: (next: number) => void, end?: string): EditorRow => ({
    label,
    control: <Input label={label} inputMode="numeric" value={String(value())} onInput={(text) => apply(whole(text, value()))} end={end} />,
  });

  // the open column of a list: the first computed one, as the mockup opens "Netto"
  const [openColumn, setOpenColumn] = createSignal<string>();
  const list = () => {
    const value = field();
    return value.type === "list" ? value : undefined;
  };
  const column = createMemo(() => {
    const value = list();
    if (!value) return undefined;
    const id = openColumn() ?? value.columns.find((entry) => entry.type === "formula")?.id;
    return value.columns.find((entry) => entry.id === id);
  });
  const formula = (): FormulaListColumn | undefined => {
    const value = column();
    return value?.type === "formula" ? value : undefined;
  };
  const setColumn = (next: ListColumn) => {
    const value = list();
    if (value) props.onChange({ ...value, columns: value.columns.map((entry) => (entry.id === next.id ? next : entry)) });
  };

  // The rows are made once per field and type, so a control keeps its focus while the person types; each control
  // reads the field's current value through `of`, which narrows it to its type.
  const of =
    <K extends Field["type"]>(type: K) =>
    (): Extract<Field, { type: K }> | undefined => {
      const value = field();
      return isType(value, type) ? value : undefined;
    };
  const patch = <K extends Field["type"]>(type: K, change: (value: Extract<Field, { type: K }>) => Field) => {
    const value = of(type)();
    if (value) props.onChange(change(value));
  };
  // memos, so a change of a value leaves them still: `on` runs again on every signal its sources read
  const sources = () =>
    props.fields
      .flatMap((f) =>
        f.type === "list"
          ? [{ name: f.name, columns: f.columns.filter((c) => c.type !== "text" && c.type !== "select").map((c) => c.name) }]
          : [],
      )
      .filter((f) => f.columns.length);
  const source = () => sources().find((f) => f.name === of("sum")()?.from);
  const fieldId = createMemo(() => field().id);
  const fieldType = createMemo(() => field().type);
  const rows = createMemo(
    on([fieldId, fieldType], ([, type]): EditorRow[] => {
      const name: EditorRow = {
        label: t().name,
        control: <Input label={t().name} value={field().name} onInput={(text) => props.onChange({ ...field(), name: text })} />,
      };
      switch (type) {
        case "text":
          return [
            name,
            {
              label: t().maxLength,
              control: (
                <Input
                  label={t().maxLength}
                  inputMode="numeric"
                  value={String(of("text")()?.maxLength ?? "")}
                  onInput={(text) =>
                    patch("text", (value) => ({ ...value, maxLength: text.trim() ? whole(text, value.maxLength ?? 0) : undefined }))
                  }
                  end={t().characters}
                />
              ),
            },
            required(),
          ];
        case "select":
          return [
            name,
            {
              label: t().choices,
              control: (
                <TagsInput
                  label={t().choices}
                  value={of("select")()?.options ?? []}
                  onChange={(options) => patch("select", (value) => ({ ...value, options: [...options] }))}
                />
              ),
            },
            {
              // one line per choice: the option as it shows, and a button that opens "Keine Farbe" and the palette's
              // swatches (ten in one row); a pick closes the panel, and the focus goes back to its button
              label: t().choiceColors,
              control: (
                <ChoiceColors>
                  <For each={of("select")()?.options ?? []}>
                    {(choice) => {
                      const [open, setOpen] = createSignal(false);
                      // the swatch as its hex, the chip as its tint for light and dark
                      const named = () => {
                        const colors = of("select")()?.colors;
                        return colors && Object.hasOwn(colors, choice) ? colors[choice] : undefined;
                      };
                      const color = () => {
                        const name = named();
                        return name ? BASE_COLOR_HEX[name] : undefined;
                      };
                      const tint = () => {
                        const name = named();
                        return name ? optionColor(name) : undefined;
                      };
                      return (
                        <ChoiceColor>
                          {/* as the table and the record show it: a chip in its colour, without one plain words */}
                          <Show when={tint()} fallback={choice}>
                            {(shade) => (
                              <Chip tag color={shade()}>
                                {choice}
                              </Chip>
                            )}
                          </Show>
                          <Popover
                            label={t().choiceColor({ choice })}
                            title={t().choiceColor({ choice })}
                            icon="palette"
                            open={open()}
                            onOpenChange={setOpen}
                            content={
                              // "Keine Farbe" is the first swatch: the option as plain words again
                              <ColorInput
                                label={t().choiceColor({ choice })}
                                value={color()}
                                swatches={OPTION_SWATCHES}
                                custom={false}
                                none
                                onChange={(hex) => {
                                  if (!hex) patch("select", (value) => withoutColor(value, choice));
                                  else {
                                    const picked = BASE_COLORS.find((entry) => BASE_COLOR_HEX[entry] === hex.toLowerCase());
                                    if (!picked) return;
                                    patch("select", (value) => ({ ...value, colors: { ...value.colors, [choice]: picked } }));
                                  }
                                  setOpen(false);
                                }}
                              />
                            }
                          />
                        </ChoiceColor>
                      );
                    }}
                  </For>
                </ChoiceColors>
              ),
            },
            required(),
          ];
        case "decimal":
          return [
            name,
            number(
              t().digitsLabel,
              () => of("decimal")()?.scale ?? 2,
              (scale) => patch("decimal", (value) => ({ ...value, scale })),
            ),
            {
              label: t().unit,
              control: (
                <Input
                  label={t().unit}
                  value={of("decimal")()?.unit ?? ""}
                  onInput={(text) => patch("decimal", (value) => ({ ...value, unit: text.trim() || undefined }))}
                />
              ),
            },
            required(),
          ];
        case "money":
          return [
            name,
            {
              label: t().currency,
              control: (
                <Select
                  label={t().currency}
                  options={CURRENCIES}
                  value={of("money")()?.currency ?? "EUR"}
                  onChange={(currency) => patch("money", (value) => ({ ...value, currency }))}
                />
              ),
            },
            number(
              t().digitsLabel,
              () => of("money")()?.scale ?? 2,
              (scale) => patch("money", (value) => ({ ...value, scale })),
            ),
            required(),
          ];
        case "sequence":
          return [
            name,
            {
              label: t().formatLabel,
              control: (
                <Input
                  label={t().formatLabel}
                  value={of("sequence")()?.format ?? ""}
                  onInput={(format) => patch("sequence", (value) => ({ ...value, format }))}
                />
              ),
            },
          ];
        case "reference":
          return [
            name,
            {
              label: t().table,
              control: (
                <Select
                  label={t().table}
                  options={props.tables}
                  value={of("reference")()?.table ?? ""}
                  onChange={(table) => patch("reference", (value) => ({ ...value, table }))}
                />
              ),
            },
            required(),
          ];
        case "person":
          return [
            name,
            {
              label: "",
              control: (
                <Check
                  label={t().severalPeople}
                  checked={of("person")()?.multiple === true}
                  onChange={(multiple) => patch("person", (value) => ({ ...value, multiple }))}
                />
              ),
            },
            required(),
          ];
        case "date":
          return [
            name,
            {
              label: "",
              control: (
                <Check
                  label={t().withTime}
                  checked={of("date")()?.time === true}
                  onChange={(time) => patch("date", (value) => ({ ...value, time }))}
                />
              ),
            },
            required(),
          ];
        case "formula":
          return [
            name,
            {
              label: t().formula,
              control: (
                <Input
                  label={t().formula}
                  value={of("formula")()?.expression ?? ""}
                  onInput={(expression) => patch("formula", (value) => ({ ...value, expression }))}
                />
              ),
            },
            // what the formula gives: decimal or money in a currency, stored as a typed column (default decimal, 2)
            {
              label: t().result,
              control: (
                <Select
                  label={t().result}
                  options={[
                    { value: "decimal", label: t().type("decimal") },
                    ...CURRENCIES.map((currency) => ({ value: currency, label: `${t().type("money")} · ${currency}` })),
                  ]}
                  value={(() => {
                    const result = of("formula")()?.result;
                    return result?.type === "money" ? result.currency : "decimal";
                  })()}
                  onChange={(choice) =>
                    patch("formula", (value) => ({
                      ...value,
                      result:
                        choice === "decimal"
                          ? { type: "decimal", scale: value.result.scale }
                          : { type: "money", currency: choice, scale: value.result.scale },
                    }))
                  }
                />
              ),
            },
            number(
              t().digitsLabel,
              () => of("formula")()?.result.scale ?? 2,
              (scale) => patch("formula", (value) => ({ ...value, result: { ...value.result, scale } })),
            ),
            {
              label: t().roundingLabel,
              control: (
                <Select
                  label={t().roundingLabel}
                  options={ROUNDINGS.map((rounding) => ({ value: rounding, label: t().rounding(rounding) }))}
                  value={of("formula")()?.rounding ?? "half-up"}
                  onChange={(choice) =>
                    patch("formula", (value) => ({
                      ...value,
                      rounding: ROUNDINGS.find((rounding) => rounding === choice) ?? value.rounding,
                    }))
                  }
                />
              ),
            },
          ];
        case "sum":
          return [
            name,
            {
              label: t().sumOf,
              control: (
                <Select
                  label={t().sumOf}
                  options={[...new Set([of("sum")()?.from, ...sources().map((s) => s.name)].filter((name): name is string => !!name))]}
                  value={of("sum")()?.from ?? ""}
                  onChange={(from) =>
                    patch("sum", (value) => ({ ...value, from, of: sources().find((s) => s.name === from)?.columns[0] ?? "" }))
                  }
                />
              ),
            },
            {
              label: t().column,
              control: (
                <Select
                  label={t().column}
                  disabled={!source()}
                  options={source()?.columns ?? [of("sum")()?.of ?? ""]}
                  value={of("sum")()?.of ?? ""}
                  onChange={(of) => patch("sum", (value) => ({ ...value, of }))}
                />
              ),
            },
          ];
        case "list":
          return [
            name,
            number(
              t().atMost,
              () => of("list")()?.maxItems ?? 0,
              (maxItems) => patch("list", (value) => ({ ...value, maxItems })),
              t().rows,
            ),
            {
              label: t().searchFinds,
              control: (
                <Select
                  label={t().searchFinds}
                  options={(of("list")()?.columns ?? [])
                    .filter((entry) => entry.type === "text")
                    .map((entry) => ({ value: entry.id, label: entry.name }))}
                  value={of("list")()?.search ?? ""}
                  onChange={(search) => patch("list", (value) => ({ ...value, search }))}
                />
              ),
            },
          ];
        default:
          return [name, required()];
      }
    }),
  );

  const addColumn = () => {
    const value = list();
    if (!value) return;
    let n = value.columns.length + 1;
    while (value.columns.some((c) => c.id === `spalte-${n}`)) n++;
    const id = `spalte-${n}`;
    props.onChange({ ...value, columns: [...value.columns, { id, name: t().newColumn, type: "text" }] });
    setOpenColumn(id);
    queueMicrotask(() => document.querySelector<HTMLInputElement>("[data-column-name] input")?.select());
  };
  const reorder = (offset: number) => {
    const value = list();
    const current = column();
    if (!value || !current) return;
    const columns = [...value.columns];
    const index = columns.indexOf(current);
    columns.splice(index, 1);
    if (offset) columns.splice(index + offset, 0, current);
    props.onChange({ ...value, columns, search: columns.some((c) => c.id === value.search) ? value.search : undefined });
    if (!offset) setOpenColumn(undefined);
  };
  const columnTypes = ["text", "integer", "decimal", "money", "select", "formula"] as const;
  const retypeColumn = (type: string) => {
    const current = column();
    if (!current || current.type === type) return;
    const base = { name: current.name, id: current.id, required: current.required };
    switch (type) {
      case "text":
      case "integer":
        setColumn({ ...base, type });
        break;
      case "money":
        setColumn({ ...base, type, scale: 2, currency: "EUR" });
        break;
      case "decimal":
        setColumn({ ...base, type, scale: 2 });
        break;
      case "select":
        setColumn({ ...base, type, options: [] });
        break;
      case "formula":
        setColumn({ ...base, type, required: false, expression: "", result: { type: "decimal", scale: 2 }, rounding: "half-up" });
        break;
    }
  };
  const columnKey = createMemo(() => [field().id, column()?.id, column()?.type].join(":"));
  const columnRows = createMemo(
    on(columnKey, (): EditorRow[] => {
      const current = column();
      if (!current) return [];
      const read = () => column() ?? current;
      const rows: EditorRow[] = [
        {
          label: t().columnName,
          control: (
            <div data-column-name="">
              <Input label={t().columnName} value={read().name} onInput={(name) => setColumn({ ...read(), name })} />
            </div>
          ),
        },
        {
          label: t().changeType,
          control: (
            <Select
              label={t().changeType}
              options={columnTypes.map((type) => ({ value: type, label: t().type(type) }))}
              value={read().type}
              onChange={retypeColumn}
            />
          ),
        },
      ];
      if (current.type !== "formula")
        rows.push({
          label: "",
          control: (
            <Check label={t().requiredField} checked={read().required} onChange={(required) => setColumn({ ...read(), required })} />
          ),
        });
      if (current.type === "text")
        rows.push({
          label: t().maxLength,
          control: (
            <Input
              label={t().maxLength}
              inputMode="numeric"
              value={(() => {
                const c = read();
                return c.type === "text" ? String(c.maxLength ?? "") : "";
              })()}
              onInput={(text) => {
                const c = read();
                if (c.type === "text") setColumn({ ...c, maxLength: text ? whole(text, c.maxLength ?? 0) : undefined });
              }}
            />
          ),
        });
      if (current.type === "select")
        rows.push({
          label: t().choices,
          control: (
            <TagsInput
              label={t().choices}
              value={(() => {
                const c = read();
                return c.type === "select" ? c.options : [];
              })()}
              onChange={(options) => setColumn({ ...read(), type: "select", options: [...options] })}
            />
          ),
        });
      if (current.type === "decimal" || current.type === "money")
        rows.push(
          number(
            t().digitsLabel,
            () => {
              const c = read();
              return "scale" in c ? c.scale : 0;
            },
            (scale) => {
              const c = read();
              if ("scale" in c) setColumn({ ...c, scale });
            },
          ),
        );
      if (current.type === "decimal")
        rows.push({
          label: t().unit,
          control: (
            <Input
              label={t().unit}
              value={(() => {
                const c = read();
                return c.type === "decimal" ? (c.unit ?? "") : "";
              })()}
              onInput={(unit) => {
                const c = read();
                if (c.type === "decimal") setColumn({ ...c, unit });
              }}
            />
          ),
        });
      if (current.type === "money")
        rows.push({
          label: t().currency,
          control: (
            <Select
              label={t().currency}
              options={CURRENCIES}
              value={(() => {
                const c = read();
                return c.type === "money" ? c.currency : "";
              })()}
              onChange={(currency) => {
                const c = read();
                if (c.type === "money") setColumn({ ...c, currency });
              }}
            />
          ),
        });
      return rows;
    }),
  );
  const columnActions: EditorRow = {
    label: "",
    control: (
      <>
        <Button icon="arrow-up" label={t().up} disabled={list()?.columns[0] === column()} onClick={() => reorder(-1)} />
        <Button icon="arrow-down" label={t().down} disabled={list()?.columns.at(-1) === column()} onClick={() => reorder(1)} />
        <Button icon="trash" label={t().removeColumn} disabled={list()?.columns.length === 1} onClick={() => reorder(0)} />
      </>
    ),
  };

  // made once per open column, so its controls keep their focus; each reads the column as it is now (a memo of the
  // id, as for the field's rows)
  const formulaId = createMemo(() => formula()?.id);
  const formulaRows = createMemo(
    on(formulaId, (id): EditorRow[] => {
      if (!id) return [];
      const entry = () => formula();
      const update = (change: (value: FormulaListColumn) => ListColumn) => {
        const value = entry();
        if (value) setColumn(change(value));
      };
      const currency = () => {
        const result = entry()?.result;
        return result?.type === "money" ? result.currency : undefined;
      };
      const resultLabel = (scale: number) =>
        [t().type(entry()?.result.type ?? "money"), currency(), t().digits({ count: scale })]
          .filter((part) => part !== undefined)
          .join(" · ");
      return [
        {
          label: t().formula,
          control: (
            <Input
              label={t().formula}
              value={entry()?.expression ?? ""}
              onInput={(expression) => update((value) => ({ ...value, expression }))}
            />
          ),
        },
        {
          label: t().result,
          control: (
            <Select
              label={t().result}
              options={[0, 2, 3, 4].map((scale) => ({ value: String(scale), label: resultLabel(scale) }))}
              value={String(entry()?.result.scale ?? 2)}
              onChange={(scale) => update((value) => ({ ...value, result: { ...value.result, scale: whole(scale, value.result.scale) } }))}
            />
          ),
        },
        {
          label: t().roundingLabel,
          control: (
            <Select
              label={t().roundingLabel}
              options={ROUNDINGS.map((rounding) => ({ value: rounding, label: t().rounding(rounding) }))}
              value={entry()?.rounding ?? "half-up"}
              onChange={(choice) =>
                update((value) => ({ ...value, rounding: ROUNDINGS.find((rounding) => rounding === choice) ?? value.rounding }))
              }
            />
          ),
        },
      ];
    }),
  );
  const examples = (entry: FormulaListColumn) => {
    const example = props.examples[`${field().id}/${entry.id}`];
    // the stored rows belong to the saved formula: an edited one shows no example until it is saved
    if (!example || example.expression !== entry.expression.trim()) return [];
    const currencyOf = (id: string) => {
      const factor = list()?.columns.find((candidate) => candidate.id === id);
      if (factor?.type === "money") return factor.currency;
      // a computed factor is money when its formula gives money
      return factor?.type === "formula" && factor.result.type === "money" ? factor.result.currency : undefined;
    };
    const [left, right] = example.factors;
    const currency = entry.result.type === "money" ? entry.result.currency : undefined;
    return example.pairs.map(([a, b]) => {
      const result = product(a, b, entry.result.scale, entry.rounding);
      return {
        a: decimalText(a, locale(), currencyOf(left)),
        b: decimalText(b, locale(), currencyOf(right)),
        exact: decimalText(result.exact, locale(), currency),
        rounded: decimalText(result.rounded, locale(), currency),
      };
    });
  };

  return (
    <FieldEditorView
      t={t()}
      name={field().name}
      icon={FIELD_ICONS[field().type]}
      closeHref={props.closeHref}
      onClose={props.onClose}
      actions={
        <>
          <Menu
            label={t().fieldActions({ name: field().name })}
            items={[
              { label: t().changeType, icon: "arrows-exchange", items: props.types((type) => props.onChangeType(type)) },
              "separator",
              { label: t().deleteField, icon: "trash", danger: true, onClick: () => props.onDelete() },
            ]}
          />
          <Button variant="ghost" icon="x" label={t().close} href={props.closeHref} onClick={(event) => props.onClose(event)} />
        </>
      }
      rows={rows()}
      columns={
        list()
          ? {
              entries: (list()?.columns ?? []).map((entry) => ({ id: entry.id, name: entry.name, type: describeColumn(entry, t()) })),
              open: column()?.id,
              onOpen: setOpenColumn,
              add: (
                <Button icon="plus" onClick={addColumn}>
                  {t().column}
                </Button>
              ),
            }
          : undefined
      }
      column={(() => {
        const entry = column();
        return entry
          ? {
              name: entry.name,
              rows: [...columnRows(), ...formulaRows(), columnActions],
              examples: entry.type === "formula" ? examples(entry) : [],
            }
          : undefined;
      })()}
    />
  );
}
