import { Button, Canvas, Check, Dialog, Icon, Text, useLocale } from "@k2b/ui/v2";
import { createMemo, createSignal, For, Match, onCleanup, onMount, Show, Switch } from "solid-js";
import { describeField, FIELD_ICONS } from "../describe";
import { v2Messages } from "../messages";
import type { DryRun } from "../model";
import { WordsText } from "./FieldList";
import { type FieldChange, removedColumns } from "./schema-change";

export type SchemaChangeDialogProps = {
  open: boolean;
  table: { name: string; recordName: string; records: number; schemaVersion: number };
  base: string;
  changes: FieldChange[];
  /** What the dry run found for all of them. */
  dryRun: DryRun;
  /** The change is on its way: the dialog holds still until the base answers. */
  busy?: boolean;
  /** The address of a record whose value fails, to correct it there. */
  recordHref: (id: string) => string;
  /** The person changes the schema; `clearFailing` empties the values that fail. */
  onChange: (options: { clearFailing: boolean }) => void;
  /** The person adds a new field instead of a change that cannot be made. */
  onAddInstead: () => void;
  onCancel: () => void;
};

/**
 * The schema change dialog, ported from cloud-dev/grids-v2-neu v19 (part 6): every change to the fields goes through
 * it. It names every change, what goes with a deleted field or column, and the dry run of every field whose values
 * convert, with its counts and a few values before and after; it offers to empty the values that fail, names the
 * backup when Grids makes one, and changes only when nothing fails. What takes values away is a red button. A change
 * that finalised records forbid is refused, a new type with the way out: a new field. On the phone it is a sheet with
 * the failing values only.
 */
