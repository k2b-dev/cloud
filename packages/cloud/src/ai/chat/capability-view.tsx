import { dates } from "@k2b/stdlib";
import { useLocale } from "@k2b/ui";
import { createMemo, type JSX, onCleanup, Show } from "solid-js";
import { type BlockChoiceState, BlockTree } from "../../blocks/BlockTree";
import { BlockFrameProvider } from "../../blocks/block-actions";
import { blockWords } from "../../blocks/messages";
import { viewForm } from "../../blocks/view-form";
import { beginAppAction } from "../../browser/app-actions";
import { answeredFormBlocks } from "../form-state";
import { cardToolBlocks, chartToolBlocks } from "../gustav-view-blocks";
import type { AiTurnBlock } from "../protocol";
import { useReaderTimeZone } from "./action-sentences";
import { capabilityView } from "./capability-result";
import { useAiChatActions } from "./message-actions";
import { displayToolName, isCardToolName, isChartToolName } from "./message-utils";

type ToolBlock = Extract<AiTurnBlock, { kind: "tool" }>;

/**
 * Gustav as the origin of his own visuals: the same head an app's result has, with his tile in the AI colour, the kind
 * of view and the values he drew behind "Data".
 */
export const gustavOrigin = (block: ToolBlock, locale: string, title?: string) => ({
  // The head names the kind of view, as an app's head does; the chart's own title stands in its island.
  origin: {
    name: "Gustav",
    icon: "ti ti-moustache",
    accent: "var(--k2b-ai-accent)",
    title: title ?? displayToolName(block.name, locale),
  },
  data: block.args,
});

/**
 * Gustav's chart or key figure as a block with its view: the view the server stored with the result, or, while the
 * call still runs, the same translation of its arguments, so the island stands from the first frame and nothing moves
 * when the call ends. An older stored result without a view returns `undefined` and keeps the tool's own drawing.
 */
export const gustavViewBlock = (block: ToolBlock): ToolBlock | undefined => {
  if (block.isError) return undefined;
  if (block.status === "completed") return block.view ? block : undefined;
  if (block.status !== "running" || block.args === undefined) return undefined;
  const view = isChartToolName(block.name) ? chartToolBlocks(block.args) : isCardToolName(block.name) ? cardToolBlocks(block.args) : null;
  return view ? { ...block, status: "completed", view } : undefined;
};

/** Whether a view of Gustav's holds only key figures, such as a chart call of plain `stat` charts: its head says so. */
export const isKeyFigureView = (view: ToolBlock["view"]): boolean =>
  (view?.blocks.length ?? 0) > 0 &&
  (view?.blocks ?? []).every(
    (block) => block.kind === "Stats" || (block.kind === "Section" && block.children.every((child) => child.kind === "Stats")),
  );

/** Consecutive key figures as one row: one bound view with their figures, at most six to a row as the tiles allow. */
export const keyFigureGroup = (blocks: readonly ToolBlock[]): ToolBlock => {
  const items = blocks.flatMap((block) => (block.view?.blocks ?? []).flatMap((entry) => (entry.kind === "Stats" ? entry.items : [])));
  const rows = Array.from({ length: Math.ceil(items.length / 6) }, (_, index) => items.slice(index * 6, index * 6 + 6));
  return { ...blocks[0]!, view: { version: 1, blocks: rows.map((row) => ({ kind: "Stats" as const, items: row })) } };
};

/**
 * The frame of every view in the conversation: Cloud's origin line "App · Title · As of", "Open large" and "Data",
 * then the view without a hull. A capability result and Gustav's own views use it alike.
 */
