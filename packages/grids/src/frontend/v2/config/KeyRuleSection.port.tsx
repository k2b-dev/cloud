import { Button, Field, Input, Menu, Select, TagsInput } from "@k2b/ui/v2";
import { type Component, createEffect, createMemo, createSignal, For, on, onCleanup, Show } from "solid-js";
import type { TableRules } from "../../../engine/model";
import type { TableConfig, Field as TableField } from "../model";
import { v2Paths } from "../paths";
import {
  dateFields,
  editable,
  endFields,
  type KeyDraft,
  type KeyKind,
  keyDraftOf,
  keyFields,
  keyFieldsReady,
  nameProblem,
  type OverlapRule,
  type RefusalAt,
  type RefusalPlace,
  referenceFields,
  refusalAt,
  type UniqueRule,
  withKeyRule,
} from "./key-rules-model";
import type { RulesDetail, RulesRefusal } from "./rules-api";
import { rulesApi } from "./rules-api";
import type { RulesWords } from "./rules-messages";
import { type Clause, complete, type RuleWords, ruleFields, sentence } from "./rules-model";

/** A uniqueness or overlap rule in the making: its draft and the name of the rule it was opened from. */
export type KeyEditing = { draft: KeyDraft; original?: string };
/** A save of the tab: done, or the base's refusal with what it said. */
export type SaveAnswer = { ok: true } | { ok: false; reason: RulesRefusal; detail?: RulesDetail };

type Props = {
  kind: KeyKind;
  baseId: string;
  config: TableConfig;
  rules: TableRules;
  version: number;
  fields: readonly TableField[];
  words: RuleWords;
  t: RulesWords;
  locale: string;
  /** The open rule of this kind, if any; one rule of any kind is in the making at a time. */
  editing: KeyEditing | undefined;
  setEditing: (next: KeyEditing | undefined) => void;
  /** Saves the rules at the version the tab shows; a refusal comes back for the section to place. */
  save: (next: TableRules) => Promise<SaveAnswer>;
  remove: (kind: KeyKind, name: string, message: string) => void;
  /** A refusal the section cannot place: the tab shows it above its sections. */
  problem: (reason: RulesRefusal | undefined) => void;
  /** The tab's clause row (a field, how it compares, a value). */
  ClauseRow: Component<{ label: string; clause: Clause; onChange: (clause: Clause) => void }>;
  id: string;
};

/**
 * One section of the tab "Regeln" for the rules that compare records with each other (`unique`, `noOverlap`): each
 * rule as its message and its sentence, as a check's row; a rule is added or changed in place, with a dry run against
 * the stored records before it is saved. A refusal of the base stands in words at the part of the rule it is about.
 * The section shows while the table has rules of its kind or one is in the making.
 */
