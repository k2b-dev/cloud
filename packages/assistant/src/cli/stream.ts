import type { AiStoredMessage, AiStreamSseEvent, AiTurnBlock } from "@k2b/cloud/ai";
import { CloudAiLocalBashOutputSchema, parseAiSse, parseAiTodoPlan } from "@k2b/cloud/ai/browser";
import { type CloudCliContext, isCloudCliAuthRequired } from "@k2b/cloud/cli";
import type { CapabilityDecision, CodeApproval } from "../chat-code/runtime/capabilities";
import { printCapabilityView } from "./capability-table";
import { createCloudLinkRewriter } from "./cloud-links";
import { printDeliveredBlock } from "./delivered-blocks";
import { type LocalCallRecovery, localCallFailure, redeliveredLocalResult } from "./local-call-recovery";
import { localToolTarget } from "./local-tool-target";
import { AI_API, jsonRequest } from "./shared";
import { terminalSafeModelText, terminalSafeText } from "./terminal";

export type AssistantTurnStreamResult = {
  conversationId: string;
  turnId: string | null;
  status: "completed" | "failed" | "aborted" | "needs_attention" | "idle";
  error: string | null;
  text: string;
  messages: AiStoredMessage[];
  pending?: { type: "approval" | "client_tool"; callId: string; name: string };
  /** The chat title in the newest saved state this stream received. */
  title?: string;
};

/**
 * What this client did with each local call, by `conversationId:turnId:callId`. It outlives one stream, so a later
 * prompt that follows the same turn sends the earlier result again instead of running the call twice.
 */
type ClientCallReceipt = { state: "running" } | { state: "ran"; result: unknown; tracked?: boolean } | { state: "delivered" };
export type ClientCallReceipts = Map<string, ClientCallReceipt>;
/**
 * Delivered receipts kept per process. A finished turn may still reach another stream as an older snapshot, so its
 * receipts stay until far more calls than one session runs in that time; receipts still to deliver always stay.
 */
export const CLIENT_CALL_RECEIPTS_MAX = 1_000;
export const keepClientCallReceipt = (receipts: ClientCallReceipts, key: string, receipt: ClientCallReceipt) => {
  receipts.delete(key);
  receipts.set(key, receipt);
  if (receipts.size <= CLIENT_CALL_RECEIPTS_MAX) return;
  for (const [oldest, kept] of receipts) {
    if (receipts.size <= CLIENT_CALL_RECEIPTS_MAX) break;
    if (kept.state === "delivered") receipts.delete(oldest);
  }
};

export type AssistantClientTools = {
  names: ReadonlySet<string>;
  run: (
    call: { name: string; args: unknown; callId: string },
    signal: AbortSignal,
    beforeEffect?: (signal: AbortSignal) => Promise<boolean>,
  ) => Promise<unknown>;
  receipts: ClientCallReceipts;
  recovery?: LocalCallRecovery;
};

type PrintedBlock = { id?: string; text: string; jsonLinks?: ReturnType<typeof createCloudLinkRewriter> };

export type AssistantTurnOutput = {
  blocks: PrintedBlock[];
  ids: Map<string, PrintedBlock>;
  closed: boolean;
  links?: ReturnType<typeof createCloudLinkRewriter>;
  toolStatuses: Map<string, Extract<AiTurnBlock, { kind: "tool" }>["status"]>;
  renderedTables: Set<string>;
  namedFiles: Set<string>;
  printedPlans: Set<string>;
};

export const createAssistantTurnOutput = (): AssistantTurnOutput => ({
  blocks: [],
  ids: new Map(),
  closed: false,
  toolStatuses: new Map(),
  renderedTables: new Set(),
  namedFiles: new Set(),
  printedPlans: new Set(),
});

const norm = (text: string): string => text.trimStart();