export function ViewFrame(props: {
  origin: { name?: string; icon: string; accent?: string };
  title: string;
  /** When the view was made, read as day and minute in the reader's time zone. */
  at?: string;
  /** The data behind the view: "Raw data" in the Lightbox. */
  data: unknown;
  children: JSX.Element;
}): JSX.Element {
  const locale = useLocale();
  const timeZone = useReaderTimeZone();
  const words = () => blockWords(locale());
  // The same on the server and in the browser.
  const asOf = () => {
    const at = props.at ? new Date(props.at) : undefined;
    if (!at || Number.isNaN(at.getTime())) return undefined;
    const time = new Intl.DateTimeFormat(locale(), {
      day: "2-digit",
      month: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      timeZone,
    }).format(at);
    return words().asOf({ time });
  };
  // No origin line above the view (Feinschliff v3, section 5): each block carries Copy and Maximize itself, and the
  // Lightbox names who made it, its kind and when.
  return (
    <section class="cloud-capability-view" aria-label={props.title}>
      <BlockFrameProvider
        value={{
          get origin() {
            return props.origin.name ?? props.title;
          },
          get asOf() {
            return asOf();
          },
          get data() {
            return props.data;
          },
        }}
      >
        {props.children}
      </BlockFrameProvider>
    </section>
  );
}

/**
 * A capability result as the person sees it: the app's blocks in the flow of the conversation, without a hull. Its
 * frame tells each block who made it, when and on which data, for Copy, Maximize and the Lightbox.
 */
export function CapabilityViewBlock(props: {
  block: ToolBlock;
  turnId: string;
  /** The response that produced the result still runs: an open choice waits until it ends. */
  live: boolean;
  /** Who shows it when no app does, such as Gustav for his own charts; the title names the view. */
  origin?: { name: string; icon: string; accent?: string; title: string };
  /** What "Data" shows instead of the result, such as the values Gustav drew. */
  data?: unknown;
}): JSX.Element {
  const locale = useLocale();
  const timeZone = useReaderTimeZone();
  const actions = useAiChatActions();
  const app = () =>
    props.origin
      ? { appName: props.origin.name, appIcon: props.origin.icon, appAccent: props.origin.accent, title: props.origin.title }
      : props.block.presentation;
  const title = () => app()?.title ?? displayToolName(props.block.name, locale());
  // Cloud keeps the state of the view's choice: answered and superseded stay read-only after a reload too.
  const choice = createMemo((): BlockChoiceState | undefined => {
    const stored = props.block.choice;
    if (!stored) return undefined;
    const submit = actions.onChoice;
    return {
      state: stored.state === "open" && (props.live || !submit) ? "busy" : stored.state,
      chosen: stored.chosen,
      answeredAt: stored.answeredAt ? dates.formatTime(stored.answeredAt, { locale: locale(), timeZone }) : undefined,
      submit: submit ? (blockId, ids) => submit({ turnId: props.turnId, toolCallId: props.block.callId }, blockId, ids) : undefined,
    };
  });
  let finishEditing: (() => void) | undefined;
  const onEditing = (editing: boolean) => {
    if (editing && !finishEditing) finishEditing = beginAppAction();
    if (!editing) {
      finishEditing?.();
      finishEditing = undefined;
    }
  };
  onCleanup(() => onEditing(false));
  const form = createMemo(() => {
    const stored = props.block.form;
    const submit = actions.onForm;
    const issued = props.block.view && viewForm(props.block.view.blocks);
    if (!stored || !issued || !submit) return undefined;
    return {
      state: stored.state,
      onEditing,
      submit: (values: import("../../blocks/forms").FormValues) =>
        submit({ turnId: props.turnId, toolCallId: props.block.callId }, issued.id, values),
    };
  });
  return (
    <Show when={capabilityView(props.block)}>
      {(view) => (
        <ViewFrame
          origin={{ name: app()?.appName, icon: app()?.appIcon ?? "ti ti-apps", accent: app()?.appAccent }}
          title={title()}
          at={props.block.at}
          data={props.data ?? props.block.result}
        >
          <BlockTree
            blocks={answeredFormBlocks(view().blocks, props.block.form)}
            host="result"
            locale={locale()}
            timeZone={timeZone}
            choice={choice()}
            form={form()}
          />
        </ViewFrame>
      )}
    </Show>
  );
}
