import { Button, Check, Icon, Input, Menu, type MenuEntry, Select, TagsInput, useLocale } from "@k2b/ui/v2";
import { createMemo, createSignal, For, type JSX, Match, Show, Switch } from "solid-js";
import { describeColumn, FIELD_ICONS } from "../describe";
import { decimalText, product } from "../exact";
import { v2Messages } from "../messages";
import type { Field, ListColumn, Rounding } from "../model";

export type FieldEditorProps = {
  field: Field;
  /** The other tables of the base, for a reference. */
  tables: string[];
  /** Rows the example of a formula column multiplies, by `<field>/<column>`. */
  examples: Record<string, [string, string][]>;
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
const CURRENCIES = ["EUR", "CHF", "USD", "GBP"];

/** A whole number typed into a field, or the fallback while it is no number. */
const whole = (value: string, fallback: number) => (/^\d+$/.test(value.trim()) ? Number(value) : fallback);

/**
 * The editor of one field beside the list of fields (mockup part 4 A, the open list "Positionen"): its name, the
 * settings of its type, and for a list its columns with the open column's settings. Every change goes into the
 * table's draft; nothing is stored before the schema change dialog.
 */
export default function FieldEditor(props: FieldEditorProps) {
  const locale = useLocale();
  const t = () => v2Messages.resolve([locale()]).t;
  const row = (label: string, control: JSX.Element) => (
    <div class="gv-ef">
      <span class="gv-ef-l" aria-hidden="true">
        {label}
      </span>
      {control}
    </div>
  );
  const name = () =>
    row(t().name, <Input label={t().name} value={props.field.name} onInput={(value) => props.onChange({ ...props.field, name: value })} />);
  const required = () => (
    <div class="gv-ef">
      <span />
      <Check
        label={t().requiredField}
        checked={props.field.required === true}
        onChange={(checked) => props.onChange({ ...props.field, required: checked })}
      />
    </div>
  );
  return (
    <aside class="gv-editor" aria-label={props.field.name}>
      <a class="gv-back" href={props.closeHref} onClick={(event) => props.onClose(event)}>
        <Icon name="chevron-left" />
        {t().fields}
      </a>
      <h2>
        <span class="gv-mark gv-m28">
          <Icon name={FIELD_ICONS[props.field.type]} />
        </span>
        <span class="gv-editor-nm">{props.field.name}</span>
        <span class="gv-editor-acts">
          <Menu
            label={t().fieldActions({ name: props.field.name })}
            items={[
              { label: t().changeType, icon: "arrows-exchange", items: props.types((type) => props.onChangeType(type)) },
              "separator",
              { label: t().deleteField, icon: "trash", danger: true, onClick: () => props.onDelete() },
            ]}
          />
          <Button variant="ghost" icon="x" label={t().close} href={props.closeHref} onClick={(event) => props.onClose(event)} />
        </span>
      </h2>
      <div class="gv-ef-first">{name()}</div>
      <Switch>
        <Match when={props.field.type === "text" && props.field}>
          {(field) => (
            <>
              {row(
                t().maxLength,
                <Input
                  label={t().maxLength}
                  inputMode="numeric"
                  value={String(field().maxLength ?? "")}
                  onInput={(value) =>
                    props.onChange({ ...field(), maxLength: value.trim() ? whole(value, field().maxLength ?? 0) : undefined })
                  }
                  end={<span class="gv-suffix">{t().characters}</span>}
                />,
              )}
              {required()}
            </>
          )}
        </Match>
        <Match when={props.field.type === "select" && props.field}>
          {(field) => (
            <>
              {row(
                t().choices,
                <TagsInput value={field().options} onChange={(options) => props.onChange({ ...field(), options: [...options] })} />,
              )}
              {required()}
            </>
          )}
        </Match>
        <Match when={props.field.type === "decimal" && props.field}>
          {(field) => (
            <>
              {row(
                t().digitsLabel,
                <Input
                  label={t().digitsLabel}
                  inputMode="numeric"
                  value={String(field().scale)}
                  onInput={(value) => props.onChange({ ...field(), scale: whole(value, field().scale) })}
                />,
              )}
              {row(
                t().unit,
                <Input
                  label={t().unit}
                  value={field().unit ?? ""}
                  onInput={(value) => props.onChange({ ...field(), unit: value.trim() || undefined })}
                />,
              )}
              {required()}
            </>
          )}
        </Match>
        <Match when={props.field.type === "money" && props.field}>
          {(field) => (
            <>
              {row(
                t().currency,
                <Select
                  label={t().currency}
                  options={CURRENCIES}
                  value={field().currency}
                  onChange={(currency) => props.onChange({ ...field(), currency })}
                />,
              )}
              {row(
                t().digitsLabel,
                <Input
                  label={t().digitsLabel}
                  inputMode="numeric"
                  value={String(field().scale ?? 2)}
                  onInput={(value) => props.onChange({ ...field(), scale: whole(value, field().scale ?? 2) })}
                />,
              )}
              {required()}
            </>
          )}
        </Match>
        <Match when={props.field.type === "sequence" && props.field}>
          {(field) =>
            row(
              t().formatLabel,
              <Input label={t().formatLabel} value={field().format} onInput={(format) => props.onChange({ ...field(), format })} />,
            )
          }
        </Match>
        <Match when={props.field.type === "reference" && props.field}>
          {(field) => (
            <>
              {row(
                t().table,
                <Select
                  label={t().table}
                  options={props.tables}
                  value={field().table}
                  onChange={(table) => props.onChange({ ...field(), table })}
                />,
              )}
              {required()}
            </>
          )}
        </Match>
        <Match when={props.field.type === "person" && props.field}>
          {(field) => (
            <>
              <div class="gv-ef">
                <span />
                <Check
                  label={t().severalPeople}
                  checked={field().multiple === true}
                  onChange={(multiple) => props.onChange({ ...field(), multiple })}
                />
              </div>
              {required()}
            </>
          )}
        </Match>
        <Match when={props.field.type === "date" && props.field}>
          {(field) => (
            <>
              <div class="gv-ef">
                <span />
                <Check label={t().withTime} checked={field().time === true} onChange={(time) => props.onChange({ ...field(), time })} />
              </div>
              {required()}
            </>
          )}
        </Match>
        <Match when={props.field.type === "formula" && props.field}>
          {(field) =>
            row(
              t().formula,
              <Input label={t().formula} value={field().expression} onInput={(expression) => props.onChange({ ...field(), expression })} />,
            )
          }
        </Match>
        <Match when={props.field.type === "sum" && props.field}>
          {(field) => row(t().sumOf, <span class="gv-ro">{`${field().from} › ${field().of}`}</span>)}
        </Match>
        <Match when={props.field.type === "list" && props.field}>
          {(field) => <ListSettings field={field()} examples={props.examples} onChange={props.onChange} />}
        </Match>
        <Match
          when={
            props.field.type === "longtext" || props.field.type === "boolean" || props.field.type === "file" || props.field.type === "app"
          }
        >
          {required()}
        </Match>
      </Switch>
    </aside>
  );
}

/** A list's settings: how many rows, what the search finds, its columns, and the open column's settings. */
function ListSettings(props: {
  field: Extract<Field, { type: "list" }>;
  examples: Record<string, [string, string][]>;
  onChange: (next: Field) => void;
}) {
  const locale = useLocale();
  const t = () => v2Messages.resolve([locale()]).t;
  // the open column: the first computed one, as the mockup opens "Netto"
  const [open, setOpen] = createSignal(props.field.columns.find((column) => column.type === "formula")?.id ?? props.field.columns[0]?.id);
  const formulaColumn = createMemo(() => {
    const entry = props.field.columns.find((column) => column.id === open());
    return entry?.type === "formula" ? entry : undefined;
  });
  const addColumn = () => {
    const id = `spalte-${props.field.columns.length + 1}`;
    props.onChange({ ...props.field, columns: [...props.field.columns, { id, name: t().newColumn, type: "text" }] });
    setOpen(id);
  };
  const setColumn = (next: ListColumn) =>
    props.onChange({ ...props.field, columns: props.field.columns.map((entry) => (entry.id === next.id ? next : entry)) });
  const texts = () => props.field.columns.filter((entry) => entry.type === "text");
  return (
    <>
      <div class="gv-ef">
        <span class="gv-ef-l" aria-hidden="true">
          {t().atMost}
        </span>
        <Input
          label={t().atMost}
          inputMode="numeric"
          value={String(props.field.maxItems)}
          onInput={(value) => props.onChange({ ...props.field, maxItems: whole(value, props.field.maxItems) })}
          end={<span class="gv-suffix">{t().rows}</span>}
        />
      </div>
      <div class="gv-ef">
        <span class="gv-ef-l" aria-hidden="true">
          {t().searchFinds}
        </span>
        <Select
          label={t().searchFinds}
          options={texts().map((entry) => ({ value: entry.id, label: entry.name }))}
          value={props.field.search ?? ""}
          onChange={(search) => props.onChange({ ...props.field, search })}
        />
      </div>
      <section class="gv-esec" aria-label={t().columnsTitle}>
        <h3>
          {t().columnsTitle}
          <em>{props.field.columns.length}</em>
          <span class="gv-esec-act">
            <Button icon="plus" onClick={addColumn}>
              {t().column}
            </Button>
          </span>
        </h3>
        <table class="gv-subtbl">
          <tbody>
            <For each={props.field.columns}>
              {(entry) => (
                <tr data-on={entry.id === open() ? "" : undefined}>
                  <td>
                    <Icon name="grip-vertical" />
                  </td>
                  <td>
                    <button type="button" class="gv-subtbl-open" aria-pressed={entry.id === open()} onClick={() => setOpen(entry.id)}>
                      {entry.name}
                    </button>
                  </td>
                  <td class="gv-ty">{describeColumn(entry, t())}</td>
                </tr>
              )}
            </For>
          </tbody>
        </table>
      </section>
      <Show when={formulaColumn()}>
        {(entry) => <FormulaColumn field={props.field} column={entry()} examples={props.examples} onChange={setColumn} />}
      </Show>
    </>
  );
}

type FormulaListColumn = Extract<ListColumn, { type: "formula" }>;

/** The open computed column of a list: its formula, its result, its rounding and an example with real rows. */
function FormulaColumn(props: {
  field: Extract<Field, { type: "list" }>;
  column: FormulaListColumn;
  examples: Record<string, [string, string][]>;
  onChange: (next: ListColumn) => void;
}) {
  const locale = useLocale();
  const t = () => v2Messages.resolve([locale()]).t;
  const result = () => props.column.result;
  const currency = () => {
    const value = result();
    return value.type === "money" ? value.currency : undefined;
  };
  const resultLabel = (scale: number) =>
    [t().type(result().type), currency(), t().digits({ count: scale })].filter((part) => part !== undefined).join(" · ");
  const examples = () => props.examples[`${props.field.id}/${props.column.id}`] ?? [];
  return (
    <section class="gv-esec" aria-label={t().columnNamed({ name: props.column.name })}>
      <h3>{t().columnNamed({ name: props.column.name })}</h3>
      <div class="gv-ef">
        <span class="gv-ef-l" aria-hidden="true">
          {t().formula}
        </span>
        <Input
          label={t().formula}
          value={props.column.expression}
          onInput={(expression) => props.onChange({ ...props.column, expression })}
        />
      </div>
      <div class="gv-ef">
        <span class="gv-ef-l" aria-hidden="true">
          {t().result}
        </span>
        <Select
          label={t().result}
          options={[0, 2, 3, 4].map((scale) => ({ value: String(scale), label: resultLabel(scale) }))}
          value={String(result().scale)}
          onChange={(scale) => props.onChange({ ...props.column, result: { ...result(), scale: whole(scale, result().scale) } })}
        />
      </div>
      <div class="gv-ef">
        <span class="gv-ef-l" aria-hidden="true">
          {t().roundingLabel}
        </span>
        <Select
          label={t().roundingLabel}
          options={ROUNDINGS.map((rounding) => ({ value: rounding, label: t().rounding(rounding) }))}
          value={props.column.rounding}
          onChange={(value) =>
            props.onChange({ ...props.column, rounding: ROUNDINGS.find((rounding) => rounding === value) ?? props.column.rounding })
          }
        />
      </div>
      <Show when={examples().length > 0}>
        <p class="gv-example">
          <For each={examples()}>
            {([a, b], index) => {
              const computed = () => product(a, b, result().scale, props.column.rounding);
              return (
                <>
                  <Show when={index() > 0}>
                    <br />
                  </Show>
                  {decimalText(a, locale())} × {decimalText(b, locale(), currency())} ={" "}
                  {decimalText(computed().exact, locale(), currency())} → <b>{decimalText(computed().rounded, locale(), currency())}</b>
                </>
              );
            }}
          </For>
        </p>
      </Show>
    </section>
  );
}