const assistantTextParts = (messages: AiStoredMessage[]): string[] => {
  const parts: string[] = [];
  for (const stored of messages) {
    if (stored.message.role !== "assistant") continue;
    for (const part of stored.message.content) {
      if (typeof part !== "string" && part.type === "text" && part.text.trim()) parts.push(part.text);
    }
  }
  return parts;
};
const assistantText = (messages: AiStoredMessage[]): string => assistantTextParts(messages).join("\n\n");

/** The chat path of a file that `present` delivered; the CLI names it because the terminal shows no file card. */
const presentedPath = (name: string, result: unknown): string | null =>
  name === "present" && typeof result === "object" && result !== null && "path" in result && typeof result.path === "string"
    ? result.path
    : null;

const isTerminalStatus = (status: string): status is "completed" | "failed" | "aborted" =>
  status === "completed" || status === "failed" || status === "aborted";

/** A consumer that stopped reading must not keep a Stop from ending the stream. */
const untilDrainedOrStopped = (drained: Promise<void> | undefined, signal: AbortSignal): Promise<void> | undefined =>
  drained &&
  new Promise<void>((resolve) => {
    const done = () => {
      signal.removeEventListener("abort", done);
      resolve();
    };
    signal.addEventListener("abort", done, { once: true });
    if (signal.aborted) done();
    void drained.then(done, done);
  });

