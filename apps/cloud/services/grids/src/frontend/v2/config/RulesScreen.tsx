import { protectUnsavedInput, refreshCurrentPath } from "@k2b/ssr/nav";
import {
  Button,
  Canvas,
  Check,
  createDraft,
  Dialog,
  Empty,
  Field as FieldOf,
  Input,
  Menu,
  Pane,
  Select,
  UnsavedBar,
  useLocale,
} from "@k2b/ui/v2";
import { createEffect, createMemo, createSignal, For, on, onCleanup, Show } from "solid-js";
import type { TableRules } from "../../../engine/model";
import type { TableRetention } from "../../../v2/retention-contracts";
import GridsV2Frame from "../_frame/GridsV2Frame";
import type { BaseLink } from "../bases/api";
import { v2Messages } from "../messages";
import type { Base, Field, TableConfig } from "../model";
import { v2Paths } from "../paths";
import ConfigHead from "./ConfigHead";
import KeyRuleSection, { type KeyEditing, type SaveAnswer } from "./KeyRuleSection.port";
import {
  canOverlap,
  type KeyKind,
  MESSAGE_MAX,
  messageProblem,
  newKeyDraft,
  RULES_PER_KIND,
  ruleNames,
  withoutKeyRule,
} from "./key-rules-model";
import RetentionSection from "./RetentionSection.port";
import { rulesApi } from "./rules-api";
import { type Counted, rulesMessages } from "./rules-messages";
import {
  type Clause,
  type ClauseOp,
  complete,
  draftOf,
  freeRuleName,
  numberField,
  opsOf,
  type RuleDraft,
  type RuleWords,
  ruleCondition,
  ruleFields,
  sentence,
  VALUE_TEXT_MAX,
  valueProblem,
} from "./rules-model";
import SetRow from "./SetRow";
import { configOnPhone } from "./wide-note";

export type RulesScreenProps = {
  base: Base;
  /** The bases the person may open, for the switcher (`GridsV2Frame`). */
  bases: readonly BaseLink[];
  config: TableConfig;
  rules: TableRules;
  /** The number the next finalised record takes; null where the table does not finalise or the viewer may not write. */
  nextNumber: string | null;
  retention: TableRetention | null;
  editable: boolean;
  liveCursor?: string;
};

/** What the finalising part of the tab holds until it is saved. */
type FinaliseValues = { finalise: TableRules["finalise"] | null; reversal: TableRules["reversal"] | null };

/** The kind of value a field holds, so a rule compares a field only with a field of the same kind. */
const kindOf = (field: Field | undefined) =>
  field === undefined ? "" : numberField(field) ? "number" : field.type === "date" ? "date" : "text";

/**
 * The tab "Regeln" of a table's configuration, ported from cloud-dev/grids-v2-neu v20 (part 4 C): the table's checks,
 * each as its message, its sentence and that every stored record meets it; a check is added or changed in place ("Wenn
 * A, dann B" or one clause, and its message), with a dry run against the stored records before it is saved. Below,
 * finalising: whether records are finalised, the running number they take, the fields they need, and what a reversal
 * turns. Every save is a new schema version, at the version the tab shows; changing rules needs Manage.
 */
