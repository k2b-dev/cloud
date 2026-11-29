import { ButtonLink, Chat, isStructuredDataValue, StructuredDataPreview, useLocale } from "@k2b/ui";
import { createSignal, createUniqueId, For, type JSX, Match, Show, Switch, untrack } from "solid-js";
import { CloudChartBlock } from "#chat-charts";
import { FeatCodeMark } from "../../code/FeatCodeMark";
import { markdown } from "../../shared";
import type { AiTurnBlock } from "../protocol";
import { toolOutcome, toolSubject, useReaderTimeZone } from "./action-sentences";
import { hasSpecializedBuiltinToolView, SpecializedBuiltinToolBlock } from "./builtin-tools";
import { hasCapabilityView } from "./capability-result";
import { CapabilityViewBlock, gustavOrigin, gustavViewBlock, isKeyFigureView } from "./capability-view";
import { CodeRunStepBody, isCodeRunStep } from "./code-run-step";
import { isCodeStepResult } from "./code-step-words";
import { CodeStepBody, CodeStepResult, hasCodeStepView } from "./code-steps";
import { PresentToolBlock } from "./file-tools";
import { useAiChatActions } from "./message-actions";
import {
  aiToolIcon,
  capabilityErrorDescription,
  codeCheckOutcome,
  displayToolName,
  fetchFileErrorPresentation,
  formatToolDetailText,
  isCardToolName,
  isChartToolName,
  isFeatCodeTool,
  isGustavViewTool,
  isRecord,
  isSurveyToolName,
  isTextEditorToolName,
  memoryToolPresentation,
  viewedChatImage,
} from "./message-utils";
import { aiChatMessages } from "./messages";
import { AssistantMarkdownBlock } from "./primitives";
import { ToolActionView } from "./tool-action";
import { AiToolActivity } from "./tool-disclosure";
import { isFailedTool } from "./tool-groups";
import type { AiTurnActionState } from "./turn-layout";
import { submittedCodeVersion } from "./turn-layout";
import { CloudCardBlock, CloudSurveyBlock, CloudSurveyResultBlock, CloudTextEditorBlock, CloudTextEditorResultBlock } from "./visual-tools";
import { FetchFileToolBlock, WebExtractToolBlock, WebSearchToolBlock, WebsiteReceipts, websiteReceipts } from "./web-tools";

/** feat/code tools draw the feat/code sign in the row's colour; an app's own icon still wins. */
const featCodeLeading = (name: string, appIcon?: string | null): JSX.Element | undefined =>
  !appIcon && isFeatCodeTool(name) ? <FeatCodeMark variant="glyph" tone="current" decorative /> : undefined;

type ToolBlock = Extract<AiTurnBlock, { kind: "tool" }>;

// All state branches below live in reactive JSX (Show/Switch), never in the
// component body: blocks are born empty/running and mutate in place while the
// turn streams, so every branch must re-evaluate when the store updates.

function ThinkingBlockView(props: { text: string; streaming?: boolean }) {
  const locale = useLocale();
  const t = () => aiChatMessages(locale());
  return (
    <Show
      when={props.text.trim()}
      fallback={
        <Show when={props.streaming}>
          <Chat.Activity label={t().thinking} icon="ti ti-sparkles" tone="ai" busy />
        </Show>
      }
    >
      <Chat.Activity label={t().showReasoning} icon="ti ti-sparkles" tone="ai" bodyInset={false}>
        <pre class="max-h-52 w-full min-w-0 overflow-auto whitespace-pre-wrap rounded-md not-dark:bg-zinc-100/70 p-2 text-[11px] leading-5 text-secondary [box-shadow:var(--ui-control-recess)] dark:bg-zinc-950/70">
          {props.text}
        </pre>
      </Chat.Activity>
    </Show>
  );
}

