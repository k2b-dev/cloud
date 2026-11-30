import { Avatar, Button, Canvas, createDraft, Dialog, Field, Input, Menu, Pane, UnsavedBar, useLocale, useToast } from "@k2b/ui/v2";
import { createMemo, createSignal, For, Match, Show, Switch } from "solid-js";
import type { InvoiceDetail, InvoiceLine } from "../_fixtures/rechnungen";
import GridsV2Frame from "../_frame/GridsV2Frame";
import { product } from "../exact";
import { v2Messages } from "../messages";
import type { Base, ListColumn, TableConfig } from "../model";
import { v2Paths } from "../paths";
import ListEditor, { type GridColumn } from "./ListEditor";
import { centsOf, parseDay, parseDecimal, showCents, showDay, showDecimal } from "./values";

export type RecordScreenProps = {
  base: Base;
  config: TableConfig;
  detail: InvoiceDetail;
  /** The records before and after this one in the table's order, for the head's arrows. */
  neighbours: { previous?: string; next?: string };
};

/** What the record's draft holds: its scalar fields and each line of "Positionen" under `line:<n>`. */
type RecordDraft = Record<string, string | InvoiceLine | undefined>;

const LINE = "line:";
const lineKeys = (draft: RecordDraft) =>
  Object.keys(draft)
    .filter((key) => key.startsWith(LINE) && draft[key] !== undefined)
    .sort((left, right) => Number(left.slice(LINE.length)) - Number(right.slice(LINE.length)));
const lineAt = (draft: RecordDraft, key: string): InvoiceLine | undefined => {
  const value = draft[key];
  return value && typeof value === "object" ? value : undefined;
};
const text = (draft: RecordDraft, key: string) => {
  const value = draft[key];
  return typeof value === "string" ? value : "";
};

/**
 * A record of Grids v2, ported from cloud-dev/grids-v2-neu v19 (part 5 A and C, approved by the maintainer: "flache
 * Feldliste, Label links, Positionen als kompaktes 32-px-Raster ohne Zell-Kästen, Summen als normale Felder"): the
 * tinted head with the record's title, who made it, its facts and deeds; every field in the order of the table's
 * fields with its label on the left, the list as the compact list editor, computed fields read only with who computed
 * them; the Verlauf beside it. Changes wait in one draft until "Speichern"; a rule of the table that the record breaks
 * stands under the head with the way to its field.
 */