export default function RulesScreen(props: RulesScreenProps) {
  const locale = useLocale();
  const t = () => rulesMessages.resolve([locale()]).t;
  const tv = () => v2Messages.resolve([locale()]).t;
  const [version, setVersion] = createSignal(props.config.schemaVersion);
  const [rules, setRules] = createSignal<TableRules>(props.rules);
  const [problem, setProblem] = createSignal<string>();
  const fields = () => props.config.fields;
  const field = (name: string) => fields().find((entry) => entry.id === name);
  const number = (value: number) => value.toLocaleString(locale());
  const counted = (n: number): Counted => ({ n, count: number(n), record: props.config.recordName, table: props.config.name });
  const words = (): RuleWords => ({
    empty: t().empty,
    filled: t().filled,
    is: t().is,
    isNot: t().isNot,
    and: t().and,
    or: t().or,
    not: t().not,
    draft: t().draft,
    when: t().when,
    then: t().then,
    locale: locale(),
  });
  const checks = () => rules().checks ?? [];

  /**
   * Saves the rules at the version the tab shows; the tab then shows what the base stored. A refusal comes back with
   * what the base said, for a rule's editor to place at its part. `at`: the version `next` was built from; a change
   * saved meanwhile makes the base refuse it (no rule comes back).
   */
  const store = async (next: TableRules, at = version()): Promise<SaveAnswer> => {
    const saved = await rulesApi.save(props.base.id, props.config.id, at, next);
    if (!saved.ok) return saved;
    setProblem(undefined);
    setVersion(saved.version);
    setRules(saved.rules);
    return { ok: true };
  };
  const save = async (next: TableRules, at = version()) => {
    const saved = await store(next, at);
    if (!saved.ok) setProblem(t()[saved.reason]);
    return saved.ok;
  };

  // ── a check in the making: added or changed in place, with a dry run against the stored records
  const [editing, setEditing] = createSignal<{ name: string; draft: RuleDraft; isNew: boolean }>();
  const [dryRun, setDryRun] = createSignal<{ failing: number; ids: number[] } | "checking" | "failed" | undefined>();
  const [saving, setSaving] = createSignal(false);
  // a dry run that did not answer is asked again on "Erneut prüfen"
  const [attempt, setAttempt] = createSignal(0);
  // whether the tab shows a refusal of the dry run: its next answer takes it back
  let reported = false;
  const withRule = (open: { name: string; draft: RuleDraft }): TableRules => {
    const rule = { name: open.name, when: ruleCondition(open.draft, fields()), message: open.draft.message.trim() };
    const known = checks().some((check) => check.name === open.name);
    return { ...rules(), checks: known ? checks().map((check) => (check.name === open.name ? rule : check)) : [...checks(), rule] };
  };
  const ready = () => {
    const open = editing();
    return (
      open !== undefined &&
      complete(open.draft.then) &&
      valueProblem(open.draft.then, fields()) === undefined &&
      (open.draft.when === undefined || (complete(open.draft.when) && valueProblem(open.draft.when, fields()) === undefined))
    );
  };
  // the dry run follows the clauses (a message changes no record's answer); it sends only what the base takes, so a
  // message over the limit waits at its field and the run starts once it is within
  const clauses = createMemo(() => {
    const open = editing();
    return open && ready() && !messageProblem(open.draft.message)
      ? JSON.stringify([open.draft.when, open.draft.then, attempt()])
      : undefined;
  });
  createEffect(
    on(clauses, (key) => {
      setDryRun(undefined);
      const open = editing();
      if (!key || !open) return;
      setDryRun("checking");
      const abort = new AbortController();
      const timer = setTimeout(() => {
        void rulesApi
          .preview(props.base.id, props.config.id, version(), withRule(open), abort.signal)
          .then((answer) => {
            if (abort.signal.aborted) return;
            if (answer.ok) {
              setDryRun({ failing: answer.failing, ids: answer.ids });
              if (reported) setProblem(undefined);
              reported = false;
            } else {
              setDryRun("failed");
              setProblem(t()[answer.reason]);
              reported = true;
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
  const startNew = () => {
    setProblem(undefined);
    setKeyEditing(undefined);
    setEditing({
      // checks, uniqueness and overlap rules share one set of names
      name: freeRuleName(ruleNames(rules())),
      draft: { then: { field: ruleFields(fields())[0]?.id ?? "", op: "filled" }, message: "" },
      isNew: true,
    });
  };
  const startEdit = (name: string) => {
    const check = checks().find((entry) => entry.name === name);
    const shape = check && draftOf(check.when);
    if (!check || !shape || locked()) return;
    setKeyEditing(undefined);
    setEditing({ name, draft: { ...shape, message: check.message }, isNew: false });
  };
  // ── a uniqueness or overlap rule in the making (KeyRuleSection); one rule of any kind is open at a time
  const [keyEditing, setKeyEditing] = createSignal<KeyEditing>();
  /** The rule in the making of one kind; a plain call, so an event reading the prop makes no memo. */
  const keyEditingOf = (kind: KeyKind) => {
    const open = keyEditing();
    return open?.draft.kind === kind ? open : undefined;
  };
  const keyCount = (kind: KeyKind) => (kind === "unique" ? (rules().unique ?? []) : (rules().noOverlap ?? [])).length;
  const startKey = (kind: KeyKind) => {
    setProblem(undefined);
    setEditing(undefined);
    setKeyEditing({ draft: newKeyDraft(kind, freeRuleName(ruleNames(rules())), fields()) });
  };
  const removeKey = async (kind: KeyKind, name: string, message: string) => {
    if (
      !(await Dialog.confirm({ title: t().removeQuestion({ message }), description: t().removeDetail, confirm: t().remove, danger: true }))
    )
      return;
    await save(withoutKeyRule(rules(), kind, name));
  };
  /** A kind the head offers: dimmed with the reason where the table cannot take one more. */
  const kindEntry = (kind: KeyKind, label: string, hint: string, icon: string) => {
    const full = keyCount(kind) >= RULES_PER_KIND;
    const missing = kind === "noOverlap" && !canOverlap(fields());
    return {
      label,
      icon,
      description: full ? t().capReached({ count: number(RULES_PER_KIND) }) : missing ? t().overlapNeeds : hint,
      disabled: full || missing,
      onClick: () => startKey(kind),
    };
  };

  // a rule in the making is unsaved like the settings below: leaving the page or reloading it asks first
  protectUnsavedInput({
    dirty: () => editing() !== undefined || keyEditing() !== undefined,
    confirm: () => Dialog.confirm({ title: t().leaveRule, description: t().leaveRuleDetail, confirm: t().leave, danger: true }),
  });
  const setDraft = (patch: Partial<RuleDraft>) => setEditing((open) => open && { ...open, draft: { ...open.draft, ...patch } });
  const checkMessageWords = () => {
    const open = editing();
    return open && messageProblem(open.draft.message) ? t().messageTooLong({ max: number(MESSAGE_MAX) }) : undefined;
  };
  const commit = async () => {
    const open = editing();
    if (!open || !ready() || !open.draft.message.trim() || messageProblem(open.draft.message)) return;
    setSaving(true);
    const saved = await save(withRule(open));
    setSaving(false);
    // the answer closes only the editor it came from: while it saves, its controls hold still and nothing else opens
    if (saved && editing() === open) setEditing(undefined);
  };
  const remove = async (name: string, message: string) => {
    if (
      !(await Dialog.confirm({ title: t().removeQuestion({ message }), description: t().removeDetail, confirm: t().remove, danger: true }))
    )
      return;
    await save({ ...rules(), checks: checks().filter((check) => check.name !== name) });
  };

  // ── finalising: one draft until "Speichern"
  const draft = createDraft<FinaliseValues>({ finalise: props.rules.finalise ?? null, reversal: props.rules.reversal ?? null });
  const finalise = () => draft.value().finalise;
  const reversal = () => draft.value().reversal;
  const sequences = () => fields().filter((entry) => entry.type === "sequence");
  const requirable = () => fields().filter((entry) => !["sequence", "formula", "sum", "list"].includes(entry.type));
  const negatable = () => fields().filter((entry) => entry.type === "integer" || entry.type === "decimal" || entry.type === "money");
  const rowColumns = () =>
    fields().flatMap((entry) =>
      entry.type === "list"
        ? entry.columns
            .filter((column) => column.type === "integer" || column.type === "decimal" || column.type === "money")
            .map((column) => ({ value: `${entry.id}:${column.id}`, label: `${entry.name} › ${column.name}` }))
        : [],
    );
  const canReverse = () => field("reverses_id")?.type === "reference" && rowColumns().length > 0;
  const choices = (from: readonly Field[]) => from.map((entry) => ({ value: entry.id, label: entry.name }));
  const setReversal = (negate: string[], invert?: string) => {
    const [list = "", column = ""] = (
      invert ?? (reversal() ? `${reversal()!.invert.list}:${reversal()!.invert.column}` : (rowColumns()[0]?.value ?? ""))
    ).split(":");
    draft.set("reversal", negate.length ? { negate, invert: { list, column } } : null);
  };
  /** Records the finalising settings would refuse: they are named before the save, with the way to the first. */
  const [blocking, setBlocking] = createSignal<{ failing: number; first?: number }>();
  const saveFinalise = async (): Promise<false> => {
    const sent = draft.value();
    // the rules and their version, taken together: a check deleted while the dry run runs is no part of this save
    const at = version();
    const next: TableRules = { ...rules() };
    if (sent.finalise) next.finalise = sent.finalise;
    else delete next.finalise;
    if (sent.reversal && sent.finalise) next.reversal = sent.reversal;
    else delete next.reversal;
    setBlocking(undefined);
    const run = await rulesApi.preview(props.base.id, props.config.id, at, next);
    if (!run.ok) {
      setProblem(t()[run.reason]);
      return false;
    }
    if (run.failing > 0) {
      setBlocking({ failing: run.failing, ...(run.ids[0] !== undefined ? { first: run.ids[0] } : {}) });
      return false;
    }
    if (await save(next, at)) draft.saved({ finalise: rules().finalise ?? null, reversal: rules().reversal ?? null }, sent);
    return false;
  };
  // a changed setting asks the base again at the next save
  createEffect(
    on(
      () => draft.value(),
      () => setBlocking(undefined),
      { defer: true },
    ),
  );
  /** Once records are finalised by a number field, the engine keeps both: no way back, no other number field. */
  const finaliseFixed = () => rules().finalise !== undefined;

  const title = () => tv().configTitle({ table: props.config.name });
  const id = (part: string) => `gr-${props.config.id}-${part}`;
  const [retentionBusy, setRetentionBusy] = createSignal(false);
  /** A rule of any kind is in the making: no other one opens until it is saved or cancelled. */
  const locked = () => editing() !== undefined || keyEditing() !== undefined || saving();
  const busy = () => locked() || draft.dirty() || retentionBusy();
  /** The head's "Regel", where a new rule was started: the focus goes back there once the rule is saved or cancelled. */
  const focusAdd = () => document.getElementById(id("add"))?.querySelector<HTMLElement>("button")?.focus();
  const ruleCount = () => checks().length + keyCount("unique") + keyCount("noOverlap");

  /**
   * One clause: a field, how it compares, and a typed value or another field of the same kind. What the base said
   * about the clause (`error`) stands at its field; a typed value the engine would not take, at the value.
   */
  const ClauseRow = (row: { label: string; clause: Clause; error?: string; disabled?: boolean; onChange: (clause: Clause) => void }) => {
    const chosen = () => field(row.clause.field);
    const comparing = () => !["empty", "filled"].includes(row.clause.op);
    const others = () => ruleFields(fields()).filter((entry) => entry.id !== row.clause.field && kindOf(entry) === kindOf(chosen()));
    // the engine's limits of a typed value, said at the value before the base is asked
    const valueWords = () => {
      const problem = valueProblem(row.clause, fields());
      return problem === "valueTooLong" ? t().valueTooLong({ max: number(VALUE_TEXT_MAX) }) : problem ? t().valueNumber : undefined;
    };
    const opLabel = (op: ClauseOp) =>
      ({ empty: t().empty, filled: t().filled, eq: t().is, ne: t().isNot, lt: t().lt, lte: t().lte, gt: t().gt, gte: t().gte })[op];
    return (
      <div class="gr-clause">
        <span class="gr-word">{row.label}</span>
        <span class="gr-sel">
          <FieldOf error={row.error}>
            <Select
              disabled={row.disabled}
              label={`${row.label}: ${t().field}`}
              options={ruleFields(fields()).map((entry) => ({ value: entry.id, label: entry.name }))}
              value={row.clause.field}
              onChange={(name) => {
                const ops = opsOf(field(name));
                row.onChange({ field: name, op: ops.includes(row.clause.op) ? row.clause.op : "filled" });
              }}
            />
          </FieldOf>
        </span>
        <span class="gr-sel gr-op">
          <Select
            disabled={row.disabled}
            label={`${row.label}: ${t().compare}`}
            options={opsOf(chosen()).map((op) => ({ value: op, label: opLabel(op) }))}
            value={row.clause.op}
            onChange={(op) => row.onChange({ ...row.clause, op: op as ClauseOp })}
          />
        </span>
        <Show when={comparing()}>
          <span class="gr-sel">
            <Select
              disabled={row.disabled}
              label={`${row.label}: ${t().value}`}
              options={[{ value: "", label: t().typedValue }, ...others().map((entry) => ({ value: entry.id, label: entry.name }))]}
              value={row.clause.other ?? ""}
              onChange={(other) => row.onChange({ field: row.clause.field, op: row.clause.op, ...(other ? { other } : { value: "" }) })}
            />
          </span>
          <Show when={row.clause.other === undefined}>
            <Show
              when={chosen()?.type === "select" && chosen()}
              fallback={
                <span class="gr-sel gr-val">
                  <FieldOf error={valueWords()}>
                    <Input
                      disabled={row.disabled}
                      label={`${row.label}: ${t().typedValue}`}
                      value={
                        numberField(chosen())
                          ? (row.clause.value ?? "").replace(".", (1.5).toLocaleString(locale()).charAt(1))
                          : (row.clause.value ?? "")
                      }
                      inputMode={numberField(chosen()) ? "decimal" : undefined}
                      onInput={(text) => {
                        // a number is kept with a point, as the engine reads its constants
                        const value = numberField(chosen()) ? text.trim().replace(/\s/g, "").replace(",", ".") : text;
                        row.onChange({ ...row.clause, value: numberField(chosen()) && !/^-?\d*(\.\d*)?$/.test(value) ? "" : value });
                      }}
                    />
                  </FieldOf>
                </span>
              }
            >
              {(choice) => (
                <span class="gr-sel gr-val">
                  <Select
                    disabled={row.disabled}
                    label={`${row.label}: ${t().value}`}
                    options={(choice() as Extract<Field, { type: "select" }>).options}
                    value={row.clause.value ?? ""}
                    onChange={(value) => row.onChange({ ...row.clause, value })}
                  />
                </span>
              )}
            </Show>
          </Show>
        </Show>
      </div>
    );
  };

  return (
    <GridsV2Frame
      base={props.base}
      bases={props.bases}
      current={props.config.id}
      live={
        props.liveCursor === undefined
          ? undefined
          : {
              cursor: props.liveCursor,
              schemaChanges: true,
              // the tab shows the base's rules again; a check in the making or unsaved settings keep it waiting
              refresh: async () => {
                if (!busy()) await refreshCurrentPath();
              },
            }
      }
    >
      {/* a table is set up on a computer: on the phone one sentence stands in place of the editor */}
      <Pane label={title()} scrollKey="grids-config-regeln" wideOnly={configOnPhone(locale(), props.base.id, props.config.id)}>
        <Canvas label={title()}>
          <div class="gv-cfg">
            <ConfigHead
              locale={locale()}
              base={props.base}
              table={{ ...props.config, schemaVersion: version(), rules: ruleCount(), fields: props.config.fields.length }}
              tab="regeln"
              // the button keeps its place while a rule is in the making (no layout shift), only pressable then; it
              // offers the kinds of rule, each with what it does
              actions={
                <span class="gr-add" id={id("add")}>
                  <Menu
                    label={t().addRule}
                    variant="primary"
                    icon="plus"
                    disabled={locked()}
                    items={[
                      {
                        label: t().addCheck,
                        icon: "checkbox",
                        description:
                          checks().length >= RULES_PER_KIND ? t().capReached({ count: number(RULES_PER_KIND) }) : t().addCheckHint,
                        disabled: checks().length >= RULES_PER_KIND,
                        onClick: startNew,
                      },
                      kindEntry("unique", t().addUnique, t().addUniqueHint, "key"),
                      kindEntry("noOverlap", t().addOverlap, t().addOverlapHint, "calendar-time"),
                    ]}
                  >
                    {t().addRule}
                  </Menu>
                </span>
              }
            />
            <div class="gs-tset gr-tset">
              <div class="gs-content">
                <Show when={problem()}>
                  <p class="gr-problem" role="alert">
                    <i class="ti ti-alert-circle" aria-hidden="true" />
                    {problem()}
                  </p>
                </Show>
                <section class="gr-sec" aria-labelledby={id("checks")}>
                  <div class="gr-shead">
                    <h2 id={id("checks")}>
                      {t().checks} <em>{number(checks().length)}</em>
                    </h2>
                  </div>
                  <div class="gr-body">
                    <Show when={checks().length === 0 && editing() === undefined}>
                      <Empty quiet text={t().noRules} />
                    </Show>
                    <ul class="gr-list">
                      <For each={checks()}>
                        {(check) => (
                          <Show when={editing()?.name !== check.name}>
                            <li class="gr-rule">
                              <span class="gv-mark gv-m24" aria-hidden="true">
                                <i class="ti ti-checkbox" />
                              </span>
                              <div class="gr-main">
                                <b>{check.message}</b>
                                <span class="gr-meta gr-sentence">{sentence(check.when, fields(), words())}</span>
                                <Show when={!draftOf(check.when)}>
                                  <span class="gr-meta">{t().notHere}</span>
                                </Show>
                              </div>
                              <div class="gr-end">
                                {/* the base refuses a record that breaks a check: every stored record meets each of them */}
                                <span class="gr-tiny">{t().allMeet(counted(props.config.records))}</span>
                                <Menu
                                  label={t().ruleActions({ message: check.message })}
                                  items={[
                                    ...(draftOf(check.when)
                                      ? [{ label: t().edit, icon: "pencil", disabled: locked(), onClick: () => startEdit(check.name) }]
                                      : []),
                                    {
                                      label: t().remove,
                                      icon: "trash",
                                      danger: true,
                                      onClick: () => void remove(check.name, check.message),
                                    },
                                  ]}
                                />
                              </div>
                            </li>
                          </Show>
                        )}
                      </For>
                    </ul>
                    <Show when={editing()}>
                      {(open) => (
                        <div class="gr-edit" role="group" aria-label={open().isNew ? t().createRule : t().saveRule}>
                          <Show
                            when={open().draft.when}
                            fallback={
                              <div class="gr-clause">
                                <Button
                                  disabled={saving()}
                                  variant="ghost"
                                  flush
                                  icon="plus"
                                  onClick={() => setDraft({ when: { field: ruleFields(fields())[0]?.id ?? "", op: "empty" } })}
                                >
                                  {t().onlyWhen}
                                </Button>
                              </div>
                            }
                          >
                            {(when) => (
                              <div class="gr-when-row">
                                <ClauseRow
                                  label={t().when}
                                  clause={when()}
                                  disabled={saving()}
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
                          <ClauseRow
                            label={open().draft.when ? t().then : t().rule}
                            clause={open().draft.then}
                            disabled={saving()}
                            onChange={(clause) => setDraft({ then: clause })}
                          />
                          <div class="gr-clause">
                            <span class="gr-word">{t().message}</span>
                            <span class="gr-grow">
                              <FieldOf error={checkMessageWords()}>
                                <Input
                                  disabled={saving()}
                                  label={t().message}
                                  placeholder={t().messageHint}
                                  value={open().draft.message}
                                  onInput={(message) => setDraft({ message })}
                                />
                              </FieldOf>
                            </span>
                          </div>
                          {/* the dry run's answer, then the deeds (mockup: "2 Rechnungen erfüllen … Zeigen · Abbrechen · Regel anlegen") */}
                          <div class="gr-foot">
                            <span class="gr-run" aria-live="polite">
                              <Show
                                when={typeof dryRun() === "object" ? (dryRun() as { failing: number; ids: number[] }) : undefined}
                                fallback={
                                  <Show when={dryRun() === "failed"} fallback={<Show when={dryRun() === "checking"}>{t().checking}</Show>}>
                                    <span class="gr-bad">
                                      <i class="ti ti-alert-triangle" aria-hidden="true" />
                                      {t().checkFailed}{" "}
                                      <Button variant="ghost" flush disabled={saving()} onClick={() => setAttempt((count) => count + 1)}>
                                        {t().checkAgain}
                                      </Button>
                                    </span>
                                  </Show>
                                }
                              >
                                {(run) => (
                                  <Show
                                    when={run().failing > 0}
                                    fallback={
                                      <span class="gr-ok">
                                        <i class="ti ti-circle-check" aria-hidden="true" />
                                        {t().allMeet(counted(props.config.records))}
                                      </span>
                                    }
                                  >
                                    <span class="gr-bad">
                                      <i class="ti ti-alert-triangle" aria-hidden="true" />
                                      {t().someFail(counted(run().failing))}{" "}
                                      <Show when={run().ids[0]}>
                                        {(first) => (
                                          <a href={v2Paths.record(props.base.id, props.config.id, String(first()))}>{t().show}</a>
                                        )}
                                      </Show>
                                    </span>
                                  </Show>
                                )}
                              </Show>
                            </span>
                            <span class="gr-sp" />
                            {/* while it saves, the editor stays: its answer closes it */}
                            <Button disabled={saving()} onClick={() => setEditing(undefined)}>
                              {t().cancel}
                            </Button>
                            <Button
                              variant="primary"
                              busy={saving()}
                              disabled={
                                !ready() ||
                                !open().draft.message.trim() ||
                                checkMessageWords() !== undefined ||
                                typeof dryRun() !== "object" ||
                                (dryRun() as { failing: number }).failing > 0
                              }
                              onClick={() => void commit()}
                            >
                              {open().isNew ? t().createRule : t().saveRule}
                            </Button>
                          </div>
                        </div>
                      )}
                    </Show>
                  </div>
                </section>
                {/* the rules that compare records with each other: a combination once, and periods that do not overlap */}
                <For each={["unique", "noOverlap"] as const}>
                  {(kind) => (
                    <KeyRuleSection
                      kind={kind}
                      baseId={props.base.id}
                      config={props.config}
                      rules={rules()}
                      version={version()}
                      fields={fields()}
                      words={words()}
                      t={t()}
                      locale={locale()}
                      editing={keyEditingOf(kind)}
                      setEditing={(next) => {
                        // one rule of any kind is in the making at a time
                        if (next) setEditing(undefined);
                        setKeyEditing(next);
                      }}
                      locked={locked()}
                      focusAdd={focusAdd}
                      save={(next) => store(next)}
                      remove={(of, name, message) => void removeKey(of, name, message)}
                      problem={(reason) => setProblem(reason ? t()[reason] : undefined)}
                      ClauseRow={ClauseRow}
                      id={id(kind)}
                    />
                  )}
                </For>
                <section class="gr-sec" aria-labelledby={id("finalise")}>
                  <div class="gr-shead">
                    <h2 id={id("finalise")}>{t().finalise}</h2>
                    <p class="gr-desc">{t().finaliseIntro}</p>
                  </div>
                  <div class="gr-body">
                    <SetRow
                      label={t().allowFinalise}
                      hint={finaliseFixed() ? t().finaliseStays : sequences().length ? undefined : t().noSequence}
                    >
                      <Check
                        label={t().allowFinalise}
                        labelHidden
                        checked={finalise() !== null}
                        disabled={finaliseFixed() || !sequences().length}
                        onChange={(on) => draft.set("finalise", on ? { sequenceField: sequences()[0]!.id, requires: [] } : null)}
                      />
                    </SetRow>
                    <Show when={finalise()}>
                      {(on) => (
                        <>
                          <SetRow label={t().number} hint={finaliseFixed() ? t().numberStays : t().numberHint}>
                            <Select
                              label={t().number}
                              options={sequences().map((entry) => ({
                                value: entry.id,
                                label:
                                  entry.type === "sequence" ? t().numberFormat({ name: entry.name, format: entry.format }) : entry.name,
                              }))}
                              disabled={finaliseFixed()}
                              value={on().sequenceField}
                              onChange={(sequenceField) => draft.set("finalise", { ...on(), sequenceField })}
                            />
                            <Show when={props.nextNumber && on().sequenceField === props.rules.finalise?.sequenceField}>
                              <span class="gr-next">{t().nextNumber({ number: props.nextNumber ?? "" })}</span>
                            </Show>
                          </SetRow>
                          <SetRow label={t().requires}>
                            <Select
                              multiple
                              label={t().requires}
                              options={choices(requirable())}
                              value={on().requires ?? []}
                              placeholder={t().pickField}
                              onChange={(requires) => draft.set("finalise", { ...on(), requires })}
                            />
                          </SetRow>
                          <SetRow label={t().reversal} hint={canReverse() ? t().reversalHint : t().noReversalField}>
                            <Select
                              multiple
                              label={t().reversal}
                              options={choices(negatable())}
                              value={reversal()?.negate ?? []}
                              placeholder={t().pickField}
                              disabled={!canReverse()}
                              onChange={(negate) => setReversal(negate)}
                            />
                          </SetRow>
                          <Show when={canReverse() && reversal()}>
                            {(turned) => (
                              <SetRow label={t().reversalRows} hint={t().reversalRowsHint}>
                                <Select
                                  label={t().reversalRows}
                                  options={rowColumns()}
                                  value={`${turned().invert.list}:${turned().invert.column}`}
                                  onChange={(invert) => setReversal(turned().negate, invert)}
                                />
                              </SetRow>
                            )}
                          </Show>
                        </>
                      )}
                    </Show>
                    {/* records the new settings would refuse, named before the save, with the way to the first */}
                    <Show when={blocking()}>
                      {(run) => (
                        <p class="gr-run" role="alert">
                          <span class="gr-bad">
                            <i class="ti ti-alert-triangle" aria-hidden="true" />
                            {t().settingsFail(counted(run().failing))}{" "}
                            <Show when={run().first}>
                              {(first) => <a href={v2Paths.record(props.base.id, props.config.id, String(first()))}>{t().show}</a>}
                            </Show>
                          </span>
                        </p>
                      )}
                    </Show>
                  </div>
                </section>
                <RetentionSection
                  base={props.base.id}
                  table={props.config.id}
                  initial={props.retention}
                  editable={props.editable}
                  onBusy={setRetentionBusy}
                />
              </div>
            </div>
          </div>
        </Canvas>
        <UnsavedBar draft={draft} onSave={saveFinalise} />
      </Pane>
    </GridsV2Frame>
  );
}
