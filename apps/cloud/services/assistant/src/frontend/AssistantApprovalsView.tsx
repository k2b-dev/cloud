import type { AiOpenQuestion, AiOpenQuestions } from "@k2b/cloud/ai";
import { importOnDemand } from "@k2b/cloud/browser/reload";
import type { ApprovalPage } from "@k2b/cloud/contracts/approvals";
import { type Accessor, createMemo, createSignal, getOwner, onCleanup, onMount, runWithOwner, untrack } from "solid-js";
import type { WaitingAutomation } from "../waiting-automations";
import type { WaitingQuestionsController, WaitingQuestionsPagingState } from "../waiting-questions-page";
import { sameWaitingQuestion } from "./waiting-questions";

/** Kinds of the person's open questions that are versions of their own Code, such as "Switch on version 2". */
const VERSION_KINDS: ReadonlySet<AiOpenQuestion["kind"]> = new Set(["code_activate", "code_changes", "code_expired"]);

/**
 * Waiting for you: the same things as the "Waiting for you" row above the field and its count, by kind. Approvals each
 * with the shared approval card and the chat it came from; versions of the person's own Code, each leading to its card
 * in the chat; then automations that need the person. Versions come from the row's own list, so page, row and count
 * show the same entries and change together. The server seeds every list; without a seed, approvals and automations
 * load when the page opens. Nothing on this page decides anything by itself.
 */
export type AssistantApprovalsViewProps = {
  /** The server's first page; null when it could not be read. */
  initial?: ApprovalPage | null;
  /** The person's open questions as the row above the field shows them (`waitingQuestionsView`). */
  questions: Accessor<readonly AiOpenQuestion[]>;
  /** The shared SSR snapshot, including its continuation beyond the strip's first page. */
  questionsPage?: Accessor<AiOpenQuestions>;
  /** Goes to a question's card, as a press on the row's entry does. */
  onJump: (question: AiOpenQuestion) => void;
  /** The person's own Code that waits for them (Core's `code_attention` questions); null when it could not be read. */
  initialAutomations?: readonly WaitingAutomation[] | null;
  /** The reader's time zone, which Core's open questions take. */
  timeZone: string;
};

/**
 * The state of Waiting for you (`v2/AssistantWaitingV2`): the approvals, the questions beyond the row's first page, the
 * person's automations, and loading more. The controller loads on first use.
 */
export function createWaitingPage(props: AssistantApprovalsViewProps) {
  const [paging, setPaging] = createSignal<WaitingQuestionsPagingState>({ items: [], cursor: props.questionsPage?.().nextCursor });
  const extraQuestions = createMemo(() => paging().items);
  const [approvals, setApprovals] = createSignal<ApprovalPage | null | undefined>(props.initial);
  const [automations, setAutomations] = createSignal<readonly WaitingAutomation[] | null | undefined>(props.initialAutomations);
  let element: HTMLElement | undefined;
  const owner = getOwner();
  const initialQuestions = untrack(props.questions);
  const initialPage = props.questionsPage?.();
  let active = true;
  let pending: Promise<WaitingQuestionsController | undefined> | undefined;
  onCleanup(() => {
    active = false;
  });
  const controller = () =>
    (pending ??= importOnDemand(async () => {
      const module = await import("../waiting-questions-page");
      if (!active) return;
      return runWithOwner(owner, () =>
        module.connectWaitingQuestions(
          props,
          {
            approvals,
            setApprovals,
            automations,
            setAutomations,
            paging,
            setPaging,
            element: () => element,
          },
          initialQuestions,
          initialPage,
        ),
      );
    }).then((loaded) => {
      if (!loaded) pending = undefined;
      return loaded;
    }));
  onMount(
    () =>
      void controller().then((loaded) => {
        if (!loaded && active) {
          if (approvals() === undefined) setApprovals(null);
          if (automations() === undefined) setAutomations(null);
        }
      }),
  );
  const loadMore = async () => {
    const current = paging();
    if ((!current.cursor && !current.failed) || current.loading) return;
    setPaging({ ...current, loading: true });
    const loaded = await controller();
    if (!active) return;
    if (loaded) await loaded.loadMore();
    else setPaging({ ...current, failed: true });
  };
  const allQuestions = createMemo((previous: readonly AiOpenQuestion[] = []) => {
    const old = new Map(previous.map((item) => [item.id, item]));
    return [...new Map([...props.questions(), ...extraQuestions()].map((item) => [item.id, item])).values()].map((item) => {
      const before = old.get(item.id);
      return before && sameWaitingQuestion(before, item) ? before : item;
    });
  });
  const retry = () => void controller().then((loaded) => loaded?.retry());

  const loading = () => approvals() === undefined || automations() === undefined;
  const versions = createMemo(() => allQuestions().filter((question) => VERSION_KINDS.has(question.kind)));
  // Secrets Gustav asks for in a chat: each leads to its card, so the count above the field never stands beside an empty page.
  const secrets = createMemo(() => allQuestions().filter((question) => question.kind === "secret"));
  // A failed read shows its row with "Try again"; an empty one shows no section.
  const shownAutomations = createMemo(() =>
    automations() == null
      ? automations()
      : [
          ...new Map(
            [
              ...automations()!,
              ...extraQuestions().filter(
                (question): question is AiOpenQuestion & { kind: "code_attention" } => question.kind === "code_attention",
              ),
            ].map((item) => [item.id, item]),
          ).values(),
        ],
  );
  const automationsShow = () => shownAutomations() === null || (shownAutomations()?.length ?? 0) > 0;
  const empty = () =>
    (approvals()?.count ?? 0) === 0 &&
    approvals() !== null &&
    versions().length === 0 &&
    secrets().length === 0 &&
    !automationsShow() &&
    !paging().loading &&
    !paging().failed &&
    !paging().cursor;
  const setElement = (value: HTMLElement | undefined) => {
    element = value;
  };
  return {
    approvals,
    automations,
    paging,
    loading,
    versions,
    secrets,
    shownAutomations,
    automationsShow,
    empty,
    retry,
    loadMore,
    setElement,
    loadAutomations: () => void controller().then((loaded) => loaded?.loadAutomations()),
    refreshAutomations: async () => {
      await (await controller())?.refreshAutomations();
    },
  };
}