export const streamAssistantTurn = async (input: {
  ctx: CloudCliContext;
  conversationId: string;
  turnId?: string;
  initialResponse?: Response;
  approveTools?: readonly string[];
  onCapabilityApproval?: (request: CodeApproval) => Promise<CapabilityDecision>;
  signal?: AbortSignal;
  output?: AssistantTurnOutput;
  clientTools?: AssistantClientTools;
  onToolBlock?: (block: Extract<AiTurnBlock, { kind: "tool" }>) => void;
  onThinkingDelta?: (delta: string) => void;
  waitingApprovals?: ReadonlySet<string>;
  /** Awaited after every event, so a consumer that falls behind pauses reading instead of queueing without bound. */
  drain?: () => Promise<void> | undefined;
}): Promise<AssistantTurnStreamResult> => {
  const { ctx, conversationId } = input;
  const approvedTools = new Set(input.approveTools ?? []);
  const approvedCalls = new Set<string>();
  const abort = new AbortController();
  const onInterrupt = () => abort.abort();
  const onExternalAbort = () => abort.abort(input.signal?.reason);
  if (input.signal) {
    if (input.signal.aborted) onExternalAbort();
    else input.signal.addEventListener("abort", onExternalAbort, { once: true });
  } else process.once("SIGINT", onInterrupt);

  let targetTurnId = input.turnId ?? null;
  let initialResponse = input.initialResponse;
  let reconnectDelayMs = 250;
  let emittedText = "";
  const output = input.output ?? createAssistantTurnOutput();
  const { blocks: printedBlocks, ids, toolStatuses, renderedTables, namedFiles } = output;
  const blocks = new Map<string, AiTurnBlock>();
  let title: string | undefined;
  const writeText = (text: string) => {
    output.links ??= createCloudLinkRewriter(ctx.options.server);
    const rewritten = output.links.push(text);
    if (rewritten) ctx.write(terminalSafeModelText(rewritten));
  };
  const flushLinks = () => {
    const held = output.links?.flush();
    if (held) ctx.write(terminalSafeModelText(held));
  };
  const emitTable = (callId: string, result: unknown) => {
    if (ctx.options.output !== "text" || renderedTables.has(callId)) return;
    if (printCapabilityView(ctx, result)) renderedTables.add(callId);
  };
  // Cards and charts draw in the web chat; every text client prints what they show instead.
  const emitDelivered = async (block: Extract<AiTurnBlock, { kind: "tool" }>) => {
    if (ctx.options.output !== "text" || renderedTables.has(block.callId)) return;
    if (await printDeliveredBlock(ctx, block, conversationId, abort.signal)) renderedTables.add(block.callId);
  };

  const emitJsonLine = (value: Record<string, unknown>) => {
    if (ctx.options.output !== "jsonl") return;
    if (value.type === "turn_finished" || value.type === "needs_attention") {
      for (const block of printedBlocks) {
        const held = block.jsonLinks?.flush();
        if (held) ctx.jsonLine({ v: 1, conversationId, turnId: targetTurnId, type: "text_delta", blockId: block.id, delta: held });
      }
    }
    ctx.jsonLine({ v: 1, conversationId, turnId: targetTurnId, ...value });
  };
  const rewriteText = (text: string) => {
    const links = createCloudLinkRewriter(ctx.options.server);
    return links.push(text) + links.flush();
  };
  const rewriteMessages = (messages: AiStoredMessage[]): AiStoredMessage[] =>
    messages.map((stored) => {
      const message = stored.message;
      if (message.role === "assistant")
        return {
          ...stored,
          message: {
            ...message,
            content: message.content.map((part) => (part.type === "text" ? { ...part, text: rewriteText(part.text) } : part)),
          },
        };
      if (message.role === "user")
        return {
          ...stored,
          message: { ...message, content: message.content.map((part) => (typeof part === "string" ? rewriteText(part) : part)) },
        };
      return stored;
    });
  const emitJsonText = (block: PrintedBlock, text: string) => {
    if (ctx.options.output !== "jsonl") return;
    block.jsonLinks ??= createCloudLinkRewriter(ctx.options.server);
    const delta = block.jsonLinks.push(text);
    if (delta) emitJsonLine({ type: "text_delta", blockId: block.id, delta });
  };
  const append = (text: string, id?: string, jsonlDeltas = true) => {
    if (!text.trim()) return;
    const separator = printedBlocks.length === 0 ? "" : output.closed ? "\n" : "\n\n";
    output.closed = false;
    const block = { id, text };
    printedBlocks.push(block);
    if (id !== undefined) ids.set(id, block);
    emittedText += separator + text;
    if (ctx.options.output === "text") writeText(separator + text);
    if (id !== undefined && jsonlDeltas) emitJsonText(block, text);
  };
  const extend = (block: PrintedBlock, text: string, jsonlDeltas = true) => {
    const previous = norm(block.text);
    const current = norm(text);
    if (block !== printedBlocks.at(-1) || !current.startsWith(previous) || current.length <= previous.length) return;
    const suffix = current.slice(previous.length);
    block.text = text;
    emittedText += suffix;
    if (ctx.options.output === "text") writeText(suffix);
    if (block.id !== undefined && jsonlDeltas) emitJsonText(block, suffix);
  };
  const emitLiveText = (id: string, text: string) => {
    const printed = ids.get(id);
    if (printed) extend(printed, text);
    else append(text, id);
  };
  const reconcile = (list: PrintedBlock[], jsonlDeltas = true) => {
    const m = printedBlocks.length;
    let offset = 0;
    let run = 0;
    // Only rebuilt baselines align by content; live blocks always use their ID.
    for (let o = 0; o <= m; o++) {
      let count = 0;
      for (const candidate of list) {
        const printed = printedBlocks[o + count];
        if (!printed) break;
        const known = candidate.id === undefined ? undefined : ids.get(candidate.id);
        const matches = known
          ? known === printed
          : norm(candidate.text).startsWith(norm(printed.text)) || norm(printed.text).startsWith(norm(candidate.text));
        if (!matches) break;
        count++;
      }
      if (count > run || (count === run && o + count === m && offset + run !== m)) {
        offset = o;
        run = count;
      }
    }
    for (const [j, candidate] of list.entries()) {
      if (j < run) {
        const printed = printedBlocks[offset + j];
        if (!printed) continue;
        if (candidate.id !== undefined) ids.set(candidate.id, printed);
        extend(printed, candidate.text, jsonlDeltas);
      } else if (offset + run === m && (candidate.id === undefined || !ids.has(candidate.id))) {
        append(candidate.text, candidate.id, jsonlDeltas);
      }
    }
  };
  const reconcileBlocks = (baseline: AiTurnBlock[]) =>
    reconcile(baseline.filter((block) => block.kind === "text").filter((block) => block.text.trim()));
  const finish = async (result: AssistantTurnStreamResult): Promise<AssistantTurnStreamResult> => {
    flushLinks();
    for (const stored of result.messages) {
      if (stored.message.role !== "tool_result") continue;
      emitTable(stored.message.callId, stored.message.result);
      if (!stored.message.isError && !renderedTables.has(stored.message.callId) && ctx.options.output === "text") {
        if (await printDeliveredBlock(ctx, { name: stored.message.name, result: stored.message.result }, conversationId, abort.signal))
          renderedTables.add(stored.message.callId);
      }
      const path = stored.message.isError ? null : presentedPath(stored.message.name, stored.message.result);
      if (path && ctx.options.output === "text" && !namedFiles.has(stored.message.callId)) {
        namedFiles.add(stored.message.callId);
        ctx.error(`present: completed ${terminalSafeText(path)}`);
      }
    }
    reconcile(
      assistantTextParts(result.messages).map((text) => ({ text })),
      false,
    );
    if (ctx.options.output === "text") {
      const tail = output.links?.flush() ?? "";
      if (tail) ctx.write(terminalSafeModelText(tail));
      if (result.text || emittedText || tail) {
        ctx.write("\n");
        output.closed = true;
      }
    }
    return {
      ...result,
      text: rewriteText(result.text),
      messages: rewriteMessages(result.messages),
      ...(title !== undefined ? { title } : {}),
    };
  };

  const handleToolBlock = async (block: Extract<AiTurnBlock, { kind: "tool" }>): Promise<AssistantTurnStreamResult | null> => {
    // A call still being written is not a step yet; the CLI reports it once the call exists.
    if (block.liveArgs) return null;
    const previous = toolStatuses.get(block.callId);
    // A resumed attempt replays finished calls as running first; a settled call never goes back.
    if ((previous === "completed" || previous === "failed" || previous === "rejected") && block.status === "running") return null;
    input.onToolBlock?.(block);
    const changed = previous !== block.status;
    if (changed && ctx.options.output === "text") flushLinks();
    const inline = input.clientTools?.names.has(block.name) === true;
    if (
      block.status === "completed" &&
      block.name === "todo_write" &&
      ctx.options.output === "text" &&
      !output.printedPlans.has(block.callId)
    ) {
      const plan = parseAiTodoPlan(block.args);
      if (plan) {
        output.printedPlans.add(block.callId);
        ctx.error("Plan");
        for (const item of plan.todos) {
          if (item.status === "cancelled") continue;
          ctx.error(
            `  [${item.status === "completed" ? "x" : item.status === "in_progress" ? ">" : " "}] ${terminalSafeText(item.content)}`,
          );
        }
      }
    }
    if (block.status === "completed") {
      emitTable(block.callId, block.result);
      await emitDelivered(block);
    }
    if (changed) {
      toolStatuses.set(block.callId, block.status);
      emitJsonLine({ type: "tool", callId: block.callId, name: block.name, status: block.status });
      // A local call runs when it awaits this client; only then are its arguments complete enough to name a target.
      if (ctx.options.output === "text" && !(inline && block.status === "running")) {
        const path = block.status === "completed" ? presentedPath(block.name, block.result) : null;
        if (path) namedFiles.add(block.callId);
        const target = inline && block.status === "awaiting_client" ? localToolTarget(block.name, block.args) : "";
        const status = inline && block.status === "awaiting_client" ? "running" : block.status.replaceAll("_", " ");
        ctx.error(terminalSafeText(`${block.name}: ${status}${path ? ` ${path}` : target ? ` ${target}` : ""}`));
      }
    }
    if (block.status === "awaiting_approval") {
      if (input.waitingApprovals?.has(block.callId)) return null;
      if (approvedTools.has(block.name) && !approvedCalls.has(block.callId)) {
        approvedCalls.add(block.callId);
        await ctx.readJson(
          await ctx.fetch(
            `${AI_API}/conversations/${encodeURIComponent(conversationId)}/turns/${encodeURIComponent(targetTurnId!)}/actions/${encodeURIComponent(block.callId)}`,
            jsonRequest("POST", { type: "approval_response", approved: true, digest: block.approval?.digest }),
          ),
        );
        return null;
      }
      emitJsonLine({ type: "needs_attention", reason: "approval", callId: block.callId, name: block.name });
      return {
        conversationId,
        turnId: targetTurnId,
        status: "needs_attention",
        error: null,
        text: emittedText,
        messages: [],
        pending: { type: "approval", callId: block.callId, name: block.name },
      };
    }
    if (block.status === "awaiting_client" && inline && input.clientTools) {
      const { receipts, recovery } = input.clientTools;
      const key = `${conversationId}:${targetTurnId}:${block.callId}`;
      const call = { conversationId, turnId: targetTurnId!, callId: block.callId, name: block.name };
      const notice = async (value: string) => {
        if (ctx.options.output === "text") await ctx.write(`${terminalSafeText(value)}\n`);
        else ctx.error(terminalSafeText(value));
      };
      let receipt = receipts.get(key);
      // Sent already, or another prompt of this process runs it and sends its result.
      if (receipt?.state === "delivered" || receipt?.state === "running") return null;
      if (receipt) {
        if (ctx.options.output === "text") ctx.error(terminalSafeText(`${block.name}: already ran, sending its result again`));
        if (receipt.tracked && block.name === "local_bash") {
          const bash = CloudAiLocalBashOutputSchema.safeParse(receipt.result);
          if (bash.success && bash.data.outputPath && !(await Bun.file(bash.data.outputPath).exists()))
            receipt.result = redeliveredLocalResult(block.name, receipt.result);
        }
      } else {
        keepClientCallReceipt(receipts, key, { state: "running" });
        try {
          const execute = (beforeEffect?: (signal: AbortSignal) => Promise<boolean>) =>
            input.clientTools!.run({ name: block.name, args: block.args, callId: block.callId }, abort.signal, beforeEffect);
          const ran = recovery
            ? await recovery.run({ ctx, call, signal: abort.signal, execute, notice })
            : { result: await execute(), tracked: false };
          if (!ran) {
            receipts.delete(key);
            return null;
          }
          receipt = { state: "ran", ...ran };
        } catch (error) {
          receipt = { state: "ran", result: localCallFailure(block.name, error instanceof Error ? error.message : String(error)) };
        }
        keepClientCallReceipt(receipts, key, receipt);
      }
      if (abort.signal.aborted)
        return {
          conversationId,
          turnId: targetTurnId,
          status: "aborted",
          error: "Streaming interrupted.",
          text: emittedText,
          messages: [],
        };
      // Cloud accepts the same result again, so a failed delivery is retried later, never the call.
      const deliver = (result: unknown) =>
        ctx.fetch(
          `${AI_API}/conversations/${encodeURIComponent(conversationId)}/turns/${encodeURIComponent(targetTurnId!)}/actions/${encodeURIComponent(block.callId)}`,
          jsonRequest("POST", { type: "tool_result", result }),
        );
      let response = await deliver(receipt.result);
      if (receipt.tracked && (response.status === 400 || response.status === 413)) {
        await notice(
          `${block.name}: Cloud rejected the local result (HTTP ${response.status}); sending a failed result. Check before repeating.`,
        );
        receipt.result = localCallFailure(
          block.name,
          "The local step may have run, but Cloud rejected its result. Check before repeating.",
        );
        await recovery
          ?.save(call, receipt.result)
          .catch((error: unknown) => notice(`Could not save the bounded local result: ${String(error)}`));
        response = await deliver(receipt.result);
      }
      if (response.status !== 404 && response.status !== 409) await ctx.readJson(response);
      if (receipt.tracked)
        await recovery?.remove(call).catch((error: unknown) => notice(`Could not remove the delivered local result: ${String(error)}`));
      keepClientCallReceipt(receipts, key, { state: "delivered" });
      return null;
    }
    if (block.status === "awaiting_client") {
      emitJsonLine({ type: "needs_attention", reason: "client_tool", callId: block.callId, name: block.name });
      return {
        conversationId,
        turnId: targetTurnId,
        status: "needs_attention",
        error: null,
        text: emittedText,
        messages: [],
        pending: { type: "client_tool", callId: block.callId, name: block.name },
      };
    }
    return null;
  };

  const handleEvent = async (event: AiStreamSseEvent): Promise<AssistantTurnStreamResult | null> => {
    if (event.type === "state") {
      title = event.conversation?.title ?? title;
      if (!targetTurnId) {
        targetTurnId = event.activeTurn?.turnId ?? null;
        if (!targetTurnId) {
          return { conversationId, turnId: null, status: "idle", error: null, text: "", messages: [] };
        }
      }
      if (event.activeTurn?.turnId === targetTurnId) {
        blocks.clear();
        for (const block of event.activeTurn.blocks) blocks.set(block.id, block);
        reconcileBlocks(event.activeTurn.blocks);
        for (const block of event.activeTurn.blocks) {
          if (block.kind === "tool") {
            const result = await handleToolBlock(block);
            if (result) return result;
          }
        }
      } else {
        const messages = event.messages.filter((message) => message.loopId === targetTurnId);
        if (messages.length > 0) {
          const latestTurnId = event.messages.findLast((message) => message.loopId)?.loopId;
          const failed = !event.activeTurn && latestTurnId === targetTurnId && event.conversation?.runStatus === "failed";
          const result = {
            conversationId,
            turnId: targetTurnId,
            status: failed ? "failed" : "completed",
            error: failed ? event.conversation.runError : null,
            text: assistantText(messages),
            messages,
          } satisfies AssistantTurnStreamResult;
          emitJsonLine({
            type: "turn_finished",
            status: result.status,
            error: result.error,
            text: rewriteText(result.text),
            messages: rewriteMessages(messages),
          });
          return result;
        }
      }
      return null;
    }

    if (event.type === "next_message" || event.turnId !== targetTurnId) return null;
    if (event.type === "turn_started") {
      if (event.blocks) {
        blocks.clear();
        for (const block of event.blocks) blocks.set(block.id, block);
        reconcileBlocks(event.blocks);
        for (const block of event.blocks) {
          if (block.kind === "tool") {
            const result = await handleToolBlock(block);
            if (result) return result;
          }
        }
      }
      emitJsonLine({ type: "turn_started", modelId: event.modelId, providerModel: event.providerModel });
      return null;
    }
    if (event.type === "block_delta") {
      const existing = blocks.get(event.blockId);
      const currentText = existing && (existing.kind === "text" || existing.kind === "thinking") ? existing.text : "";
      const block = { id: event.blockId, kind: event.blockKind, text: currentText + event.delta };
      blocks.set(event.blockId, block);
      const printed = event.blockKind === "text" ? ids.get(block.id) : undefined;
      // The common case continues the last printed block: append the delta without comparing the whole text again.
      if (printed && printed === printedBlocks.at(-1) && printed.text === currentText) {
        if (!event.delta) return null;
        printed.text = block.text;
        emittedText += event.delta;
        if (ctx.options.output === "text") writeText(event.delta);
        if (printed.id !== undefined) emitJsonText(printed, event.delta);
      } else if (event.blockKind === "text") emitLiveText(block.id, block.text);
      else {
        input.onThinkingDelta?.(event.delta);
        emitJsonLine({ type: "thinking_delta", blockId: event.blockId, delta: event.delta });
      }
      return null;
    }
    if (event.type === "block_set") {
      blocks.set(event.block.id, event.block);
      if (event.block.kind === "text") emitLiveText(event.block.id, event.block.text);
      if (event.block.kind !== "tool") return null;
      return handleToolBlock(event.block);
    }

    if (event.type === "block_remove") {
      blocks.delete(event.blockId);
      return null;
    }
    if (event.type === "message_saved") {
      emitJsonLine({ type: "usage", messageId: event.message.id, usage: event.message.usage });
      return null;
    }
    if (event.type === "provider_retry") {
      emitJsonLine({ type: "provider_retry" });
      if (ctx.options.output === "text") ctx.error("model: reconnecting");
      return null;
    }
    // Event types added by a newer server are not the end of the turn.
    if (event.type !== "turn_finished") return null;
    const messages = event.messages ?? [];
    const result = {
      conversationId,
      turnId: targetTurnId,
      status: event.status,
      error: event.error,
      text: assistantText(messages),
      messages,
    } satisfies AssistantTurnStreamResult;
    emitJsonLine({
      type: "turn_finished",
      status: result.status,
      error: result.error,
      text: rewriteText(result.text),
      messages: rewriteMessages(messages),
    });
    return result;
  };

  try {
    await input.clientTools?.recovery?.sweep(ctx, abort.signal).catch((error: unknown) => {
      if (!abort.signal.aborted) ctx.error(terminalSafeText(`Could not check old local results: ${String(error)}`));
    });
    while (!abort.signal.aborted) {
      // Reopen the event stream periodically to reconcile durable state when
      // a completion notification is lost. This never cancels the code host.
      const connection = AbortSignal.any([abort.signal, AbortSignal.timeout(60_000)]);
      let response: Response;
      try {
        response =
          initialResponse ??
          (await ctx.fetch(`${AI_API}/conversations/${encodeURIComponent(conversationId)}/stream`, {
            headers: { Accept: "text/event-stream" },
            signal: connection,
          }));
      } catch (error) {
        if (abort.signal.aborted) break;
        // Hosts predating the auth code also throw generic errors for transport/refresh failures.
        // ACP preserves the typed host error as the protocol error's cause.
        if (isCloudCliAuthRequired(error) || (error instanceof Error && isCloudCliAuthRequired(error.cause))) throw error;
        await Bun.sleep(reconnectDelayMs);
        reconnectDelayMs = Math.min(reconnectDelayMs * 2, 4_000);
        continue;
      }
      initialResponse = undefined;
      if (!response.ok || !response.body) await ctx.readJson(response);

      const events = parseAiSse(response, connection);
      try {
        while (!connection.aborted) {
          // Retry transport reads only. Never replay a failed approval or tool
          // result submission as if it were a dropped event connection.
          let next: IteratorResult<AiStreamSseEvent>;
          try {
            next = await events.next();
          } catch (error) {
            if (error instanceof SyntaxError) throw error;
            break;
          }
          if (next.done) break;
          const event = next.value;
          const result = await handleEvent(event);
          await untilDrainedOrStopped(input.drain?.(), abort.signal);
          if (result) {
            if (result.status !== "needs_attention") {
              abort.abort();
            }
            return finish(result);
          }
        }
      } finally {
        await events.return(undefined);
      }
      if (abort.signal.aborted) break;
      await Bun.sleep(reconnectDelayMs);
      reconnectDelayMs = Math.min(reconnectDelayMs * 2, 4_000);
    }
  } catch (error) {
    throw error;
  } finally {
    if (input.signal) input.signal.removeEventListener("abort", onExternalAbort);
    else process.removeListener("SIGINT", onInterrupt);
  }

  const status = "aborted" as const;
  const result = { conversationId, turnId: targetTurnId, status, error: "Streaming interrupted.", text: emittedText, messages: [] };
  if (isTerminalStatus(status))
    emitJsonLine({ type: "turn_finished", status, error: result.error, text: rewriteText(result.text), messages: [] });
  return finish(result);
};