export function CompactionBlockView(props: { block: Extract<AiTurnBlock, { kind: "compaction" }> }) {
  const locale = useLocale();
  const t = () => aiChatMessages(locale());
  const status = () => props.block.status;
  const description = () => {
    if (status() === "completed") return t().compacted;
    if (status() === "skipped") return t().compactionSkipped;
    if (status() === "failed") return t().compactionFailed;
    return t().compacting;
  };

  return (
    <Show when={status() !== "running"} fallback={<Chat.Activity label={t().compacting} icon="ti ti-brain" tone="ai" busy />}>
      <Chat.Activity
        label={t().showCompaction}
        description={description()}
        icon="ti ti-brain"
        tone={status() === "failed" ? "danger" : "ai"}
        bodyInset={false}
      >
        <div class="w-full min-w-0 rounded-md not-dark:bg-zinc-100/70 p-2 text-[11px] leading-5 text-secondary [box-shadow:var(--ui-control-recess)] dark:bg-zinc-950/70">
          <Show when={props.block.result} fallback={<p>{t().compactionSummary}</p>}>
            {(compactResult) => (
              <dl class="grid grid-cols-2 gap-2">
                <div class="rounded-md not-dark:bg-white/65 px-2 py-1 dark:bg-white/5">
                  <dt class="uppercase tracking-wide text-dimmed">{t().before}</dt>
                  <dd class="font-medium text-primary">{compactResult().entriesBefore.toLocaleString(locale())}</dd>
                </div>
                <div class="rounded-md not-dark:bg-white/65 px-2 py-1 dark:bg-white/5">
                  <dt class="uppercase tracking-wide text-dimmed">{t().after}</dt>
                  <dd class="font-medium text-primary">{compactResult().entriesAfter.toLocaleString(locale())}</dd>
                </div>
              </dl>
            )}
          </Show>
        </div>
      </Chat.Activity>
    </Show>
  );
}

function ToolTextDetail(props: { children: JSX.Element }) {
  return (
    <pre class="max-h-52 w-full min-w-0 overflow-auto whitespace-pre-wrap rounded-md not-dark:bg-zinc-100 p-2 text-[11px] leading-4 text-primary [box-shadow:var(--ui-control-recess)] dark:bg-zinc-950/70">
      {props.children}
    </pre>
  );
}

function ToolDetail(props: { title: string; toolName: string; value: unknown }) {
  const structured = () =>
    props.toolName !== "web_search" &&
    props.toolName !== "web_extract" &&
    typeof props.value !== "string" &&
    isStructuredDataValue(props.value)
      ? { data: props.value }
      : null;

  return (
    <div class="min-w-0">
      <p class="mb-1 text-[10px] font-medium uppercase tracking-wide text-dimmed">{props.title}</p>
      <Show when={structured()} fallback={<ToolTextDetail>{formatToolDetailText(props.toolName, props.value)}</ToolTextDetail>}>
        {(value) => <StructuredDataPreview data={value().data} maxRows={8} class="w-full" />}
      </Show>
    </div>
  );
}

function ToolResultDisclosure(props: {
  blockId: string;
  name: string;
  toolName: string;
  args?: unknown;
  result: unknown;
  isError: boolean;
  icon?: string;
  leading?: JSX.Element;
  accent?: string;
  labelOnError?: string;
  errorLabel?: string;
  errorDescription?: string;
}) {
  const locale = useLocale();
  const t = () => aiChatMessages(locale());
  return (
    <AiToolActivity
      blockId={props.blockId}
      icon={props.icon ?? (props.isError ? "ti ti-alert-circle" : aiToolIcon(props.toolName))}
      leading={props.leading}
      label={props.isError ? (props.errorLabel ?? t().toolFailed({ title: props.labelOnError ?? props.name })) : props.name}
      description={props.isError ? props.errorDescription : undefined}
      tone={props.isError ? "danger" : "neutral"}
      accent={props.accent}
      defaultOpen={props.isError}
      bodyInset={false}
    >
      <div class="flex w-full min-w-0 flex-col gap-2">
        <Show when={props.args !== undefined}>
          <ToolDetail title={t().input} toolName={props.toolName} value={props.args} />
        </Show>
        <ToolDetail title={t().response} toolName={props.toolName} value={props.result} />
      </div>
    </AiToolActivity>
  );
}