export default function SchemaChangeDialog(props: SchemaChangeDialogProps) {
  const locale = useLocale();
  const t = () => v2Messages.resolve([locale()]).t;
  const number = (value: number) => value.toLocaleString(locale());
  const [clearFailing, setClearFailing] = createSignal(false);
  const [seconds, setSeconds] = createSignal(0);
  onMount(() => {
    const started = Date.now();
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 1000);
    onCleanup(() => clearInterval(timer));
  });
  const one = () => (props.changes.length === 1 ? props.changes[0] : undefined);
  const blocked = () => props.dryRun.blocked;
  const failing = () => props.dryRun.conversions.some((run) => run.failing > 0);
  const ready = () => !blocked() && (!failing() || clearFailing());
  /** The columns a changed list loses. */
  const columnsOf = (change: FieldChange) =>
    change.kind === "edit" && change.before.type === "list" && change.after.type === "list"
      ? removedColumns(change.before, change.after)
      : [];
  /** The change takes values away: a field, a column, or the values that fail. */
  const deletes = () =>
    props.changes.some((change) => change.kind === "remove" || columnsOf(change).length > 0) || (failing() && clearFailing());
  const typeChange = () => {
    const change = one();
    return change?.kind === "type" ? change : undefined;
  };
  const lineOf = (change: FieldChange) => {
    switch (change.kind) {
      case "type":
        return t().becomes({ name: change.before.name, type: t().type(change.after.type) });
      case "rename":
        return t().isRenamed({ name: change.before.name, next: change.after.name });
      case "add":
        return t().addsField({ name: change.after.name });
      case "remove":
        return t().removesField({ name: change.before.name });
      case "edit":
        return t().changesField({ name: change.after.name });
      default:
        return t().reorders;
    }
  };
  const title = createMemo(() => {
    const change = one();
    if (!change) return t().changesOf({ count: props.changes.length, table: props.table.name });
    return change.kind === "remove" ? t().deleteFieldQuestion({ name: change.before.name }) : lineOf(change);
  });
  return (
    <Dialog
      title={title()}
      open={props.open}
      busy={props.busy}
      onOpenChange={(open) => {
        if (!open) props.onCancel();
      }}
      foot={
        <Show
          when={!blocked()}
          fallback={
            <>
              <Button onClick={() => props.onCancel()}>{t().cancel}</Button>
              <Show when={typeChange()}>
                <Button variant="primary" icon="plus" onClick={() => props.onAddInstead()}>
                  {t().addInstead}
                </Button>
              </Show>
            </>
          }
        >
          <Text type="meta">{t().dryRunAgo({ seconds: seconds() })}</Text>
          <Button disabled={props.busy} onClick={() => props.onCancel()}>
            {t().cancel}
          </Button>
          <Button
            variant="primary"
            danger={deletes()}
            busy={props.busy}
            disabled={!ready()}
            onClick={() => props.onChange({ clearFailing: clearFailing() })}
          >
            {one()?.kind === "remove" ? t().deleteField : t().change}
          </Button>
        </Show>
      }
    >
      <Canvas label={title()}>
        <div class="gv-sc">
          <p class="gv-sc-sub">{t().recordsOf({ table: props.table.name, formatted: number(props.table.records) })}</p>
          <Switch>
            <Match when={blocked()}>
              {(refusal) => (
                <div class="gv-blocked" role="alert">
                  <Icon name="lock" />
                  <span>
                    <b>{t().cannot}</b>{" "}
                    {t()[refusal().adds ? "blockedComputed" : "blockedFinalised"]({
                      formatted: number(refusal().finalised),
                      records: props.table.name,
                      field: refusal().field,
                    })}
                    <Show when={typeChange()}> {t().insteadHint}</Show>
                  </span>
                </div>
              )}
            </Match>
            <Match when={true}>
              <ol class="gv-steps" aria-label={title()}>
                <li data-done="">
                  <span class="gv-n">
                    <Icon name="check" />
                  </span>
                  {t().stepPreview}
                </li>
                <li class="gv-sep" aria-hidden="true" />
                <li aria-current="step">
                  <span class="gv-n">2</span>
                  {t().stepDryRun}
                </li>
                <li class="gv-sep" aria-hidden="true" />
                <li>
                  <span class="gv-n">3</span>
                  {t().stepChange}
                </li>
              </ol>
              <Show
                when={typeChange()}
                fallback={
                  <ul class="gv-sc-list">
                    <For each={props.changes}>
                      {(change) => (
                        <li>
                          {lineOf(change)}
                          <For each={columnsOf(change)}>{(column) => <p>{t().removesColumn({ name: column.name })}</p>}</For>
                        </li>
                      )}
                    </For>
                  </ul>
                }
              >
                {(change) => (
                  <div class="gv-chg">
                    <span class="gv-badge">
                      <Icon name={FIELD_ICONS[change().before.type]} />
                      <WordsText words={describeField(change().before, t())} />
                    </span>
                    <Icon name="arrow-right" />
                    <span class="gv-badge" data-app="">
                      <Icon name={FIELD_ICONS[change().after.type]} />
                      <WordsText words={describeField(change().after, t())} />
                    </span>
                  </div>
                )}
              </Show>
              <Show when={!props.dryRun.backup && props.dryRun.conversions.length === 0}>
                <p class="gv-sc-none">{t().noValuesChange}</p>
              </Show>
              <For each={props.dryRun.conversions}>
                {(run) => (
                  <>
                    <Show when={!typeChange()}>
                      <p class="gv-dry-of">{run.field}</p>
                    </Show>
                    <dl class="gv-dry">
                      <div>
                        <dt>
                          <Icon name="circle-check" />
                          {t().convertible}
                        </dt>
                        <dd>{number(run.convertible)}</dd>
                      </div>
                      <div>
                        <dt>{t().empty}</dt>
                        <dd>{number(run.empty)}</dd>
                      </div>
                      <div data-bad={run.failing > 0 ? "" : undefined}>
                        <dt>
                          <Show when={run.failing > 0}>
                            <Icon name="alert-circle" />
                          </Show>
                          {t().notANumber}
                        </dt>
                        <dd>{number(run.failing)}</dd>
                      </div>
                    </dl>
                    <Show when={run.samples.length > 0}>
                      <table class="gv-samp">
                        <thead>
                          <tr>
                            <th scope="col">{props.table.recordName}</th>
                            <th scope="col">{t().now}</th>
                            <th scope="col">
                              <span class="gv-sr">→</span>
                            </th>
                            <th scope="col">{t().after}</th>
                          </tr>
                        </thead>
                        <tbody>
                          <For each={run.samples}>
                            {(sample) => (
                              <tr data-fails={sample.after === undefined ? "" : undefined}>
                                <td>{sample.title}</td>
                                <td class="gv-mono">{sample.now}</td>
                                <td class="gv-arrow" aria-hidden="true">
                                  →
                                </td>
                                <td>
                                  <Show
                                    when={sample.after}
                                    fallback={
                                      <span class="gv-bad">
                                        {t().notANumber.toLocaleLowerCase(locale())}
                                        <a class="gv-link" href={props.recordHref(sample.id)}>
                                          {t().fix}
                                        </a>
                                      </span>
                                    }
                                  >
                                    {(after) => after()}
                                  </Show>
                                </td>
                              </tr>
                            )}
                          </For>
                        </tbody>
                      </table>
                    </Show>
                  </>
                )}
              </For>
              <Show when={failing()}>
                <div class="gv-opt">
                  <Check
                    label={t().clearFailing}
                    description={t().clearFailingDetail}
                    disabled={props.busy}
                    checked={clearFailing()}
                    onChange={(checked) => setClearFailing(checked)}
                  />
                </div>
              </Show>
              <Show when={props.dryRun.backup}>
                <p class="gv-safe">
                  <Icon name="shield-check" />
                  <span>{t().backup({ base: props.base, version: props.table.schemaVersion + 1 })}</span>
                </p>
              </Show>
            </Match>
          </Switch>
        </div>
      </Canvas>
    </Dialog>
  );
}
