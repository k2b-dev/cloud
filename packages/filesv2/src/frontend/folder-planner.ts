import { createEffect, createMemo, createSignal, on, onCleanup } from "solid-js";
import { apiClient } from "../api/client";
import { BATCH_LIMIT, type FolderBatchResult, type FolderResult } from "../contracts";
import type { useBrowserMessages } from "./browser-messages";
import { apiFailure } from "./file-preview";
import { type CommaMode, type PlannedFolder, planFolders } from "./folder-plan";

/** A check that failed for one of these reasons decides the submit; any other failure says nothing about the plan. */
const DEFINITE_FAILURES = new Set(["path_conflict", "not_directory", "not_found", "forbidden", "create_forbidden"]);

type Tone = "danger" | "hint" | "count" | "muted" | "success";

/**
 * What "Neuer Ordner" asks for and shows, whatever draws it: one name or a small tree (`A/B` nests, a comma in the last
 * part creates siblings), each planned folder checked against the storage while the person pauses typing, and a submit
 * that creates them all or reports which did not come. The old workspace's dialog and the folder page's draw it alike.
 */
export function createFolderPlanner(props: {
  baseId: string;
  /** Base-relative folder the new folders go into; "" at the base root. */
  parent: string;
  /** Everything exists now. */
  onDone: (result: FolderBatchResult) => void;
  /** A submit that created only part of the plan; the listing behind shows what exists now. */
  onPartial: () => void;
  messages: () => ReturnType<ReturnType<typeof useBrowserMessages>>;
  /** What a failure without a message says. */
  unavailable: () => string;
}) {
  const b = props.messages;
  const [input, setInput] = createSignal("");
  const [commas, setCommas] = createSignal<CommaMode>("split");
  const plan = createMemo(() => planFolders(input(), { parent: props.parent, commas: commas() }));
  // What storage said per path: the latest check while typing. A submit's outcome sits on top until the next edit.
  const [checked, setChecked] = createSignal<ReadonlyMap<string, FolderResult>>(new Map());
  const [outcome, setOutcome] = createSignal<ReadonlyMap<string, FolderResult> | null>(null);
  const [failure, setFailure] = createSignal("");
  const [saving, setSaving] = createSignal(false);
  const stateOf = (path: string) => outcome()?.get(path) ?? checked().get(path);
  const remember = (results: readonly FolderResult[], submitted = false) =>
    setChecked((previous) => {
      const next = new Map(previous);
      for (const result of results) {
        // A folder this dialog just created exists now; anything a submit did not settle is checked again.
        if (result.state === "created") next.set(result.path, { path: result.path, state: "existing" });
        else if (submitted && result.state !== "existing") next.delete(result.path);
        // A transient check failure says nothing about this path; retain definite failures on other rows.
        else if (result.state === "failed" && !DEFINITE_FAILURES.has(result.error ?? "")) next.delete(result.path);
        else next.set(result.path, result);
      }
      return next;
    });

  // The check only annotates the preview, so it waits for a pause in typing and a failed check shows nothing.
  let timer: ReturnType<typeof setTimeout> | undefined;
  let check: AbortController | undefined;
  onCleanup(() => {
    clearTimeout(timer);
    check?.abort();
  });
  createEffect(
    on(plan, (current) => {
      setOutcome(null);
      setFailure("");
      clearTimeout(timer);
      check?.abort();
      if (!current.valid) return;
      const paths = current.folders.map((folder) => folder.path);
      timer = setTimeout(() => {
        const request = new AbortController();
        check = request;
        apiClient.bases[":baseId"].directories.batch
          .$post({ param: { baseId: props.baseId }, json: { paths, dryRun: true } }, { init: { signal: request.signal } })
          .then(async (response) => {
            if (!response.ok) return;
            const result = await response.json();
            if (request.signal.aborted) return;
            remember(result.results);
          })
          .catch(() => undefined);
      }, 200);
    }),
  );

  const rows = createMemo(() => plan().folders.slice(0, BATCH_LIMIT));
  const settled = (folder: PlannedFolder) => ["existing", "created"].includes(stateOf(folder.path)?.state ?? "");
  const toCreate = createMemo(() => plan().folders.filter((folder) => !settled(folder)).length);
  // A conflict or missing permission found by the check blocks the submit; a failed submit may be retried.
  const blocked = createMemo(() => plan().folders.some((folder) => checked().get(folder.path)?.state === "failed"));
  const canSubmit = () => plan().valid && toCreate() > 0 && !blocked() && !saving();
  const partial = createMemo(() => {
    const results = outcome();
    if (!results) return null;
    const count = (state: FolderResult["state"]) => [...results.values()].filter((result) => result.state === state).length;
    return { created: count("created"), failed: count("failed"), skipped: count("skipped") };
  });

  const submit = async () => {
    if (!canSubmit()) return;
    const paths = plan().folders.map((folder) => folder.path);
    // A check still pending would only repeat what the submit answers and could overwrite its outcome.
    clearTimeout(timer);
    check?.abort();
    setSaving(true);
    setFailure("");
    try {
      const response = await apiClient.bases[":baseId"].directories.batch.$post({ param: { baseId: props.baseId }, json: { paths } });
      if (!response.ok) await apiFailure(response, props.unavailable());
      const result = await response.json();
      if (result.results.every((item) => item.state === "created" || item.state === "existing")) {
        props.onDone(result);
        return;
      }
      remember(result.results, true);
      setOutcome(new Map(result.results.map((item) => [item.path, item])));
      props.onPartial();
    } catch (error) {
      setFailure(error instanceof Error ? error.message : props.unavailable());
    } finally {
      setSaving(false);
    }
  };

  /** One line over the preview: what the plan creates, or why it cannot. */
  const summary = (): { tone: Tone; text: string } => {
    const done = partial();
    if (failure()) return { tone: "danger", text: failure() };
    if (done) return { tone: "danger", text: b().folderPlanPartial(done) };
    if (plan().tooMany) return { tone: "danger", text: b().folderPlanTooMany(BATCH_LIMIT) };
    if (!input()) return { tone: "hint", text: b().folderPlanEmpty };
    if (!plan().valid) return { tone: "danger", text: b().folderPlanInvalid };
    if (blocked()) return { tone: "danger", text: b().folderPlanBlocked };
    return { tone: "count", text: b().folderPlanCount(toCreate()) };
  };
  /** What a planned folder's row says beside its name. */
  const note = (folder: PlannedFolder): { tone: Tone; text: string } | null => {
    if (folder.issue) return { tone: "danger", text: b().folderIssue(folder.issue) };
    const state = stateOf(folder.path);
    if (state?.state === "failed") return { tone: "danger", text: state.message ?? b().folderFailed };
    if (state?.state === "existing") return { tone: "muted", text: b().folderExisting };
    if (state?.state === "created") return { tone: "success", text: b().folderCreatedState };
    if (state?.state === "skipped") return { tone: "muted", text: b().folderSkipped };
    return null;
  };
  /** The symbol of a planned folder's row, as its state says. */
  const icon = (folder: PlannedFolder) => {
    const state = stateOf(folder.path)?.state;
    if (folder.issue || state === "failed") return "folder-x";
    if (state === "existing") return "folder";
    if (state === "created") return "folder-check";
    if (state === "skipped") return "folder-off";
    return "folder-plus";
  };

  return { input, setInput, commas, setCommas, plan, rows, toCreate, canSubmit, saving, submit, summary, note, icon };
}