function CapabilityToolView(props: { block: ToolBlock }) {
  const locale = useLocale();
  const t = () => aiChatMessages(locale());
  const presentation = () => props.block.presentation!;
  const label = () => presentation().title;
  const result = () => (isRecord(props.block.result) ? props.block.result : null);
  const summary = () => {
    const value = result()?.summary;
    if (typeof value !== "string") return "";
    const trimmed = value.trim();
    return trimmed.length <= 500 ? trimmed : "";
  };
  const links = () => {
    const value = result()?.links;
    return Array.isArray(value)
      ? value.filter((link) => isRecord(link) && typeof link.href === "string" && /^\/(?![\\/])[^\\\u0000-\u001f\u007f]*$/.test(link.href))
      : [];
  };
  const hasReadableResult = () => !props.block.isError && Boolean(summary());
  return (
    <>
      <Show
        when={props.block.status !== "running"}
        fallback={
          <Chat.Activity
            icon={aiToolIcon(props.block.name, presentation().appIcon)}
            leading={featCodeLeading(props.block.name, presentation().appIcon)}
            label={label()}
            tone="ai"
            accent={presentation().appAccent}
            busy
          />
        }
      >
        <Show
          when={!props.block.isError}
          fallback={
            <Chat.Activity
              icon={aiToolIcon(props.block.name, presentation().appIcon)}
              leading={featCodeLeading(props.block.name, presentation().appIcon)}
              label={t().toolFailed({ title: label() })}
              description={capabilityErrorDescription(props.block.result) || t().actionNotCompleted}
              tone="danger"
              accent={presentation().appAccent}
            />
          }
        >
          <Show
            when={hasReadableResult()}
            fallback={
              <ToolResultDisclosure
                blockId={props.block.id}
                name={label()}
                labelOnError={label()}
                icon={aiToolIcon(props.block.name, presentation().appIcon)}
                leading={featCodeLeading(props.block.name, presentation().appIcon)}
                accent={presentation().appAccent}
                toolName={props.block.name}
                args={props.block.args}
                result={props.block.result}
                isError={Boolean(props.block.isError)}
              />
            }
          >
            <Chat.Activity
              icon={aiToolIcon(props.block.name, presentation().appIcon)}
              leading={featCodeLeading(props.block.name, presentation().appIcon)}
              label={summary()}
              accent={presentation().appAccent}
              trailing={
                links().length > 0 ? (
                  <span class="flex min-w-0 flex-wrap items-center justify-end gap-1">
                    <For each={links()}>
                      {(link) => (
                        <ButtonLink
                          class="ai-chat-result-link"
                          href={String(link.href)}
                          target="_blank"
                          rel="noopener noreferrer"
                          size="xs"
                          variant="ghost"
                        >
                          {typeof link.title === "string"
                            ? link.title
                            : link.rel === "edit"
                              ? t().edit
                              : link.rel === "download"
                                ? t().download
                                : t().open}
                        </ButtonLink>
                      )}
                    </For>
                  </span>
                ) : undefined
              }
            />
          </Show>
        </Show>
      </Show>
    </>
  );
}

export function SurveyToolView(props: { turnId: string; block: ToolBlock; active?: boolean }) {
  const actions = useAiChatActions();
  const locale = useLocale();
  const request = () => ({ turnId: props.turnId, callId: props.block.callId, name: props.block.name });
  const submit = actions.onFrontendToolResult;
  const submittedResult = () =>
    props.block.status === "completed" && isRecord(props.block.result) && props.block.result.submitted === true ? props.block.result : null;
  return (
    <Switch fallback={<CloudSurveyBlock args={props.block.args} disabled />}>
      <Match when={submittedResult()}>
        {(result) => (
          // biome-ignore lint/a11y/useValidAriaRole: Chat.Message uses a conversation role, not an ARIA role.
          <Chat.Message role="user">
            <CloudSurveyResultBlock args={props.block.args} result={result()} />
          </Chat.Message>
        )}
      </Match>
      {/* The turn ended without an answer: the question can never be answered here again, so its choices are gone and
          one sentence says so. Why the turn ended stands in its notice below. */}
      <Match when={!props.active}>
        <CloudSurveyBlock args={props.block.args} unanswered />
      </Match>
      <Match when={props.block.status === "awaiting_client"}>
        <CloudSurveyBlock
          args={props.block.args}
          disabled={!submit || actions.actionDisabled?.()}
          disabledLabel={actions.actionDisabled?.() ? aiChatMessages(locale()).stoppingResponse : undefined}
          onSubmit={submit ? (result) => submit(request(), result) : undefined}
        />
      </Match>
    </Switch>
  );
}

