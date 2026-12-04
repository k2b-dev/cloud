import { CODE_SECRET_ERRORS } from "../code-secret-errors";
import { cardToolBlocks } from "../gustav-view-blocks";
import { type AiTurnBlock, isRenderableTurnBlock } from "../protocol";
import type { AiStoredMessage } from "../types";
import { hasCapabilityView } from "./capability-result";
import { codeStepWords } from "./code-step-words";
import { isCardToolName, isChartToolName, isRecord, isSurveyToolName, isTextEditorToolName } from "./message-utils";
import { isFailedTool } from "./tool-groups";

type ToolBlock = Extract<AiTurnBlock, { kind: "tool" }>;
const secretErrors: readonly string[] = Object.values(CODE_SECRET_ERRORS);
type TextBlock = Extract<AiTurnBlock, { kind: "text" }>;

/**
 * How far a turn (or one segment of it) has come. A live turn is `running` or `waiting`; history is
 * `completed`, `stopped` (the user stopped it), or `failed`.
 */
export type AiTurnPhase = "running" | "waiting" | "completed" | "stopped" | "failed";

/** What a block in place 4 shows: an open decision, a running action, or a receipt for its outcome. */
export type AiTurnActionState = "open" | "interaction" | "running" | "done" | "rejected" | "failed" | "not_run";

export type AiTurnAction = { id: string; block: ToolBlock; state: AiTurnActionState };

/** `group` holds consecutive key figures Gustav showed one by one; they stand together in one row. */
export type AiTurnResult = { id: string; block: ToolBlock; group?: ToolBlock[] };

/** A key figure Gustav showed with the card tool whose result carries its view. */
export const isKeyFigureResult = (block: ToolBlock): boolean =>
  isCardToolName(block.name) &&
  !block.isError &&
  (block.status === "completed" ? block.view !== undefined : block.status === "running" && cardToolBlocks(block.args) !== null);

/**
 * The four fixed places of one turn. Live and history use the same function on the same blocks, so a
 * finished turn looks exactly like the live turn did, and a reload shows the same thing.
 */
export type AiTurnLayout = {
  /** Place 1: everything except the visible text, in the original order. Shown only when expanded. */
  work: AiTurnBlock[];
  /** Tool calls and compactions. */
  steps: number;
  /** A turn without tool calls or compactions has no work line, unless it was stopped or failed with folded work. */
  showWork: boolean;
  /** Place 2: delivered results in creation order. A result with the target of an earlier one replaces it at its place. */
  results: AiTurnResult[];
  /** Place 3: the newest text. Live it is a status; finished it is the final message. */
  text: TextBlock[];
  /**
   * Place 3 is only a status: the turn runs and a step started after its text. A trailing text may still be the answer
   * and keeps answer typography; it turns quiet when the next step starts, together with the work line's new label.
   */
  textIsStatus: boolean;
  /** Place 4: effects in Cloud and decisions, open as a card or finished as a receipt. */
  actions: AiTurnAction[];
  /** The newest block, which names the current step of a live turn. */
  current: AiTurnBlock | null;
  /** What a waiting turn waits for. */
  waitingFor: "approval" | "answer" | null;
};

const live = (phase: AiTurnPhase) => phase === "running" || phase === "waiting";

const isInteraction = (name: string) => isSurveyToolName(name) || isTextEditorToolName(name) || name === "code_secret";

/**
 * A call that waits for the person: an approval, or an answer in a survey, an editor, or a secret prompt. Only this time
 * stops the work clock; a tool the browser runs by itself is work.
 */
export const waitsForUser = (block: AiTurnBlock): boolean =>
  block.kind === "tool" && (block.status === "awaiting_approval" || (block.status === "awaiting_client" && isInteraction(block.name)));

/** A streamed status replaces the previous one only after its first sentence, so a reader never loses a sentence. */
export const hasCompleteSentence = (text: string): boolean => /[.!?…:;](?:\s|$)|\n/.test(text);

