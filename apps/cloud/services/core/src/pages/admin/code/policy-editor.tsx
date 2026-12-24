import { Notice, useLocale, useToast } from "@k2b/ui/v2";
import { createEffect, createMemo, createSignal, on, onCleanup, Show } from "solid-js";
import { z } from "zod";
import {
  CODE_POLICY_ROWS,
  type CodePolicyDefinition,
  type CodePolicyRow,
  type CodePolicyRule,
  CodePolicySchema,
  type CodePolicyValue,
  codePolicyContracts,
  codePolicyPreset,
} from "../../../code/policy-contracts";
import { CODE_POLICY_ROW_GROUPS } from "./area";
import { CodeAdminRequestError, postCodeAdmin, reloadCodeArea } from "./client";
import { useCodeText } from "./parts";

export type CodePolicyEditorProps = {
  revision: number;
  definition: CodePolicyDefinition;
  /** `null` edits the default; a group UUID edits that group's rules, where a missing rule means "as default". */
  groupId: string | null;
  usage: Partial<Record<CodePolicyRow, number>>;
  /** The groups with their own rules, to name where a row differs from the default. */
  groups: readonly { id: string; name: string }[];
};

export type Cell = CodePolicyValue | "inherit";
const VALUES: CodePolicyValue[] = ["automatic", "admin", "never"];
const PreviewSchema = codePolicyContracts.preview.data.extend({ owners: z.record(z.string(), z.string().nullable()) });
type Preview = z.infer<typeof PreviewSchema>;
type Status = { kind: "idle" } | { kind: "saved"; paused: number } | { kind: "failed" } | { kind: "unknown" } | { kind: "conflict" };
type Preset = CodePolicyDefinition["preset"];

/** The rows as the mockup groups them: pages for others, network and AI, and reading and changing folded away. */
export const PAGE_ROWS: CodePolicyRow[] = ["owner_data", "public_routes"];
export const NET_ROWS: CodePolicyRow[] = ["internet", "ai", "ai_chat_you"];
export const READ_ROWS: CodePolicyRow[] = ["read", "silent_you", "silent_draft", "silent_shared"];

const keyOf = (rule: Pick<CodePolicyRule, "groupId" | "row">) => `${rule.groupId ?? ""}:${rule.row}`;
const canonical = (definition: CodePolicyDefinition) =>
  JSON.stringify({ preset: definition.preset, rules: [...definition.rules].sort((a, b) => keyOf(a).localeCompare(keyOf(b))) });

/** Read a cell: the default's value, or a group's own value / inherit. */
export const cellOf = (definition: CodePolicyDefinition, groupId: string | null, row: CodePolicyRow): Cell =>
  definition.rules.find((rule) => rule.groupId === groupId && rule.row === row)?.value ?? (groupId ? "inherit" : "never");

/** Write a cell and mark the table custom unless it equals a named preset again. */
export const withCell = (
  definition: CodePolicyDefinition,
  groupId: string | null,
  row: CodePolicyRow,
  value: Cell,
): CodePolicyDefinition => {
  const rules = definition.rules.filter((rule) => !(rule.groupId === groupId && rule.row === row));
  if (value !== "inherit") rules.push({ groupId, row, value });
  const next: CodePolicyDefinition = { preset: "custom", rules };
  for (const preset of ["off", "admin", "open"] as const)
    if (canonical({ ...codePolicyPreset(preset), preset: "custom" }) === canonical(next)) return codePolicyPreset(preset);
  return next;
};

/**
 * The decisions of the policy editor, without its markup: the draft against what is stored, what the draft would pause
 * (asked of the server, the newest draft wins), saving exactly the checked snapshot, and recovery from a refused, lost
 * or concurrent save. `PolicyForm` draws it as the mockup does; `PolicyNotices` says how a save went.
 */