export default function RecordScreen(props: RecordScreenProps) {
  const locale = useLocale();
  const t = () => v2Messages.resolve([locale()]).t;
  const toast = useToast();
  const invoice = () => props.detail.invoice;
  const draft = createDraft<RecordDraft>({
    datum: invoice().date,
    leistungsdatum: props.detail.leistungsdatum ?? "",
    bestellnummer: props.detail.bestellnummer,
    ...Object.fromEntries(props.detail.lines.map((line, index) => [`${LINE}${index}`, line])),
  });
  const [ruleError, setRuleError] = createSignal<string>();
  const [triedSave, setTriedSave] = createSignal(false);
  const [editing, setEditing] = createSignal<number>();
  // what the phone's row editor holds until "Fertig" applies it, by column
  const [rowText, setRowText] = createSignal<Record<string, string>>({});
  const openRow = (row: number) => {
    setRowText(Object.fromEntries(columns().map((entry) => [entry.id, entry.show(row)])));
    setEditing(row);
  };
  const applyRow = () => {
    const row = editing();
    if (row === undefined) return;
    for (const entry of columns()) if (!entry.computed) entry.set?.(row, rowText()[entry.id] ?? "");
    setEditing(undefined);
  };
  const field = (id: string) => props.config.fields.find((entry) => entry.id === id);
  const name = (id: string) => field(id)?.name ?? id;
  const list = () => {
    const value = field("positionen");
    return value?.type === "list" ? value : undefined;
  };
  const column = (id: string) => list()?.columns.find((entry) => entry.id === id);
  const keys = createMemo(() => lineKeys(draft.value()));
  const line = (row: number) => lineAt(draft.value(), keys()[row] ?? "");
  // a row that misses a required value is no part of the record yet: no amount, not in the sums
  const lineNet = (row: number) => {
    const value = line(row);
    if (!value?.menge || !value.einzelpreis || !value.bezeichnung.trim()) return undefined;
    return product(value.menge, value.einzelpreis, 2, "half-up").rounded;
  };
  const net = () => keys().reduce((sum, _key, row) => sum + (lineNet(row) ? centsOf(lineNet(row) ?? "0") : 0), 0);
  const final = () => invoice().state !== "draft";
  const gross = () => props.detail.computed?.brutto;
  const open = () => (gross() === undefined ? undefined : (gross() ?? 0) - props.detail.bezahlt);
  const title = () =>
    final()
      ? `${invoice().number} · ${invoice().customer.name}`
      : `${invoice().customer.name} · ${showDay(text(draft.value(), "datum"), locale())}`;
  const recordName = () => props.config.recordName;

  const setLine = (row: number, patch: Partial<InvoiceLine>) => {
    const key = keys()[row];
    const value = key ? line(row) : undefined;
    if (key && value) draft.set(key, { ...value, ...patch });
  };
  const addLine = () => {
    const last = keys().at(-1);
    const next = last ? Number(last.slice(LINE.length)) + 1 : 0;
    draft.set(`${LINE}${next}`, { bezeichnung: "", menge: "1.000", einzelpreis: "", ustSatz: "19.00" });
  };
  const removeLine = (row: number) => {
    const key = keys()[row];
    if (key) draft.set(key, undefined);
  };

  // a problem of the list: a required value missing in a row that holds something, or every row after a save
  const problems = createMemo(() => {
    const found: { row: number; column: string }[] = [];
    keys().forEach((_key, row) => {
      const value = line(row);
      if (!value) return;
      const touched = triedSave() || Boolean(value.menge && value.einzelpreis);
      if (touched && !value.bezeichnung.trim()) found.push({ row, column: "bezeichnung" });
    });
    return found;
  });
  const problemText = () => {
    const first = problems()[0];
    return first ? t().missingIn({ row: first.row + 1, column: column(first.column)?.name ?? first.column }) : undefined;
  };

  const decimalColumn = (id: string, scale: number, options: { currency?: string; unit?: string }): GridColumn => {
    const spec = column(id);
    return {
      id,
      name: spec?.name ?? id,
      number: true,
      required: spec?.required,
      show: (row) =>
        showDecimal(line(row)?.[id === "menge" ? "menge" : id === "einzelpreis" ? "einzelpreis" : "ustSatz"] ?? "", locale(), options),
      set: (row, typed) => {
        const value = parseDecimal(typed, locale(), scale);
        if (value === undefined && typed.trim()) return false;
        setLine(
          row,
          id === "menge" ? { menge: value ?? "" } : id === "einzelpreis" ? { einzelpreis: value ?? "" } : { ustSatz: value ?? "" },
        );
        return true;
      },
    };
  };
  const scaleOf = (spec: ListColumn | undefined, fallback: number) =>
    spec && (spec.type === "decimal" || spec.type === "money") ? spec.scale : fallback;
  const columns = (): GridColumn[] => [
    {
      id: "bezeichnung",
      name: column("bezeichnung")?.name ?? "",
      required: true,
      show: (row) => line(row)?.bezeichnung ?? "",
      set: (row, typed) => {
        setLine(row, { bezeichnung: typed });
        return true;
      },
    },
    decimalColumn("menge", scaleOf(column("menge"), 3), {}),
    decimalColumn("einzelpreis", scaleOf(column("einzelpreis"), 4), { currency: "EUR" }),
    decimalColumn("ust-satz", scaleOf(column("ust-satz"), 2), { unit: "%" }),
    {
      id: "netto",
      name: column("netto")?.name ?? "",
      number: true,
      computed: true,
      show: (row) => (lineNet(row) ? showDecimal(lineNet(row) ?? "", locale(), { currency: "EUR" }) : "–"),
    },
  ];

  const save = async (value: RecordDraft) => {
    setTriedSave(true);
    const problem = problemText();
    if (problem) throw new Error(problem);
    if (props.detail.rule && !text(value, props.detail.rule.field).trim()) {
      setRuleError(props.detail.rule.message);
      throw new Error(props.detail.rule.message);
    }
    setRuleError(undefined);
    setTriedSave(false);
    return value;
  };
  const finalise = async () => {
    if (
      await Dialog.confirm({
        title: t().finaliseQuestion({ record: recordName() }),
        description: t().finaliseDetail,
        confirm: t().finalise,
      })
    )
      toast(t().finaliseLater, { status: "ok" });
  };
  const remove = async () => {
    if (await Dialog.confirm({ title: t().deleteQuestion({ name: title() }), description: t().deleteDetail, confirm: t().deleteRecord }))
      location.assign(`${v2Paths.table(props.base.id, props.config.id)}?group=zustand`);
  };
  let orderInput: HTMLInputElement | undefined;
  const recordHref = (id: string) => v2Paths.record(props.base.id, props.config.id, id);

  return (
    <GridsV2Frame
      base={props.base}
      current={props.config.id}
      primary={final() ? undefined : { label: t().finalise, icon: "lock", onClick: () => void finalise() }}
    >
      <Pane label={title()} scrollKey={`grids-record-${invoice().id}`}>
        <Canvas label={title()}>
          <div class="gv-rec">
            <header class="gv-dhead">
              <div class="gv-top">
                <span class="gv-mark gv-m40">
                  <i class="ti ti-table" aria-hidden="true" />
                </span>
                <div class="gv-dname">
                  <h1>{title()}</h1>
                  <p class="gv-ometa">
                    {t().createdBy({ record: recordName(), at: props.detail.created.at, by: props.detail.created.by })}
                  </p>
                </div>
                <div class="gv-acts2">
                  {/* without a record before or after, the arrow is a dimmed button, not a link without an address */}
                  <Show when={props.neighbours.previous} fallback={<Button icon="chevron-up" label={t().previous} disabled />}>
                    {(id) => <Button icon="chevron-up" label={t().previous} href={recordHref(id())} />}
                  </Show>
                  <Show when={props.neighbours.next} fallback={<Button icon="chevron-down" label={t().next} disabled />}>
                    {(id) => <Button icon="chevron-down" label={t().next} href={recordHref(id())} />}
                  </Show>
                  <Show when={!final()}>
                    <Button icon="trash" onClick={() => void remove()}>
                      {t().deleteRecord}
                    </Button>
                    <Button variant="primary" icon="lock" floats onClick={() => void finalise()}>
                      {t().finalise}
                    </Button>
                  </Show>
                  <Menu
                    label={t().recordActions}
                    items={[{ label: t().open, icon: "table", href: `${v2Paths.table(props.base.id, props.config.id)}?group=zustand` }]}
                  />
                </div>
              </div>
              <dl class="gv-dfacts">
                <div>
                  <dt>{t().state}</dt>
                  <dd>
                    <span class="gv-dot" data-ok={final() ? "" : undefined} />
                    {final() ? t().stateFinal : t().stateDraft}
                  </dd>
                </div>
                <Show
                  when={final()}
                  fallback={
                    <div>
                      <dt>{name("netto")}</dt>
                      <dd>{showCents(net(), locale())}</dd>
                    </div>
                  }
                >
                  <div>
                    <dt>{name("brutto")}</dt>
                    <dd>{showCents(gross(), locale())}</dd>
                  </div>
                  <div>
                    <dt>{name("offen")}</dt>
                    <dd>{showCents(open(), locale())}</dd>
                  </div>
                </Show>
              </dl>
              <Show when={ruleError()}>
                {(message) => (
                  <div class="gv-rec-err" role="alert">
                    <i class="ti ti-alert-circle" aria-hidden="true" />
                    <span>
                      <b>{t().notSaved}</b> {message()}
                    </span>
                    <span class="gv-rec-err-act">
                      <Button onClick={() => orderInput?.focus()}>{t().goTo({ field: name(props.detail.rule?.field ?? "") })}</Button>
                    </span>
                  </div>
                )}
              </Show>
            </header>
            <div class="gv-dbody">
              <div class="gv-dmain">
                <dl class="gv-fl">
                  <For each={props.config.fields}>
                    {(entry) => (
                      <>
                        <dt>
                          <label for={`gv-f-${entry.id}`}>{entry.name}</label>
                        </dt>
                        <Switch>
                          <Match when={entry.type === "sequence"}>
                            <dd class={invoice().number ? "gv-mono" : "gv-muted"}>{invoice().number ?? "–"}</dd>
                          </Match>
                          <Match when={entry.type === "reference"}>
                            <dd>
                              <span class="gv-av gv-s22" style={{ "--h": invoice().customer.color }} aria-hidden="true">
                                {invoice().customer.initials}
                              </span>
                              <span class="gv-ref">{invoice().customer.name}</span>
                            </dd>
                          </Match>
                          <Match when={entry.type === "date"}>
                            <dd>
                              <input
                                id={`gv-f-${entry.id}`}
                                class="gv-fin"
                                disabled={final()}
                                value={showDay(text(draft.value(), entry.id), locale())}
                                onChange={(event) => {
                                  const day = parseDay(event.currentTarget.value, locale());
                                  if (day || !event.currentTarget.value.trim()) draft.set(entry.id, day ?? "");
                                  event.currentTarget.value = showDay(text(draft.value(), entry.id), locale());
                                }}
                              />
                            </dd>
                          </Match>
                          <Match when={entry.type === "text"}>
                            <dd>
                              <input
                                id={`gv-f-${entry.id}`}
                                ref={(element) => {
                                  if (entry.id === props.detail.rule?.field) orderInput = element;
                                }}
                                class="gv-fin"
                                disabled={final()}
                                placeholder="–"
                                aria-invalid={ruleError() && entry.id === props.detail.rule?.field ? "true" : undefined}
                                value={text(draft.value(), entry.id)}
                                onInput={(event) => {
                                  draft.set(entry.id, event.currentTarget.value);
                                  setRuleError(undefined);
                                }}
                              />
                            </dd>
                          </Match>
                          <Match when={entry.type === "person"}>
                            <dd>
                              <For each={props.detail.zustaendig}>
                                {(principal) => (
                                  <span class="gv-pp" data-gone={principal.name ? undefined : ""}>
                                    <Show
                                      when={principal.kind === "account" && principal.name}
                                      fallback={
                                        <span class="gv-gm" aria-hidden="true">
                                          <i
                                            class={`ti ti-${principal.name ? "users" : principal.kind === "group" ? "users-minus" : "user-off"}`}
                                          />
                                        </span>
                                      }
                                    >
                                      <Avatar
                                        name={principal.name ?? ""}
                                        initials={principal.initials}
                                        color={principal.color}
                                        decorative
                                      />
                                    </Show>
                                    {principal.name ?? (principal.kind === "group" ? t().deletedGroup : t().deletedPerson)}
                                  </span>
                                )}
                              </For>
                            </dd>
                          </Match>
                          <Match when={entry.type === "list"}>
                            <dd class="gv-blk">
                              <ListEditor
                                t={t()}
                                label={entry.name}
                                columns={columns()}
                                rows={keys().length}
                                errors={new Set(problems().map((problem) => `${problem.row}:${problem.column}`))}
                                error={problemText()}
                                onAdd={addLine}
                                onRemove={removeLine}
                                onOpenRow={openRow}
                                phone={(row) => ({
                                  name: line(row)?.bezeichnung ?? "",
                                  amount: lineNet(row) ? showDecimal(lineNet(row) ?? "", locale(), { currency: "EUR" }) : "–",
                                  meta: `${showDecimal(line(row)?.menge ?? "", locale())} × ${showDecimal(line(row)?.einzelpreis ?? "", locale(), { currency: "EUR" })} · ${showDecimal(line(row)?.ustSatz ?? "", locale(), { unit: "%" })}`,
                                })}
                              />
                            </dd>
                          </Match>
                          <Match when={entry.id === "netto"}>
                            <dd class="gv-cv">{showCents(net(), locale())}</dd>
                          </Match>
                          <Match when={entry.id === "ust" || entry.id === "brutto"}>
                            <dd class="gv-cv">
                              {showCents(entry.id === "ust" ? props.detail.computed?.ust : props.detail.computed?.brutto, locale())}
                              <Show when={props.detail.computed && !final()}>
                                <span class="gv-byc">{t().computedBy({ who: props.detail.computed?.by ?? "" })}</span>
                              </Show>
                            </dd>
                          </Match>
                          <Match when={entry.id === "bezahlt"}>
                            <dd class="gv-cv">{showCents(props.detail.bezahlt, locale())}</dd>
                          </Match>
                          <Match when={entry.id === "offen"}>
                            <dd class="gv-cv">{showCents(open(), locale())}</dd>
                          </Match>
                          <Match when={entry.type === "file"}>
                            <dd>
                              <Show
                                when={entry.id === "pdf" ? props.detail.files.pdf : props.detail.files.eRechnung}
                                fallback={
                                  <Button icon="upload" disabled={final()}>
                                    {t().addFile}
                                  </Button>
                                }
                              >
                                {(file) => (
                                  <span class="gv-fchip">
                                    <i class={`ti ti-${entry.id === "pdf" ? "file-type-pdf" : "file-code"}`} aria-hidden="true" />
                                    {file()}
                                  </span>
                                )}
                              </Show>
                            </dd>
                          </Match>
                        </Switch>
                      </>
                    )}
                  </For>
                </dl>
              </div>
              <aside class="gv-dside" aria-label={t().history}>
                <section class="gv-dsec">
                  <h2>
                    {t().history}
                    <span class="gv-lnk">{t().allHistory({ count: props.detail.history.length })}</span>
                  </h2>
                  <ul class="gv-vlist">
                    <For each={props.detail.history}>
                      {(entry) => (
                        <li class="gv-vline">
                          <Show
                            when={!entry.who.code}
                            fallback={
                              <span class="gv-mark gv-m24" style={{ "--c": "#7c3aed" }} aria-hidden="true">
                                <i class="ti ti-code" />
                              </span>
                            }
                          >
                            <Avatar name={entry.who.name} initials={entry.who.initials} color={entry.who.color} decorative />
                          </Show>
                          <span class="gv-vt">
                            <b>{entry.who.name}</b> {entry.what}
                            <span>{entry.when}</span>
                          </span>
                        </li>
                      )}
                    </For>
                  </ul>
                </section>
              </aside>
            </div>
          </div>
        </Canvas>
        <Dialog
          title={t().editRow({ row: (editing() ?? 0) + 1 })}
          open={editing() !== undefined}
          onOpenChange={(open) => {
            if (!open) setEditing(undefined);
          }}
          foot={
            <>
              <Button
                icon="trash"
                onClick={() => {
                  removeLine(editing() ?? 0);
                  setEditing(undefined);
                }}
              >
                {t().removeRow({ row: "" })}
              </Button>
              <Button variant="primary" onClick={applyRow}>
                {t().done}
              </Button>
            </>
          }
        >
          <For each={columns().filter((entry) => !entry.computed)}>
            {(entry) => (
              <Field label={entry.name}>
                <Input
                  value={rowText()[entry.id] ?? ""}
                  inputMode={entry.number ? "decimal" : undefined}
                  onInput={(typed) => setRowText((current) => ({ ...current, [entry.id]: typed }))}
                />
              </Field>
            )}
          </For>
        </Dialog>
        <UnsavedBar draft={draft} onSave={save} />
      </Pane>
    </GridsV2Frame>
  );
}