export function TextEditorToolView(props: { turnId: string; block: ToolBlock; active?: boolean }) {
  const actions = useAiChatActions();
  const locale = useLocale();
  const t = () => aiChatMessages(locale());
  const request = () => ({ turnId: props.turnId, callId: props.block.callId, name: props.block.name });
  const submit = actions.onFrontendToolResult;
  const completedResult = () =>
    props.block.status === "completed" &&
    isRecord(props.block.result) &&
    ((props.block.result.submitted === true && typeof props.block.result.content === "string") ||
      (props.block.result.submitted === false && typeof props.block.result.feedback === "string"))
      ? props.block.result
      : null;
  return (
    <Switch
      fallback={
        <ToolResultDisclosure
          blockId={props.block.id}
          name={t().textEditor}
          toolName={props.block.name}
          args={props.block.args}
          result={props.block.result}
          isError={Boolean(props.block.isError)}
        />
      }
    >
      <Match when={props.block.status === "running"}>
        <Chat.Activity label={t().preparingTextEditor} icon="ti ti-edit" tone="ai" busy />
      </Match>
      <Match when={props.block.status === "awaiting_client"}>
        <CloudTextEditorBlock
          args={props.block.args}
          disabled={!submit || actions.actionDisabled?.()}
          disabledLabel={actions.actionDisabled?.() ? t().stoppingResponse : undefined}
          onSubmit={submit ? (result) => submit(request(), result) : undefined}
        />
      </Match>
      <Match when={completedResult()}>
        {(result) => (
          <CloudTextEditorResultBlock blockId={props.block.id} args={props.block.args} result={result()} continuing={props.active} />
        )}
      </Match>
    </Switch>
  );
}

function MemoryToolView(props: { block: ToolBlock }) {
  const locale = useLocale();
  const t = () => aiChatMessages(locale());
  const presentation = () => memoryToolPresentation(props.block.args, props.block.result, locale());
  return (
    <Show when={props.block.status !== "running"} fallback={<Chat.Activity label={t().usingMemory} icon="ti ti-brain" tone="ai" busy />}>
      <Show
        when={presentation()}
        fallback={
          <ToolResultDisclosure
            blockId={props.block.id}
            name={t().memory}
            toolName={props.block.name}
            args={props.block.args}
            result={props.block.result}
            isError={Boolean(props.block.isError)}
          />
        }
      >
        {(item) => (
          <Chat.Activity
            icon={`ti ${item().failed ? "ti-alert-circle" : "ti-brain"}`}
            label={item().label}
            description={item().description}
            tone={item().failed ? "danger" : "ai"}
          />
        )}
      </Show>
    </Show>
  );
}

