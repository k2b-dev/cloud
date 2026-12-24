import { Button, Field, Input, Menu, Select, TagsInput } from "@k2b/ui/v2";
import { type Component, createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show } from "solid-js";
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
  MESSAGE_MAX,
  messageProblem,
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
import type { Counted, RulesWords } from "./rules-messages";
import { type Clause, complete, type RuleWords, ruleFields, sentence, valueProblem } from "./rules-model";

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
  /** A rule of any kind is in the making: no other one opens until it is saved or cancelled. */
  locked: boolean;
  /** Puts the focus back on the head's "Regel", where a new rule was started. */
  focusAdd: () => void;
  /** Saves the rules at the version the tab shows; a refusal comes back for the section to place. */
  save: (next: TableRules) => Promise<SaveAnswer>;
  remove: (kind: KeyKind, name: string, message: string) => void;
  /** A refusal the section cannot place: the tab shows it above its sections. */
  problem: (reason: RulesRefusal | undefined) => void;
  /** The tab's clause row (a field, how it compares, a value), with what the base said about it at its field. */
  ClauseRow: Component<{ label: string; clause: Clause; error?: string; disabled?: boolean; onChange: (clause: Clause) => void }>;
  id: string;
};

/**
 * One section of the tab "Regeln" for the rules that compare records with each other (`unique`, `noOverlap`): each
 * rule as its message and its sentence, as a check's row; a rule is added or changed in place, with a dry run against
 * the stored records before it is saved. A refusal of the base stands in words at the control it is about.
 * The section shows while the table has rules of its kind or one is in the making.
 */
