import { getOwner, onCleanup } from "solid-js";
import { swapPage } from "./nav-swap";
import { type InputCheck, type LeaveQuestion, leaveState, registerLeaveCheck } from "./nav-veto";

export type UnsavedInputOptions = {
  /** Whether leaving now would lose input. Read on every way out. */
  dirty: () => boolean;
  /**
   * Asks the person before a page swap leaves; `true` leaves, `false` or `undefined` (a dismissed dialog) stays.
   * A document load (reload, closed tab, link to another scope, or a swap that fell back) asks the browser's own
   * dialog instead.
   */
  confirm: (url: URL) => boolean | undefined | Promise<boolean | undefined>;
  /**
   * Back and Forward between the entries of one page reach its islands unasked, because most keep the input: a tab, a
   * filter, a closing dialog. Return `true` for an address of this page that would replace the input. Then the same
   * question comes first, and `listenPopState` handlers see the traversal only once the person confirmed it.
   */
  leaves?: (url: URL) => boolean;
};

/** The address `delta` entries ahead. A question that is a history-backed dialog replaced the forward entries. */
const entryAhead = (delta: number): string | null | undefined => {
  const navigation = window.navigation;
  return navigation?.entries()[(navigation.currentEntry?.index ?? Number.NaN) + delta]?.url;
};

/** Asks every input that holds the navigation, one after the other. When all agreed, it is repeated once. */
const ask = async (question: LeaveQuestion): Promise<void> => {
  const state = leaveState();
  for (;;) {
    const { event } = question;
    // Ask, and leave, only once history is back on this page.
    await event.restored;
    if (state.question !== question) return;
    if (question.event !== event) continue;
    const next = question.inputs.find((input) => state.checks.has(input) && !question.agreed.has(input) && input.input.dirty());
    if (!next) break;
    question.asking = next;
    const leave = await next.input.confirm(new URL(event.url.href));
    question.asking = undefined;
    if (state.question !== question) return;
    if (!leave) {
      state.question = undefined;
      return;
    }
    question.agreed.add(next);
  }
  state.question = undefined;
  const { agreed, event } = question;
  const { delta } = event;
  const { href } = event.url;
  if (delta !== undefined && (delta < 0 || entryAhead(delta) === href)) {
    state.pass = { href, delta, agreed };
    window.history.go(delta);
  } else {
    state.pass = { href, agreed };
    void swapPage(href);
  }
};

/**
 * Protects unsaved input on every way out of the calling island's page, so a page swap asks the same question as a
 * document load: `confirm` before a swap, the browser's `beforeunload` dialog before a document load.
 *
 * One question at a time: navigations while it is open stay vetoed, and the answer applies to the newest of them.
 * Several unsaved inputs ask one after the other, and the navigation is repeated once all of them agreed. It passes
 * them once, also when it falls back to a document load. If any check vetoes it, or a newer navigation replaces it,
 * every input is protected again. Nothing happens after disposal.
 * A declined Back or Forward returns to the entry it left, so the history before and after it stays.
 * Call it while the island renders or in onMount; it ends with the island's owner or the returned function.
 */
export function protectUnsavedInput(options: UnsavedInputOptions): () => void {
  if (typeof window === "undefined") return () => {};
  const state = leaveState();
  const input: InputCheck = {
    input: options,
    check(event, inPage) {
      if ((inPage && !options.leaves?.(event.url)) || !options.dirty()) return;
      event.preventDefault();
      const { question } = state;
      if (question?.event.restored === event.restored) question.inputs.push(input);
      else if (question) Object.assign(question, { event, inputs: [input] });
      else {
        const opened: LeaveQuestion = { event, inputs: [input], agreed: state.pass?.agreed ?? new WeakSet() };
        state.question = opened;
        void ask(opened).catch((error: unknown) => {
          // A question that failed is no answer: the input stays, and the next way out asks again.
          if (state.question === opened) state.question = undefined;
          globalThis.reportError(error);
        });
      }
    },
  };
  const unload = (event: BeforeUnloadEvent) => {
    if (!state.pass?.agreed.has(input) && options.dirty()) event.preventDefault();
  };
  window.addEventListener("beforeunload", unload);
  const stopLeave = registerLeaveCheck(input);
  const dispose = () => {
    stopLeave();
    window.removeEventListener("beforeunload", unload);
    // A dialog goes with its island, and a question with the last input it was about: the next way out asks afresh.
    const { question } = state;
    if (question && (question.asking === input || !question.inputs.some((held) => state.checks.has(held)))) state.question = undefined;
  };
  if (getOwner()) onCleanup(dispose);
  return dispose;
}