function ToolBlockView(props: { turnId: string; block: ToolBlock; active?: boolean }) {
  const actions = useAiChatActions();
  const locale = useLocale();
  const status = () => props.block.status;
  // The same states as place 4 of a turn: open, then running, done, rejected, failed, or not run.
  const actionState = (): AiTurnActionState | "open" | undefined => {
    if (status() === "awaiting_approval") return "open";
    if (status() === "rejected") return "rejected";
    const action = props.block.presentation?.kind === "capability" && props.block.presentation.capabilityKind === "action";
    if (!action) return undefined;
    if (status() === "running" || status() === "awaiting_client") return props.active === false ? "not_run" : "running";
    return isFailedTool(props.block) ? "failed" : "done";
  };
  const fetchError = () =>
    props.block.name === "fetch_file" && props.block.isError ? fetchFileErrorPresentation(props.block.result, locale()) : undefined;
  return (
    <>
      <Switch
        fallback={
          <ToolResultDisclosure
            blockId={props.block.id}
            name={displayToolName(props.block.name, locale())}
            toolName={props.block.name}
            args={props.block.args}
            result={props.block.result}
            isError={isFailedTool(props.block)}
            leading={isFailedTool(props.block) ? undefined : featCodeLeading(props.block.name, props.block.presentation?.appIcon)}
            errorLabel={fetchError()?.label}
            errorDescription={fetchError()?.description}
          />
        }
      >
        {/* A question, and every outcome of an app Action, is one card v4 element. */}
        <Match when={actionState()}>{(state) => <ToolActionView block={props.block} turnId={props.turnId} state={state()} />}</Match>
        <Match when={isCodeRunStep(props.block.name)}>
          <Chat.Activity label={displayToolName(props.block.name, locale())} icon={aiToolIcon(props.block.name)}>
            <CodeRunStepBody block={props.block} />
          </Chat.Activity>
        </Match>
        <Match when={props.block.presentation?.kind === "capability"}>
          <CapabilityToolView block={props.block} />
        </Match>
        <Match
          when={actions.renderCodePresentation && props.block.name === "code_present" && status() === "completed" && !props.block.isError}
        >
          {untrack(() => actions.renderCodePresentation?.(() => props.block.result))}
        </Match>
        <Match when={props.block.name === "present" && !props.block.isError}>
          <PresentToolBlock block={props.block} turnId={props.turnId} live={props.active ?? false} />
        </Match>
        <Match when={props.block.name === "web_search" && !props.block.isError}>
          <WebSearchToolBlock block={props.block} />
        </Match>
        <Match when={props.block.name === "web_extract" && !props.block.isError}>
          <WebExtractToolBlock block={props.block} />
        </Match>
        <Match when={props.block.name === "fetch_file" && !props.block.isError}>
          <FetchFileToolBlock block={props.block} />
        </Match>
        {/* A lasting Code step says in words what it did; its input and output stay with the model and `cld`. */}
        <Match when={hasCodeStepView(props.block.name) && status() !== "running" && status() !== "awaiting_client"}>
          <Chat.Activity
            label={displayToolName(props.block.name, locale())}
            icon={aiToolIcon(props.block.name)}
            leading={isFailedTool(props.block) ? undefined : featCodeLeading(props.block.name, props.block.presentation?.appIcon)}
            tone={isFailedTool(props.block) ? "danger" : undefined}
          >
            <CodeStepBody block={props.block} />
          </Chat.Activity>
          <Show when={isCodeStepResult(props.block)}>
            <CodeStepResult block={props.block} />
          </Show>
        </Match>
        <Match when={props.block.name === "memory"}>
          <MemoryToolView block={props.block} />
        </Match>
        <Match
          when={hasSpecializedBuiltinToolView(props.block.name, props.block.result) && status() === "completed" && !props.block.isError}
        >
          <SpecializedBuiltinToolBlock block={props.block} />
        </Match>
        {/* Gustav's key figure and chart stand under Cloud's head as the same blocks an app's result uses, from the first
            frame; older stored ones without a view keep their own drawing. */}
        <Match when={isCardToolName(props.block.name) && gustavViewBlock(props.block)}>
          {(shown) => (
            <CapabilityViewBlock
              block={shown()}
              turnId={props.turnId}
              live={props.active ?? false}
              {...gustavOrigin(props.block, locale(), aiChatMessages(locale()).keyFigures)}
            />
          )}
        </Match>
        <Match when={isCardToolName(props.block.name) && !props.block.isError}>
          <CloudCardBlock args={props.block.args} />
        </Match>
        <Match when={isChartToolName(props.block.name) && gustavViewBlock(props.block)}>
          {(shown) => (
            <CapabilityViewBlock
              block={shown()}
              turnId={props.turnId}
              live={props.active ?? false}
              {...gustavOrigin(props.block, locale(), isKeyFigureView(shown().view) ? aiChatMessages(locale()).keyFigures : undefined)}
            />
          )}
        </Match>
        <Match when={isChartToolName(props.block.name) && !props.block.isError}>
          <CloudChartBlock args={props.block.args} completed={status() === "completed"} />
        </Match>
        <Match when={props.block.name === "show" && hasCapabilityView(props.block)}>
          <CapabilityViewBlock
            block={props.block}
            turnId={props.turnId}
            live={props.active ?? false}
            {...gustavOrigin(props.block, locale())}
          />
        </Match>
        <Match when={isSurveyToolName(props.block.name) && !props.block.isError}>
          <SurveyToolView turnId={props.turnId} block={props.block} active={props.active} />
        </Match>
        <Match when={isTextEditorToolName(props.block.name)}>
          <TextEditorToolView turnId={props.turnId} block={props.block} active={props.active} />
        </Match>
        <Match when={status() === "running" || status() === "awaiting_client"}>
          <Chat.Activity
            label={displayToolName(props.block.name, locale())}
            icon={aiToolIcon(props.block.name)}
            leading={featCodeLeading(props.block.name)}
            busy
          />
        </Match>
      </Switch>
      <Show when={websiteReceipts(props.block).length > 0}>
        <WebsiteReceipts block={props.block} />
      </Show>
      <Show when={hasCapabilityView(props.block) && !isGustavViewTool(props.block.name)}>
        <CapabilityViewBlock block={props.block} turnId={props.turnId} live={props.active ?? false} />
      </Show>
    </>
  );
}

