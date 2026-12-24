import type { LinkNavigateEvent } from "@k2b/ssr/nav";
import { dnd } from "@k2b/stdlib/solid";
import { Button, Check, Chip, ColorInput, Input, Menu, type MenuEntry, Popover, Select, TagsInput, useLocale } from "@k2b/ui/v2";
import { createMemo, createSignal, For, on, onCleanup, Show } from "solid-js";
import { BASE_COLOR_HEX, BASE_COLORS, optionColor } from "../bases/identity";
import { FIELD_ICONS } from "../describe";
import { decimalText, product } from "../exact";
import { v2Messages } from "../messages";
import type { Field, FormulaExample, FormulaResult, ListColumn, Rounding } from "../model";
import FieldEditorView, { ChoiceColor, ChoiceColors, type EditorRow } from "./FieldEditorView";
import { moved } from "./schema-change";

export type FieldEditorProps = {
  field: Field;
  /** The field as it is stored; a new one is not. The base keeps the type and places of a stored column and what a stored sum adds up. */
  stored?: Field;
  /** All fields of the table, for the lists a sum can add up. */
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
  onClose: (navigation: LinkNavigateEvent) => void;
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
/** What a computed field and a computed column have in common. */
type Computed = { expression: string; result: FormulaResult; rounding: Rounding };

/** Narrows a field or a list's column to one type, without a cast. */
const isType = <T extends { type: string }, K extends T["type"]>(value: T, type: K): value is Extract<T, { type: K }> =>
  value.type === type;

const COLUMN_TYPES = ["text", "select", "integer", "decimal", "money", "formula"] as const;
/** A column as another type: its id, name and requirement stay, the type's settings start fresh. */
const columnAs = (column: ListColumn, type: (typeof COLUMN_TYPES)[number]): ListColumn => {
  const base = { id: column.id, name: column.name, ...(column.required ? { required: true } : {}) };
  switch (type) {
    case "text":
    case "integer":
      return { ...base, type };
    case "select":
      return { ...base, type, options: [] };
    case "decimal":
      return { ...base, type, scale: 2 };
    case "money":
      return { ...base, type, currency: "EUR", scale: 2 };
    case "formula":
      return { id: column.id, name: column.name, type, expression: "", result: { type: "decimal", scale: 2 }, rounding: "half-up" };
  }
};
/** A list and one of its number columns, as a sum names them. */
const sumWords = (source: { from: string; of: string }) => (source.from ? `${source.from} › ${source.of}` : "");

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

  // the open column of a list: the first computed one, as the mockup opens "Netto", also when the open one is gone
  const [openColumn, setOpenColumn] = createSignal<string>();
  const list = () => {
    const value = field();
    return value.type === "list" ? value : undefined;
  };
  const column = createMemo(() => {
    const value = list();
    if (!value) return undefined;
    return value.columns.find((entry) => entry.id === openColumn()) ?? value.columns.find((entry) => entry.type === "formula");
  });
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
  /** The number columns of the table's lists, which a new sum chooses from. */
  const sumSources = () =>
    props.fields.flatMap((entry) =>
      entry.type === "list"
        ? entry.columns.flatMap((c) => (c.type === "text" || c.type === "select" ? [] : [{ from: entry.name, of: c.name }]))
        : [],
    );
  const resultWords = (result: FormulaResult) =>
    [t().type(result.type), ...(result.type === "money" ? [result.currency] : []), t().digits({ count: result.scale })].join(" · ");
  /**
   * What a computed value needs: its formula, what it gives (a decimal, or money in a currency) and how it rounds.
   * `fixed` is the result the base keeps, shown in words.
   */
  const computedRows = (
    read: () => Computed | undefined,
    update: (change: (value: Computed) => Partial<Computed>) => void,
    fixed?: FormulaResult,
  ): EditorRow[] => [
    {
      label: t().formula,
      control: <Input label={t().formula} value={read()?.expression ?? ""} onInput={(expression) => update(() => ({ expression }))} />,
    },
    ...(fixed
      ? [{ label: t().result, control: resultWords(fixed) }]
      : [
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
                  const result = read()?.result;
                  return result?.type === "money" ? result.currency : "decimal";
                })()}
                onChange={(choice) =>
                  update(({ result: { scale } }) => ({
                    result: choice === "decimal" ? { type: "decimal", scale } : { type: "money", currency: choice, scale },
                  }))
                }
              />
            ),
          },
          number(
            t().digitsLabel,
            () => read()?.result.scale ?? 2,
            (scale) => update((value) => ({ result: { ...value.result, scale } })),
          ),
        ]),
    {
      label: t().roundingLabel,
      control: (
        <Select
          label={t().roundingLabel}
          options={ROUNDINGS.map((rounding) => ({ value: rounding, label: t().rounding(rounding) }))}
          value={read()?.rounding ?? "half-up"}
          onChange={(choice) => update((value) => ({ rounding: ROUNDINGS.find((rounding) => rounding === choice) ?? value.rounding }))}
        />
      ),
    },
  ];
  // memos, so a change of a value leaves them still: `on` runs again on every signal its sources read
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
          return [name, ...computedRows(of("formula"), (change) => patch("formula", (value) => ({ ...value, ...change(value) })))];
        case "sum":
          return [
            name,
            {
              label: t().sumOf,
              control: (
                <Show when={props.stored?.type !== "sum"} fallback={sumWords(of("sum")() ?? { from: "", of: "" })}>
                  <Show when={sumSources().length > 0} fallback={t().noSumSource}>
                    <Select
                      label={t().sumOf}
                      placeholder={t().chooseSum}
                      options={sumSources().map(sumWords)}
                      value={sumWords(of("sum")() ?? { from: "", of: "" })}
                      onChange={(choice) => {
                        const source = sumSources().find((entry) => sumWords(entry) === choice);
                        if (source) patch("sum", (value) => ({ ...value, ...source }));
                      }}
                    />
                  </Show>
                </Show>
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

  let columnName: HTMLInputElement | HTMLTextAreaElement | undefined;
  const setColumns = (columns: ListColumn[]) => {
    const value = list();
    if (!value) return;
    const { search, ...kept } = value;
    // the search leaves with the column it finds
    const finds = search !== undefined && columns.some((entry) => entry.id === search);
    props.onChange({ ...kept, columns, ...(finds ? { search } : {}) });
  };
  const addColumn = () => {
    const value = list();
    if (!value) return;
    let index = value.columns.length + 1;
    while (value.columns.some((entry) => entry.id === `spalte-${index}`)) index++;
    const id = `spalte-${index}`;
    setColumns([...value.columns, { id, name: t().newColumn, type: "text" }]);
    setOpenColumn(id);
    // its name is the first thing to give it
    queueMicrotask(() => {
      columnName?.focus();
      columnName?.select();
    });
  };
  const sortable = dnd.create<string, string, null>({
    onDrop: ({ active, over }) => {
      const value = list();
      if (!value || !over || active.id === over.id) return;
      const order = moved(
        value.columns.map((entry) => entry.id),
        active.id,
        over.id,
      );
      setColumns(order.flatMap((id) => value.columns.find((entry) => entry.id === id) ?? []));
    },
  });
  onCleanup(() => sortable.destroy());

  // The rows are made once per open column and type, so its controls keep their focus; each reads the column as it is
  // now, as the field's rows do.
  const columnOf =
    <K extends ListColumn["type"]>(type: K) =>
    (): Extract<ListColumn, { type: K }> | undefined => {
      const value = column();
      return value && isType(value, type) ? value : undefined;
    };
  const patchColumn = <K extends ListColumn["type"]>(type: K, change: (value: Extract<ListColumn, { type: K }>) => ListColumn) => {
    const value = columnOf(type)();
    if (value) setColumn(change(value));
  };
  const columnKey = createMemo(() => {
    const value = column();
    return value ? `${field().id}/${value.id}/${value.type}` : undefined;
  });
  const columnRows = createMemo(
    on(columnKey, (key): EditorRow[] => {
      const opened = column();
      if (!key || !opened) return [];
      const { id, type } = opened;
      // the base keeps the type, places and currency of the values it stores: only a new column chooses them
      const stored = props.stored?.type === "list" && props.stored.columns.some((entry) => entry.id === id);
      const fresh = (...rows: EditorRow[]) => (stored ? [] : rows);
      const change = (patch: (value: ListColumn) => ListColumn) => {
        const value = column();
        if (value) setColumn(patch(value));
      };
      const settings = (): EditorRow[] => {
        switch (type) {
          case "text":
            return [
              {
                label: t().maxLength,
                control: (
                  <Input
                    label={t().maxLength}
                    inputMode="numeric"
                    value={String(columnOf("text")()?.maxLength ?? "")}
                    onInput={(text) =>
                      patchColumn("text", (value) => ({ ...value, maxLength: text.trim() ? whole(text, value.maxLength ?? 0) : undefined }))
                    }
                    end={t().characters}
                  />
                ),
              },
            ];
          case "select":
            return [
              {
                label: t().choices,
                control: (
                  <TagsInput
                    label={t().choices}
                    value={columnOf("select")()?.options ?? []}
                    onChange={(options) => patchColumn("select", (value) => ({ ...value, options: [...options] }))}
                  />
                ),
              },
            ];
          case "decimal":
            return [
              ...fresh(
                number(
                  t().digitsLabel,
                  () => columnOf("decimal")()?.scale ?? 2,
                  (scale) => patchColumn("decimal", (value) => ({ ...value, scale })),
                ),
              ),
              {
                label: t().unit,
                control: (
                  <Input
                    label={t().unit}
                    value={columnOf("decimal")()?.unit ?? ""}
                    onInput={(text) => patchColumn("decimal", (value) => ({ ...value, unit: text.trim() || undefined }))}
                  />
                ),
              },
            ];
          case "money":
            return fresh(
              {
                label: t().currency,
                control: (
                  <Select
                    label={t().currency}
                    options={CURRENCIES}
                    value={columnOf("money")()?.currency ?? "EUR"}
                    onChange={(currency) => patchColumn("money", (value) => ({ ...value, currency }))}
                  />
                ),
              },
              number(
                t().digitsLabel,
                () => columnOf("money")()?.scale ?? 2,
                (scale) => patchColumn("money", (value) => ({ ...value, scale })),
              ),
            );
          case "formula":
            return computedRows(
              columnOf("formula"),
              (update) => patchColumn("formula", (value) => ({ ...value, ...update(value) })),
              stored ? columnOf("formula")()?.result : undefined,
            );
          default:
            return [];
        }
      };
      return [
        {
          label: t().name,
          control: (
            <Input
              ref={(element) => {
                columnName = element;
              }}
              label={t().columnName}
              value={column()?.name ?? ""}
              onInput={(name) => change((value) => ({ ...value, name }))}
            />
          ),
        },
        {
          label: t().columnType,
          control: stored ? (
            t().type(type)
          ) : (
            <Select
              label={t().columnType}
              options={COLUMN_TYPES.map((entry) => ({ value: entry, label: t().type(entry) }))}
              value={type}
              onChange={(choice) => {
                const next = COLUMN_TYPES.find((entry) => entry === choice);
                if (next && next !== type) change((value) => columnAs(value, next));
              }}
            />
          ),
        },
        ...settings(),
        ...(type === "formula"
          ? []
          : [
              {
                label: "",
                control: (
                  <Check
                    label={t().requiredField}
                    checked={column()?.required === true}
                    onChange={(checked) => change((value) => ({ ...value, required: checked }))}
                  />
                ),
              },
            ]),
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
          <Button
            variant="ghost"
            icon="x"
            label={t().close}
            href={props.closeHref}
            onNavigate={(navigation) => props.onClose(navigation)}
          />
        </>
      }
      rows={rows()}
      columns={
        list()
          ? {
              entries: list()?.columns ?? [],
              open: column()?.id,
              onOpen: setOpenColumn,
              add: (
                <Button icon="plus" onClick={addColumn}>
                  {t().column}
                </Button>
              ),
              over: sortable.activeId() === sortable.overId() ? undefined : (sortable.overId() ?? undefined),
              sortable: (element, id) => {
                sortable.droppable(element, () => ({ id, meta: id }));
                sortable.draggable(element, () => ({
                  id,
                  meta: id,
                  keyboard: true,
                  focusable: false,
                  handleSelector: ".gv-grip",
                  touchAction: "none",
                }));
              },
            }
          : undefined
      }
      column={(() => {
        const entry = column();
        return entry
          ? {
              name: entry.name,
              actions: (
                <Show when={(list()?.columns.length ?? 0) > 1}>
                  <Button
                    variant="ghost"
                    danger
                    icon="trash"
                    label={t().deleteColumn({ name: entry.name })}
                    onClick={() => setColumns((list()?.columns ?? []).filter((kept) => kept.id !== entry.id))}
                  />
                </Show>
              ),
              rows: columnRows(),
              examples: entry.type === "formula" ? examples(entry) : [],
            }
          : undefined;
      })()}
    />
  );
}