export default function KeyRuleSection(props: Props) {
  const t = () => props.t;
  const number = (value: number) => value.toLocaleString(props.locale);
  const counted = (n: number): Counted => ({ n, count: number(n), record: props.config.recordName, table: props.config.name });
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

  // ── what the base said: at the control it is about. The next change of the rule or its name clears it and asks the
  // base again, also where the change alone would not (a corrected name), so the corrected rule can be saved. A
  // message changes nothing the base refused: typing one keeps the refusal and asks nothing
  const [refusal, setRefusal] = createSignal<RefusalAt>();
  const [attempt, setAttempt] = createSignal(0);
  const asked = createMemo(() => {
    const current = draft();
    if (!current) return undefined;
    const { message: _message, ...rule } = current;
    return JSON.stringify(rule);
  });
  createEffect(
    on(
      asked,
      () => {
        if (refusal() === undefined) return;
        setRefusal(undefined);
        setAttempt((count) => count + 1);
      },
      { defer: true },
    ),
  );
  const refusalWords = (at: RefusalPlace) => {
    const said = refusal();
    if (!said || said.at !== at) return undefined;
    const words = t();
    if (said.key === "notAKeyField") return words.notAKeyField({ field: label(said.field ?? "") });
    if (said.key === "notStored") return words.notStored({ field: label(said.field ?? "") });
    return words[said.key];
  };
  // whether the tab shows a refusal of this section that no control holds: a later answer of the base takes it back
  let reported = false;
  /** Places a refusal of the base at its control; one it cannot place goes to the tab. Answers whether it placed it. */
  const refused = (answer: { reason: RulesRefusal; detail?: RulesDetail }) => {
    const at = answer.detail ? refusalAt(answer.detail.code, answer.detail.message, props.kind) : undefined;
    setRefusal(at);
    props.problem(at ? undefined : answer.reason);
    reported = at === undefined;
    return at !== undefined;
  };

  const nameWords = () => {
    const open = props.editing;
    const problem = open && nameProblem(open.draft.name, props.rules, open.original);
    return problem ? t()[problem] : refusalWords("name");
  };
  const messageWords = () => {
    const current = draft();
    return current && messageProblem(current.message) ? t().messageTooLong({ max: number(MESSAGE_MAX) }) : undefined;
  };
  const ready = () => {
    const current = draft();
    return (
      current !== undefined &&
      keyFieldsReady(current) &&
      (current.when === undefined || (complete(current.when) && valueProblem(current.when, props.fields) === undefined)) &&
      nameProblem(current.name, props.rules, open()?.original) === undefined
    );
  };

  // ── the dry run follows the rule: its name and message change no record's answer. It sends only what the base takes
  // (a message over the limit waits at its field), and a run that did not answer can be asked again
  type Run = { failing: number; ids: number[]; repeats: number };
  const [dryRun, setDryRun] = createSignal<Run | "checking" | "failed" | undefined>();
  // a memo: the dry run runs again only when the rule it checks changes, the message comes within the limit, or the
  // base is to be asked again
  const key = createMemo(() => {
    const current = draft();
    if (!current || !ready() || messageProblem(current.message)) return undefined;
    const { message: _message, name: _name, ...rule } = current;
    return JSON.stringify([rule, attempt()]);
  });
  const askAgain = () => setAttempt((count) => count + 1);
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
            // an answer for a rule that has changed since is not this rule's
            if (abort.signal.aborted) return;
            if (answer.ok) {
              // the base takes the rule as it is now: what it said before is past
              setRefusal(undefined);
              if (reported) props.problem(undefined);
              reported = false;
              setDryRun({ failing: answer.failing, ids: answer.ids, repeats: answer.repeats });
            } else {
              // placed at its control, the next change asks again; anything else can be asked again at once
              setDryRun(refused(answer) ? undefined : "failed");
            }
          })
          .catch(() => {
            if (!abort.signal.aborted) setDryRun("failed");
          });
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

  /** Closes the editor; the focus goes back to where the rule was opened: its row's actions, or the head's "Regel". */
  const close = (row?: string) => {
    props.setEditing(undefined);
    if (row === undefined) return props.focusAdd();
    document.getElementById(`${props.id}-${row}`)?.querySelector<HTMLElement>("button")?.focus();
  };
  const [saving, setSaving] = createSignal(false);
  const commit = async () => {
    const current = open();
    if (!current || !ready() || !current.draft.message.trim() || messageProblem(current.draft.message)) return;
    setSaving(true);
    const saved = await props.save(withKeyRule(props.rules, current.draft, props.fields, current.original));
    setSaving(false);
    // the answer closes only the editor it came from: while it saves, its controls hold still and nothing else opens
    if (props.editing !== current) return;
    if (saved.ok) return close(current.original === undefined ? undefined : current.draft.name);
    // the dry run before is past: the save stays closed until the base is asked again, which starts at once where the
    // refusal stands at its control, and on "Erneut prüfen" otherwise
    if (refused(saved)) {
      setDryRun(undefined);
      askAgain();
    } else setDryRun("failed");
  };

  const startEdit = (rule: UniqueRule | OverlapRule) => {
    const shape = props.kind === "unique" ? keyDraftOf("unique", rule as UniqueRule) : keyDraftOf("noOverlap", rule as OverlapRule);
    if (shape && !props.locked) {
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
                  <li class="gr-rule" id={`${props.id}-${rule.name}`}>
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
                      <span class="gr-tiny">{t().allMeet(counted(props.config.records))}</span>
                      <Menu
                        label={t().ruleActions({ message: rule.message })}
                        items={[
                          // one rule is in the making at a time: another one opens once it is saved or cancelled
                          ...(editable(rule)
                            ? [{ label: t().edit, icon: "pencil", disabled: props.locked, onClick: () => startEdit(rule) }]
                            : []),
                          {
                            label: t().remove,
                            icon: "trash",
                            danger: true,
                            onClick: () => props.remove(props.kind, rule.name, rule.message),
                          },
                        ]}
                      />
                    </div>
                  </li>
                </Show>
              )}
            </For>
          </ul>
          <Show when={draft()}>
            {(current) => {
              let editor: HTMLDivElement | undefined;
              // the editor takes the focus on its first control, as a person goes on where it opened
              onMount(() => editor?.querySelector<HTMLElement>("input, button:not([disabled])")?.focus());
              return (
                <div
                  ref={editor}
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
                              <span class="gr-grow">
                                <Field error={refusalWords("reference")}>
                                  <Select
                                    disabled={saving()}
                                    label={t().reference}
                                    options={referenceFields(props.fields).map((entry) => ({ value: entry.id, label: entry.name }))}
                                    value={period().reference}
                                    onChange={(reference) => setDraft({ reference })}
                                  />
                                </Field>
                              </span>
                            </div>
                            <div class="gr-clause">
                              <span class="gr-word">{t().start}</span>
                              <span class="gr-grow">
                                <Field error={refusalWords("fields")}>
                                  <Select
                                    disabled={saving()}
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
                                </Field>
                              </span>
                            </div>
                            <div class="gr-clause">
                              <span class="gr-word">{t().end}</span>
                              <span class="gr-grow">
                                <Field hint={timed(period().start) ? t().overlapTimed : t().overlapDays}>
                                  <Select
                                    disabled={saving()}
                                    label={t().end}
                                    options={endFields(props.fields, period().start).map((entry) => ({
                                      value: entry.id,
                                      label: entry.name,
                                    }))}
                                    value={period().end}
                                    onChange={(end) => setDraft({ end })}
                                  />
                                </Field>
                              </span>
                            </div>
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
                              disabled={saving()}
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
                  {/* a field of the rule, its condition's included, is converted only once the rule is gone */}
                  <p class="gr-note">{t().convertHint}</p>
                  {/* only the records that match the condition take part, as a check's "Nur wenn …" */}
                  <Show
                    when={current().when}
                    fallback={
                      <div class="gr-clause">
                        <Button
                          disabled={saving()}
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
                      <div class="gr-when-row">
                        <props.ClauseRow
                          disabled={saving()}
                          label={t().when}
                          clause={when()}
                          error={refusalWords("when")}
                          onChange={(clause) => setDraft({ when: clause })}
                        />
                        <Button
                          variant="ghost"
                          icon="x"
                          disabled={saving()}
                          label={t().dropWhen}
                          onClick={() => setDraft({ when: undefined })}
                        />
                      </div>
                    )}
                  </Show>
                  <div class="gr-clause">
                    <span class="gr-word">{t().name}</span>
                    <span class="gr-grow">
                      <Field hint={t().nameHint} error={nameWords()}>
                        <Input
                          disabled={saving()}
                          label={t().name}
                          value={current().name}
                          onInput={(name) => setDraft({ name: name.trim() })}
                        />
                      </Field>
                    </span>
                  </div>
                  <div class="gr-clause">
                    <span class="gr-word">{t().message}</span>
                    <span class="gr-grow">
                      <Field error={messageWords()}>
                        <Input
                          disabled={saving()}
                          label={t().message}
                          placeholder={t().messageHint}
                          value={current().message}
                          onInput={(message) => setDraft({ message })}
                        />
                      </Field>
                    </span>
                  </div>
                  <div class="gr-foot">
                    <span class="gr-run" aria-live="polite">
                      <Show
                        when={run()}
                        fallback={
                          <Show when={dryRun() === "failed"} fallback={<Show when={dryRun() === "checking"}>{t().checking}</Show>}>
                            <span class="gr-bad">
                              <i class="ti ti-alert-triangle" aria-hidden="true" />
                              {t().checkFailed}{" "}
                              <Button variant="ghost" flush disabled={saving()} onClick={askAgain}>
                                {t().checkAgain}
                              </Button>
                            </span>
                          </Show>
                        }
                      >
                        {(answer) => (
                          <Show
                            when={breaks()}
                            fallback={
                              <span class="gr-ok">
                                <i class="ti ti-circle-check" aria-hidden="true" />
                                {t().allMeet(counted(props.config.records))}
                              </span>
                            }
                          >
                            <span class="gr-bad">
                              <i class="ti ti-alert-triangle" aria-hidden="true" />
                              {answer().repeats > 0 ? t().keyRepeats(counted(answer().repeats)) : t().someFail(counted(answer().failing))}{" "}
                              <Show when={answer().repeats === 0 && answer().ids[0]}>
                                {(first) => <a href={v2Paths.record(props.baseId, props.config.id, String(first()))}>{t().show}</a>}
                              </Show>
                            </span>
                          </Show>
                        )}
                      </Show>
                    </span>
                    <span class="gr-sp" />
                    {/* while it saves, the editor stays: its answer closes it */}
                    <Button disabled={saving()} onClick={() => close(open()?.original)}>
                      {t().cancel}
                    </Button>
                    <Button
                      variant="primary"
                      busy={saving()}
                      disabled={!ready() || !current().message.trim() || messageWords() !== undefined || run() === undefined || breaks()}
                      onClick={() => void commit()}
                    >
                      {open()?.original === undefined ? (props.kind === "unique" ? t().createUnique : t().createOverlap) : t().saveRule}
                    </Button>
                  </div>
                </div>
              );
            }}
          </Show>
        </div>
      </section>
    </Show>
  );
}