export default function KeyRuleSection(props: Props) {
  const t = () => props.t;
  /** A quiet line under a part of the rule: what to know, or what the base said about it. */
  const Note = (note: { hint?: string; error?: string }) => (
    <p class="gr-note" data-bad={note.error ? "" : undefined} role={note.error ? "alert" : undefined}>
      <Show when={note.error} fallback={note.hint}>
        <i class="ti ti-alert-circle" aria-hidden="true" />
        {note.error}
      </Show>
    </p>
  );
  const number = (value: number) => value.toLocaleString(props.locale);
  const field = (id: string) => props.fields.find((entry) => entry.id === id);
  const label = (id: string) => field(id)?.name ?? id;
  const list = () => (props.kind === "unique" ? (props.rules.unique ?? []) : (props.rules.noOverlap ?? []));
  const names = (ids: readonly string[]) => new Intl.ListFormat(props.locale, { type: "conjunction" }).format(ids.map((id) => label(id)));
  const rowSentence = (rule: UniqueRule | OverlapRule) => {
    const when = rule.when ? sentence(rule.when, props.fields, props.words) : undefined;
    if (props.kind === "unique") return t().uniqueSentence({ fields: names((rule as UniqueRule).fields), ...(when ? { when } : {}) });
    const overlap = rule as OverlapRule;
    return t().overlapSentence({
      reference: label(overlap.reference),
      start: label(overlap.start),
      end: label(overlap.end),
      ...(when ? { when } : {}),
    });
  };

  const open = () => props.editing;
  const draft = () => props.editing?.draft;
  const setDraft = (patch: Partial<KeyDraft>) => {
    const current = props.editing;
    if (current) props.setEditing({ ...current, draft: { ...current.draft, ...patch } as KeyDraft });
  };

  // ── what the base said: at the part of the rule it is about; cleared by the next change of the rule
  const [refusal, setRefusal] = createSignal<RefusalAt>();
  createEffect(on(draft, () => setRefusal(undefined), { defer: true }));
  const refusalWords = (at: RefusalPlace) => {
    const said = refusal();
    if (!said || said.at !== at) return undefined;
    const words = t();
    if (said.key === "notAKeyField") return words.notAKeyField({ field: label(said.field ?? "") });
    if (said.key === "notStored") return words.notStored({ field: label(said.field ?? "") });
    return words[said.key];
  };
  /** Places a refusal of the base at its part of the rule; one it cannot place goes to the tab. */
  const refused = (answer: { reason: RulesRefusal; detail?: RulesDetail }) => {
    const at = answer.detail ? refusalAt(answer.detail.code, answer.detail.message, props.kind) : undefined;
    setRefusal(at);
    props.problem(at ? undefined : answer.reason);
  };

  const nameWords = () => {
    const open = props.editing;
    const problem = open && nameProblem(open.draft.name, props.rules, open.original);
    return problem ? t()[problem] : refusalWords("name");
  };
  const ready = () => {
    const current = draft();
    return (
      current !== undefined &&
      keyFieldsReady(current) &&
      (current.when === undefined || complete(current.when)) &&
      nameProblem(current.name, props.rules, open()?.original) === undefined
    );
  };

  // ── the dry run follows the rule (its message changes no record's answer)
  type Run = { failing: number; ids: number[]; repeats: number };
  const [dryRun, setDryRun] = createSignal<Run | "checking" | undefined>();
  // a memo: the dry run runs again only when the rule it checks changes
  const key = createMemo(() => {
    const current = draft();
    if (!current || !ready()) return undefined;
    // the name and the message change no record's answer
    const { message: _message, name: _name, ...rule } = current;
    return JSON.stringify(rule);
  });
  createEffect(
    on(key, (next) => {
      setDryRun(undefined);
      const current = open();
      if (!next || !current) return;
      setDryRun("checking");
      const abort = new AbortController();
      const timer = setTimeout(() => {
        void rulesApi
          .preview(
            props.baseId,
            props.config.id,
            props.version,
            withKeyRule(props.rules, current.draft, props.fields, current.original),
            abort.signal,
          )
          .then((answer) => {
            if (answer.ok) setDryRun({ failing: answer.failing, ids: answer.ids, repeats: answer.repeats });
            else {
              setDryRun(undefined);
              refused(answer);
            }
          })
          .catch(() => undefined);
      }, 250);
      onCleanup(() => {
        clearTimeout(timer);
        abort.abort();
      });
    }),
  );
  const run = () => (typeof dryRun() === "object" ? (dryRun() as Run) : undefined);
  const breaks = () => {
    const answer = run();
    return answer !== undefined && (answer.failing > 0 || answer.repeats > 0);
  };

  const [saving, setSaving] = createSignal(false);
  const commit = async () => {
    const current = open();
    if (!current || !ready() || !current.draft.message.trim()) return;
    setSaving(true);
    const saved = await props.save(withKeyRule(props.rules, current.draft, props.fields, current.original));
    setSaving(false);
    if (saved.ok) props.setEditing(undefined);
    else refused(saved);
  };

  const startEdit = (rule: UniqueRule | OverlapRule) => {
    const shape = props.kind === "unique" ? keyDraftOf("unique", rule as UniqueRule) : keyDraftOf("noOverlap", rule as OverlapRule);
    if (shape) {
      props.problem(undefined);
      props.setEditing({ draft: shape, original: rule.name });
    }
  };

  // the controls of a part of the rule
  const keyChoices = () => keyFields(props.fields);
  const starts = () => dateFields(props.fields).filter((entry) => endFields(props.fields, entry.id).length > 0);
  const timed = (id: string) => {
    const start = field(id);
    return start?.type === "date" && !!start.time;
  };

  return (
    <Show when={list().length > 0 || open() !== undefined}>
      <section class="gr-sec" aria-labelledby={props.id} data-port="">
        <div class="gr-shead">
          <h2 id={props.id}>
            {props.kind === "unique" ? t().uniques : t().overlaps} <em>{number(list().length)}</em>
          </h2>
          <p class="gr-desc">{props.kind === "unique" ? t().addUniqueHint : t().addOverlapHint}</p>
        </div>
        <div class="gr-body">
          <ul class="gr-list">
            <For each={list()}>
              {(rule) => (
                <Show when={open()?.original !== rule.name}>
                  <li class="gr-rule">
                    <span class="gv-mark gv-m24" aria-hidden="true">
                      <i class={`ti ${props.kind === "unique" ? "ti-key" : "ti-calendar-time"}`} />
                    </span>
                    <div class="gr-main">
                      <b>{rule.message}</b>
                      <span class="gr-meta gr-sentence">{rowSentence(rule)}</span>
                      <Show when={!editable(rule)}>
                        <span class="gr-meta">{t().notHere}</span>
                      </Show>
                    </div>
                    <div class="gr-end">
                      <span class="gr-tiny">{t().allMeet({ count: number(props.config.records), table: props.config.name })}</span>
                      <Menu
                        label={t().ruleActions({ message: rule.message })}
                        items={[
                          ...(editable(rule) ? [{ label: t().edit, icon: "pencil", onClick: () => startEdit(rule) }] : []),
                          { label: t().remove, icon: "trash", onClick: () => props.remove(props.kind, rule.name, rule.message) },
                        ]}
                      />
                    </div>
                  </li>
                </Show>
              )}
            </For>
          </ul>
          <Show when={draft()}>
            {(current) => (
              <div
                class="gr-edit"
                role="group"
                aria-label={
                  open()?.original === undefined ? (props.kind === "unique" ? t().createUnique : t().createOverlap) : t().saveRule
                }
              >
                {/* what the rule holds: the key's fields, or the reference and the period */}
                <Show
                  when={current().kind === "unique" && (current() as Extract<KeyDraft, { kind: "unique" }>)}
                  fallback={
                    <Show when={current().kind === "noOverlap" && (current() as Extract<KeyDraft, { kind: "noOverlap" }>)}>
                      {(period) => (
                        <>
                          <div class="gr-clause">
                            <span class="gr-word">{t().reference}</span>
                            <span class="gr-sel">
                              <Select
                                label={t().reference}
                                options={referenceFields(props.fields).map((entry) => ({ value: entry.id, label: entry.name }))}
                                value={period().reference}
                                onChange={(reference) => setDraft({ reference })}
                              />
                            </span>
                          </div>
                          <div class="gr-clause">
                            <span class="gr-word">{t().start}</span>
                            <span class="gr-sel">
                              <Select
                                label={t().start}
                                options={starts().map((entry) => ({ value: entry.id, label: entry.name }))}
                                value={period().start}
                                onChange={(start) => {
                                  const ends = endFields(props.fields, start);
                                  setDraft({
                                    start,
                                    end: ends.some((entry) => entry.id === period().end) ? period().end : (ends[0]?.id ?? ""),
                                  });
                                }}
                              />
                            </span>
                            <span class="gr-word">{t().end}</span>
                            <span class="gr-sel">
                              <Select
                                label={t().end}
                                options={endFields(props.fields, period().start).map((entry) => ({ value: entry.id, label: entry.name }))}
                                value={period().end}
                                onChange={(end) => setDraft({ end })}
                              />
                            </span>
                          </div>
                          <Note hint={timed(period().start) ? t().overlapTimed : t().overlapDays} error={refusalWords("fields")} />
                        </>
                      )}
                    </Show>
                  }
                >
                  {(key) => (
                    <div class="gr-clause">
                      <span class="gr-word">{t().keyFields}</span>
                      <span class="gr-grow">
                        <Field hint={t().keyFieldsHint} error={refusalWords("fields")}>
                          <TagsInput
                            label={t().keyFields}
                            value={key().fields.map((id) => label(id))}
                            suggestions={keyChoices().map((entry) => entry.name)}
                            placeholder={t().pickField}
                            onChange={(chosen) =>
                              setDraft({
                                fields: chosen.flatMap((name) =>
                                  keyChoices()
                                    .filter((entry) => entry.name === name)
                                    .map((entry) => entry.id),
                                ),
                              })
                            }
                          />
                        </Field>
                      </span>
                    </div>
                  )}
                </Show>
                {/* only the records that match the condition take part, as a check's "Nur wenn …" */}
                <Show
                  when={current().when}
                  fallback={
                    <div class="gr-clause">
                      <Button
                        variant="ghost"
                        flush
                        icon="plus"
                        onClick={() => setDraft({ when: { field: ruleFields(props.fields)[0]?.id ?? "", op: "empty" } })}
                      >
                        {t().onlyWhen}
                      </Button>
                    </div>
                  }
                >
                  {(when) => (
                    <>
                      <div class="gr-when-row">
                        <props.ClauseRow label={t().when} clause={when()} onChange={(clause) => setDraft({ when: clause })} />
                        <Button variant="ghost" icon="x" label={t().dropWhen} onClick={() => setDraft({ when: undefined })} />
                      </div>
                      <Show when={refusalWords("when")}>{(error) => <Note error={error()} />}</Show>
                    </>
                  )}
                </Show>
                <div class="gr-clause">
                  <span class="gr-word">{t().name}</span>
                  <span class="gr-grow">
                    <Field hint={t().nameHint} error={nameWords()}>
                      <Input label={t().name} value={current().name} onInput={(name) => setDraft({ name: name.trim() })} />
                    </Field>
                  </span>
                </div>
                <div class="gr-clause">
                  <span class="gr-word">{t().message}</span>
                  <span class="gr-grow">
                    <Input
                      label={t().message}
                      placeholder={t().messageHint}
                      value={current().message}
                      onInput={(message) => setDraft({ message })}
                    />
                  </span>
                </div>
                <Note hint={t().convertHint} />
                <div class="gr-foot">
                  <span class="gr-run" aria-live="polite">
                    <Show when={run()} fallback={<Show when={dryRun() === "checking"}>{t().checking}</Show>}>
                      {(answer) => (
                        <Show
                          when={breaks()}
                          fallback={
                            <span class="gr-ok">
                              <i class="ti ti-circle-check" aria-hidden="true" />
                              {t().allMeet({ count: number(props.config.records), table: props.config.name })}
                            </span>
                          }
                        >
                          <span class="gr-bad">
                            <i class="ti ti-alert-triangle" aria-hidden="true" />
                            {answer().repeats > 0
                              ? t().keyRepeats({ count: number(answer().repeats), table: props.config.name })
                              : t().someFail({ count: number(answer().failing), table: props.config.name })}{" "}
                            <Show when={answer().repeats === 0 && answer().ids[0]}>
                              {(first) => <a href={v2Paths.record(props.baseId, props.config.id, String(first()))}>{t().show}</a>}
                            </Show>
                          </span>
                        </Show>
                      )}
                    </Show>
                  </span>
                  <span class="gr-sp" />
                  <Button onClick={() => props.setEditing(undefined)}>{t().cancel}</Button>
                  <Button
                    variant="primary"
                    busy={saving()}
                    disabled={!ready() || !current().message.trim() || run() === undefined || breaks()}
                    onClick={() => void commit()}
                  >
                    {open()?.original === undefined ? (props.kind === "unique" ? t().createUnique : t().createOverlap) : t().saveRule}
                  </Button>
                </div>
              </div>
            )}
          </Show>
        </div>
      </section>
    </Show>
  );
}