/** Render one unified turn block. Shared by persisted assistant groups and the live turn. */
export function AiTurnBlockView(props: { block: AiTurnBlock; turnId: string; streaming?: boolean; active?: boolean }) {
  const locale = useLocale();
  // The id/kind remain stable while the immutable block value changes during a turn.
  return (
    <Switch>
      <Match when={props.block.kind === "text" && props.block}>
        {(block) => <AssistantMarkdownBlock html={markdown.renderSync(block().text, { locale: locale() })} />}
      </Match>
      <Match when={props.block.kind === "thinking" && props.block}>
        {(block) => <ThinkingBlockView text={block().text} streaming={props.streaming} />}
      </Match>
      <Match when={props.block.kind === "steer_applied"}>
        <Chat.Activity label={aiChatMessages(locale()).conversationSteered} icon="ti ti-route" tone="ai" />
      </Match>
      <Match when={props.block.kind === "tool" && props.block}>
        {(block) => <ToolBlockView turnId={props.turnId} block={block()} active={props.active} />}
      </Match>
      <Match when={props.block.kind === "compaction" && props.block}>{(block) => <CompactionBlockView block={block()} />}</Match>
    </Switch>
  );
}

/** An alt text is a short description: the first line of the image description, clipped at a word. */
const altText = (description: string): string => {
  const line =
    description
      .split("\n")
      .find((entry) => entry.trim())
      ?.trim() ?? "";
  if (line.length <= 240) return line;
  const clipped = line.slice(0, 240);
  return `${clipped.slice(0, Math.max(clipped.lastIndexOf(" "), 160))}…`;
};

/**
 * The image a view_image step looked at, as a small fixed-size thumbnail: it loads lazily through the chat's own file
 * route, so it shows only what the viewer may read, and it keeps its box while it loads or fails. A host that opens
 * chat files shows it larger on click; the button is named for that action and described by the image's alt text.
 */
function StepImage(props: { path: string; src: string; description: string }) {
  const actions = useAiChatActions();
  const locale = useLocale();
  const imageId = createUniqueId();
  const [failed, setFailed] = createSignal(false);
  const name = () => props.path.slice(props.path.lastIndexOf("/") + 1) || props.path;
  const alt = () => altText(props.description);
  const image = () => (
    <Show when={!failed()} fallback={<i class="ti ti-photo-off text-lg text-dimmed" aria-hidden="true" />}>
      <img id={imageId} src={props.src} alt={alt() || name()} loading="lazy" decoding="async" onError={() => setFailed(true)} />
    </Show>
  );
  return (
    <Show when={actions.onOpenFile} fallback={<div class="ai-step-image">{image()}</div>}>
      {(open) => (
        <button
          type="button"
          class="ai-step-image focus-ui"
          aria-label={aiChatMessages(locale()).openImage({ name: name() })}
          aria-describedby={!failed() && alt() ? imageId : undefined}
          onClick={() => open()(props.path)}
        >
          {image()}
        </button>
      )}
    </Show>
  );
}

/**
 * One step in the expanded work list: its title, target, state, and outcome, with input and output on demand. An app
 * check names its outcome in words and with its own icon, so a passed and a failed check differ without colour.
 */