/** A version `code_submit` saved; a failed submit answers with an error instead. */
export type AiSubmittedCodeVersion = { codeId: string; versionId: string; number: number };
export const submittedCodeVersion = (block: ToolBlock): AiSubmittedCodeVersion | null => {
  if (block.name !== "code_submit" || block.status !== "completed" || !isRecord(block.args) || !isRecord(block.result)) return null;
  const submission = block.result.submission;
  const version = isRecord(submission) ? submission.version : null;
  if (!isRecord(version) || typeof block.args.codeId !== "string") return null;
  return typeof version.id === "string" && typeof version.number === "number"
    ? { codeId: block.args.codeId, versionId: version.id, number: version.number }
    : null;
};

const resultTarget = (block: ToolBlock): string | null => {
  const args = isRecord(block.args) ? block.args : {};
  // A turn that submits twice shows its newest version once.
  if (block.name === "code_submit" && typeof args.codeId === "string") return `code_submit:${args.codeId}`;
  // A turn that checks or tries examples again shows only the newest notices and examples of each kind.
  if (["code_check", "code_test", "code_simulate"].includes(block.name) && typeof args.codeId === "string")
    return `${block.name}:${args.codeId}`;
  if (block.name === "present" && typeof args.path === "string") return `present:${args.path.trim()}`;
  if (block.name === "present" && isRecord(args.ref) && typeof args.ref.type === "string" && typeof args.ref.id === "string")
    return `present:resource:${JSON.stringify([args.ref.type, args.ref.id])}`;
  if (block.name === "code_present" && typeof args.title === "string") return `code_present:${args.title.trim().toLowerCase()}`;
  return null;
};

const isResult = (block: ToolBlock, phase: AiTurnPhase, codePresentations: boolean, codeVersions: boolean): boolean => {
  if (block.name === "code_submit") return codeVersions && submittedCodeVersion(block) !== null;
  // Notices and tried examples stand in the conversation as building blocks, also when an example failed. A clean
  // check after a failed one takes the failed one's place, so a notice that no longer holds disappears.
  if (block.name === "code_check" || block.name === "code_test" || block.name === "code_simulate") return codeStepWords(block) !== null;
  if (block.name === "map" && block.result && typeof block.result === "object" && "map" in block.result) return true;
  if (isFailedTool(block) || block.status === "rejected" || block.status === "awaiting_approval") return false;
  // A running delivery reserves its place once its arguments arrived: a new version of an earlier result must find the
  // earlier place before it takes one of its own.
  const delivered = block.status === "completed" || (live(phase) && block.status === "running" && block.args !== undefined);
  if (block.name === "map" || block.name === "present" || isCardToolName(block.name) || isChartToolName(block.name)) return delivered;
  if (block.name === "code_present") return codePresentations && delivered;
  return hasCapabilityView(block);
};

const actionState = (block: ToolBlock, phase: AiTurnPhase): AiTurnActionState | null => {
  if (block.status === "awaiting_approval") return "open";
  if (block.status === "rejected") return "rejected";
  if (isSurveyToolName(block.name) || isTextEditorToolName(block.name)) return isFailedTool(block) ? null : "interaction";
  if (block.name === "code_secret") {
    if (block.status === "awaiting_client") return live(phase) ? "interaction" : "not_run";
    if (isFailedTool(block) || (isRecord(block.result) && block.result.failed === true)) return "failed";
    if (isRecord(block.result) && typeof block.result.configured === "boolean") return block.result.configured ? "done" : "rejected";
    return null;
  }
  // Effects in Cloud and approvals, decided or expired, stay visible as receipts, whether or not the model mentions them.
  const capabilityAction = block.presentation?.kind === "capability" && block.presentation.capabilityKind === "action";
  if (!capabilityAction && block.approved === undefined) return null;
  if (block.status === "running" || block.status === "awaiting_client") return live(phase) ? "running" : "not_run";
  return isFailedTool(block) ? "failed" : "done";
};

/**
 * Assign the blocks of one turn segment to the four places. Pure: the presentation renders live turns and
 * history through this one function.
 */