export function createPolicyEditor(props: CodePolicyEditorProps) {
  const t = useCodeText();
  const locale = useLocale();
  const toast = useToast();
  const [revision, setRevision] = createSignal(props.revision);
  const [baseline, setBaseline] = createSignal<CodePolicyDefinition>(props.definition);
  const [draft, setDraft] = createSignal<CodePolicyDefinition>(props.definition);
  // The preview answers exactly one draft at one revision; saving submits only that snapshot.
  const [preview, setPreview] = createSignal<{ key: string; revision: number; definition: CodePolicyDefinition; result: Preview } | null>(
    null,
  );
  const [previewState, setPreviewState] = createSignal<"idle" | "loading" | "failed">("idle");
  const [saving, setSaving] = createSignal(false);
  const [status, setStatus] = createSignal<Status>({ kind: "idle" });

  const dirty = createMemo(() => canonical(draft()) !== canonical(baseline()));
  const draftKey = () => `${revision()}|${canonical(draft())}`;
  const ready = () => {
    const current = preview();
    return current !== null && current.key === draftKey() ? current : null;
  };
  const changedRows = createMemo(() =>
    CODE_POLICY_ROWS.filter((row) => cellOf(draft(), props.groupId, row) !== cellOf(baseline(), props.groupId, row)),
  );

  // Ask the server what the draft would pause; the newest draft wins.
  let controller: AbortController | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  createEffect(
    on([draft, revision], () => {
      controller?.abort();
      clearTimeout(timer);
      if (!dirty()) {
        setPreview(null);
        setPreviewState("idle");
        return;
      }
      setPreviewState("loading");
      timer = setTimeout(() => {
        const current = new AbortController();
        controller = current;
        const snapshot = { key: draftKey(), revision: revision(), definition: draft() };
        postCodeAdmin(
          "policy/preview",
          { revision: snapshot.revision, definition: snapshot.definition, limit: 20 },
          PreviewSchema,
          current.signal,
        )
          .then((result) => {
            if (current.signal.aborted) return;
            setPreview({ ...snapshot, result });
            setPreviewState("idle");
          })
          .catch((error: unknown) => {
            if (current.signal.aborted) return;
            if (error instanceof CodeAdminRequestError && error.status === 409) setStatus({ kind: "conflict" });
            setPreviewState("failed");
          });
      }, 250);
    }),
  );
  onCleanup(() => {
    controller?.abort();
    clearTimeout(timer);
  });

  const edit = (next: CodePolicyDefinition) => {
    setDraft(next);
    if (status().kind === "saved") setStatus({ kind: "idle" });
  };

  const save = async () => {
    const checked = ready();
    if (saving() || !checked) return;
    // The changes name every automation that pauses before saving, so saving needs no second question.
    const paused = checked.result.total;
    setSaving(true);
    try {
      const result = await postCodeAdmin(
        "policy/update",
        { revision: checked.revision, definition: checked.definition },
        codePolicyContracts.update.data.extend({ policy: CodePolicySchema }),
      );
      setRevision(result.policy.revision);
      setBaseline(result.policy.definition);
      setDraft(result.policy.definition);
      setStatus({ kind: "saved", paused });
      toast(t().savedTitle, { status: "ok" });
    } catch (error) {
      // Only a refusal proves nothing changed; a lost answer may follow a committed save.
      setStatus(
        error instanceof CodeAdminRequestError && error.status === 409
          ? { kind: "conflict" }
          : error instanceof CodeAdminRequestError && error.status >= 400 && error.status < 500
            ? { kind: "failed" }
            : { kind: "unknown" },
      );
    } finally {
      setSaving(false);
    }
  };

  /** Keep my changed cells and apply them on top of the policy someone else saved. */
  const rebase = async () => {
    try {
      const current = await postCodeAdmin("policy/read", {}, z.object({ policy: CodePolicySchema }));
      const before = baseline();
      const mine = draft();
      const groups = new Set<string | null>([
        null,
        ...[...before.rules, ...mine.rules].flatMap((rule) => (rule.groupId ? [rule.groupId] : [])),
      ]);
      let next: CodePolicyDefinition = current.policy.definition;
      const preset = mine.preset;
      if (preset !== "custom" && preset !== before.preset) next = codePolicyPreset(preset);
      else
        for (const groupId of groups)
          for (const row of CODE_POLICY_ROWS) {
            const cell = cellOf(mine, groupId, row);
            if (cell !== cellOf(before, groupId, row)) next = withCell(next, groupId, row, cell);
          }
      setRevision(current.policy.revision);
      setBaseline(current.policy.definition);
      setDraft(next);
      setStatus({ kind: "idle" });
    } catch {
      setStatus({ kind: "failed" });
    }
  };

  const cellLabel = (cell: Cell) => (cell === "inherit" ? t().inherit : t().value({ value: cell }));
  const presetLabel = (preset: Preset) =>
    ({ off: t().presetOff, admin: t().presetAdmin, open: t().presetOpen, custom: t().presetCustom })[preset];
  const presetSub = (preset: Preset) =>
    ({ off: t().presetOffSub, admin: t().presetAdminSub, open: t().presetOpenSub, custom: t().presetCustomSub })[preset];
  const pauses = () => ready()?.result.total ?? 0;

  return {
    t,
    groupId: props.groupId,
    usage: props.usage,
    draft,
    baseline,
    dirty,
    ready,
    saving,
    status,
    changedRows,
    edit,
    save,
    rebase,
    pauses,
    cellLabel,
    presetLabel,
    presetSub,
    /** A named preset replaces every row; "Custom" follows from changing a row and is no preset to choose. */
    choosePreset: (preset: Preset) => {
      if (preset !== "custom") edit(codePolicyPreset(preset));
    },
    /** The values of a row: "As default" first for a group, then the three values. */
    columns: (): Cell[] => [...(props.groupId ? (["inherit"] as const) : []), ...VALUES],
    askRows: () => CODE_POLICY_ROW_GROUPS.find((group) => group.key === "grpAsk")?.rows ?? [],
    /** The name of a group with its own rules; null for a rule whose group this list does not name. */
    groupName: (id: string): string | null => props.groups.find((group) => group.id === id)?.name ?? null,
    /** How the folded rows stand, value by value: "Lesen und Nur für die eigene Person: Automatisch · …". */
    foldedSummary: () => {
      const list = new Intl.ListFormat(locale(), { type: "conjunction" });
      const byValue = new Map<Cell, string[]>();
      for (const row of READ_ROWS) {
        const cell = cellOf(draft(), props.groupId, row);
        byValue.set(cell, [...(byValue.get(cell) ?? []), t().rowLabel({ row })]);
      }
      return [...byValue].map(([cell, labels]) => `${list.format(labels)}: ${cellLabel(cell)}`).join(" · ");
    },
    /** What saving the draft pauses, named, while the server is asked or could not answer. */
    affected: (): string => {
      if (previewState() === "failed") return t().previewFailed;
      const result = previewState() === "idle" ? ready()?.result : undefined;
      if (!result) return t().checking;
      if (!result.total) return t().pausesNone;
      const names = result.items.map((item) => item.title).join(", ");
      const more = result.total > result.items.length ? ` ${t().confirmMore({ n: result.total - result.items.length })}` : "";
      return `${t().pausesNamed({ n: result.total })} ${names}${more}`;
    },
  };
}
export type CodePolicyEditor = ReturnType<typeof createPolicyEditor>;