export function CompactToolRow(props: { block: ToolBlock; busy?: boolean }) {
  const locale = useLocale();
  const timeZone = useReaderTimeZone();
  const t = () => aiChatMessages(locale());
  const args = () => (isRecord(props.block.args) ? props.block.args : {});
  /**
   * A call that acts on something reads as its sentence, which already names what it acts on: what it will do while
   * it runs or waits, what it did once done, and what did not happen when it was rejected.
   */
  const sentence = () => {
    const status = props.block.status;
    const outcome =
      status === "completed" && !props.block.isError
        ? toolOutcome(props.block, "done", locale(), timeZone)
        : status === "rejected"
          ? toolOutcome(props.block, "rejected", locale(), timeZone)
          : null;
    return outcome ?? toolSubject(props.block, locale(), timeZone);
  };
  // A lasting Code step names no file: the person does not read the source.
  const detail = () =>
    sentence() || hasCodeStepView(props.block.name) || isCodeRunStep(props.block.name)
      ? undefined
      : [args().path, args().name, args().query, args().title].find((value) => typeof value === "string");
  const waiting = () => props.block.status === "awaiting_client" || props.block.status === "awaiting_approval";
  const state = () =>
    waiting() ? t().stepWaiting : props.block.status === "rejected" ? t().stepRejected : isFailedTool(props.block) ? t().stepFailed : "";
  const finished = () => props.block.status === "completed" && !props.block.isError;
  const check = () => (finished() ? codeCheckOutcome(props.block.name, props.block.result) : null);
  const submitted = () => {
    const version = submittedCodeVersion(props.block);
    return version ? t().codeSubmittedVersion({ number: version.number }) : undefined;
  };
  const outcome = () => {
    const value = check();
    if (!value) return "";
    return value.passed ? t().checkPassed : value.errors > 0 ? t().checkFindings({ count: value.errors }) : t().checkNotPassed;
  };
  const actions = useAiChatActions();
  /** Only a host that resolves chat file URLs shows the image; without one there is no preview, not an empty box. */
  const image = () => {
    const viewed = finished() ? viewedChatImage(props.block.name, props.block.result) : null;
    const src = viewed ? actions.fileUrl?.(viewed.path) : null;
    return viewed && src ? { ...viewed, src } : null;
  };
  // Every failed step shows the error sign in danger tone in the same icon slot; the row stays folded and quiet.
  const failed = () => !waiting() && props.block.status !== "rejected" && isFailedTool(props.block);
  const icon = () => {
    if (waiting()) return "ti ti-clock";
    if (failed()) return "ti ti-alert-circle";
    const value = check();
    if (value) return value.passed ? "ti ti-circle-check" : "ti ti-alert-triangle";
    return aiToolIcon(props.block.name, props.block.presentation?.appIcon);
  };
  return (
    <>
      <AiToolActivity
        blockId={props.block.id}
        label={sentence() ?? props.block.presentation?.title ?? submitted() ?? displayToolName(props.block.name, locale())}
        description={[
          props.block.status === "running" ? (props.block.progress ?? "") : "",
          typeof detail() === "string" ? String(detail()) : "",
          state(),
          outcome(),
        ]
          .filter(Boolean)
          .join(" · ")}
        icon={icon()}
        leading={waiting() || check() || failed() ? undefined : featCodeLeading(props.block.name, props.block.presentation?.appIcon)}
        tone={failed() ? "danger" : "neutral"}
        busy={props.busy && props.block.status === "running"}
        bodyInset={false}
        renderBody={() => {
          const inputOutput = () => (
            <div
              class="max-h-72 overflow-auto overscroll-contain rounded-md not-dark:bg-zinc-100 p-3 dark:bg-zinc-950"
              tabIndex={0}
              role="region"
              aria-label={t().toolInputOutput}
            >
              <ToolDetail title={t().input} toolName={props.block.name} value={props.block.args} />
              <ToolDetail title={t().output} toolName={props.block.name} value={props.block.result} />
            </div>
          );
          return (
            <div class="flex min-w-0 flex-col gap-2">
              {/* Lasting Code steps say what they did in words; their input and output stay with the model and `cld`. */}
              <Switch fallback={inputOutput()}>
                <Match when={isCodeRunStep(props.block.name)}>
                  <CodeRunStepBody block={props.block} />
                </Match>
                <Match when={hasCodeStepView(props.block.name)}>
                  <CodeStepBody block={props.block} />
                </Match>
              </Switch>
              {/* Below the input and output, so an image that arrives in an open step grows in like its output and moves nothing above. */}
              <Show when={image()}>
                {(viewed) => <StepImage path={viewed().path} src={viewed().src} description={viewed().description} />}
              </Show>
            </div>
          );
        }}
      />
      {/* Each request a website approval let through is a step of its own, with its full URL. */}
      <Show when={websiteReceipts(props.block).length > 0}>
        <WebsiteReceipts block={props.block} />
      </Show>
    </>
  );
}