export function layoutAiTurn(
  input: readonly AiTurnBlock[],
  options: { phase: AiTurnPhase; codePresentations?: boolean; codeVersions?: boolean },
): AiTurnLayout {
  const blocks = input.filter(isRenderableTurnBlock).map((block) => {
    if (block.kind !== "tool" || block.name !== "code_secret") return block;
    const args = isRecord(block.args) ? block.args : {};
    const target = isRecord(args.target) ? { code: args.target.code, pathPrefix: args.target.pathPrefix } : undefined;
    const result = isRecord(block.result) ? block.result : null;
    // A receipt/card transports only the public metadata and outcome, even for old or malformed stored blocks.
    return {
      ...block,
      args: { name: args.name, origin: args.origin, header: args.header, prefix: args.prefix, ...(target ? { target } : {}) },
      result:
        result && typeof result.configured === "boolean"
          ? { configured: result.configured, name: args.name }
          : result?.failed === true
            ? { failed: true, error: secretErrors.find((error) => error === result.error) ?? CODE_SECRET_ERRORS.incomplete }
            : undefined,
    };
  });
  const tools = blocks.filter((block): block is ToolBlock => block.kind === "tool");
  const steps = tools.length + blocks.filter((block) => block.kind === "compaction").length;

  const results: AiTurnResult[] = [];
  const resultIndex = new Map<string, number>();
  const actions: AiTurnAction[] = [];
  for (const block of tools) {
    const state = actionState(block, options.phase);
    if (state) actions.push({ id: block.id, block, state });
    // An approved tool or a Cloud action can deliver a result too: it keeps its receipt and shows its result.
    if (!isResult(block, options.phase, options.codePresentations ?? false, options.codeVersions ?? false)) continue;
    const target = resultTarget(block);
    const index = target ? resultIndex.get(target) : undefined;
    const previous = results.at(-1);
    if (index !== undefined) results[index] = { id: results[index]!.id, block };
    else if (!target && isKeyFigureResult(block) && previous && isKeyFigureResult(previous.block))
      results[results.length - 1] = { ...previous, group: [...(previous.group ?? [previous.block]), block] };
    else {
      if (target) resultIndex.set(target, results.length);
      results.push({ id: block.id, block });
    }
  }

  const texts = blocks.filter((block): block is TextBlock => block.kind === "text");
  const lastStep = blocks.findLastIndex((block) => block.kind === "tool" || block.kind === "compaction");
  let text: TextBlock[] = [];
  if (steps === 0) text = texts;
  else if (options.phase === "stopped" || options.phase === "failed") {
    // A stopped or failed turn keeps the answer it had begun after its last step; a status before a step was never the
    // answer and folds into the work line.
    const newest = texts.at(-1);
    text = newest && blocks.indexOf(newest) > lastStep ? [newest] : [];
  } else {
    const newest = texts.at(-1);
    const previous = texts.at(-2);
    const shown = newest && previous && live(options.phase) && !hasCompleteSentence(newest.text) ? previous : newest;
    text = shown ? [shown] : [];
  }
  const visible = new Set(text);
  const shownAt = text.length > 0 ? blocks.indexOf(text.at(-1)!) : -1;
  const work = blocks.filter((block) => !visible.has(block as TextBlock));

  const waits = tools.filter(waitsForUser);
  const waitingFor = waits.some((block) => block.status === "awaiting_approval") ? "approval" : waits.length > 0 ? "answer" : null;

  return {
    work,
    steps,
    // A running turn shows its work line from the start, "Thinking" included, until its answer starts without a step.
    showWork:
      steps > 0 ||
      ((options.phase === "stopped" || options.phase === "failed") && work.length > 0) ||
      (live(options.phase) && text.length === 0),
    results,
    text,
    textIsStatus: live(options.phase) && shownAt >= 0 && shownAt < lastStep,
    actions,
    current: blocks.at(-1) ?? null,
    waitingFor,
  };
}

/** Nothing to read, look at, or act on: a finished turn like this says that it ended without any text. */
export const showsNothing = (layout: AiTurnLayout): boolean =>
  layout.text.length === 0 && layout.results.length === 0 && layout.actions.length === 0;

/** The loop ending is authoritative; partial messages also carry their own failed or interrupted ending. */
export const storedPhase = (entries: readonly Pick<AiStoredMessage, "loopDoneReason" | "stopReason">[]): AiTurnPhase => {
  const reason = entries.findLast((entry) => entry.loopDoneReason)?.loopDoneReason;
  if (reason === "aborted") return "stopped";
  if (reason && reason !== "stop") return "failed";
  const stop = entries.findLast((entry) => entry.stopReason)?.stopReason;
  if (stop === "error") return "failed";
  if (stop === "interrupted" || stop === "aborted") return "stopped";
  return "completed";
};