/** How the last save went: what it paused, a concurrent change, a refusal, or an answer that never came. */
export function PolicyNotices(props: { editor: CodePolicyEditor; pausedHref: string }) {
  const e = props.editor;
  const t = e.t;
  const savedPaused = () => {
    const current = e.status();
    return current.kind === "saved" && current.paused > 0 ? current.paused : null;
  };
  return (
    <>
      <Show when={savedPaused()}>
        {(paused) => (
          <Notice tone="warn" icon="player-pause" actions={[{ label: t().showPaused, href: props.pausedHref }]}>
            {t().savedPaused({ n: paused() })}
          </Notice>
        )}
      </Show>
      <Show when={e.status().kind === "conflict"}>
        <Notice
          tone="warn"
          icon="users"
          title={t().conflictTitle}
          actions={[
            { label: t().showTheirs, onClick: () => reloadCodeArea() },
            { label: t().recheckMine, onClick: () => void e.rebase() },
          ]}
        >
          {t().conflictSub}
        </Notice>
      </Show>
      <Show when={e.status().kind === "unknown"}>
        <Notice
          tone="warn"
          title={t().policyUnknownTitle}
          actions={[{ label: t().checkState, icon: "refresh", onClick: () => reloadCodeArea() }]}
        >
          {t().unknownPolicySub}
        </Notice>
      </Show>
      <Show when={e.status().kind === "failed"}>
        <Notice
          tone="bad"
          title={t().saveFailedTitle}
          actions={[
            { label: t().retrySave, onClick: () => void e.save(), disabled: !e.ready() || e.saving() },
            { label: t().discard, danger: true, onClick: () => e.edit(e.baseline()), disabled: e.saving() },
          ]}
        >
          {t().saveFailedSub}
        </Notice>
      </Show>
    </>
  );
}
