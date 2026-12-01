import { reactionPeople, useLocale } from "@k2b/ui";
import { Reactions, useToast } from "@k2b/ui/v2";
import { createEffect, createMemo, onCleanup, onMount } from "solid-js";
import { isServer } from "solid-js/web";
import { MAX_ITEM_REACTION_EMOJI, type SpaceItemReaction } from "@/contracts";
import { useSpaceMessages } from "../../../messages";
import { queueReaction, type ReactionIntent, type ReactionNotice, shownReactions, showReactions } from "./reaction-queue";

const ADD = "add";
/**
 * The reaction control that had the focus when it left the page, because its card was rebuilt, such as by the column
 * reload after a saved reaction, or because its chip went away. The bar gives it back, or the place it was at. Any
 * other move of the focus clears it.
 */
let lastFocus: { itemId: string; key: string; position: number } | undefined;
const controlKey = (target: EventTarget | null) => {
  if (!(target instanceof Element)) return undefined;
  const chip = target.closest<HTMLElement>("[data-reaction-key]");
  if (chip) return chip.dataset.reactionKey;
  return target.closest('[data-k2-part="Reactions"] > button[aria-label]') ? ADD : undefined;
};

const focusDocuments = new WeakSet<Document>();

type Props = {
  spaceId: string;
  itemId: string;
  /** The item payload's summary in server order; absent counts as none. */
  reactions: SpaceItemReaction[] | undefined;
  /** Chips toggle and "Add reaction" shows; otherwise chips only read. */
  canReact: boolean;
  focusFallback?: () => HTMLElement | null | undefined;
};

/**
 * The reactions of one item: the item payload plus the person's intents, which are saved one after another per item.
 * A failed intent drops out, so the chip shows the server state again, and its toast sends the same intent once more.
 * A saved one stays on the view until the item has been read again.
 */
export default function ItemReactions(props: Props) {
  const t = useSpaceMessages();
  const locale = useLocale();
  const toast = useToast();
  const notices = new Set<string>();
  let disposed = false;
  onCleanup(() => {
    disposed = true;
    for (const id of notices) toast.dismiss(id);
    notices.clear();
  });
  const retryToast = (message: string, label: string, retry: () => unknown) => {
    if (disposed) return;
    const id = toast(message, {
      status: "bad",
      action: {
        label,
        onClick: () => {
          notices.delete(id);
          void retry();
        },
      },
    });
    notices.add(id);
    // Keep at most the rail's three visible notices, dismissing older queued notices as well.
    for (const older of notices) {
      if (notices.size <= 3) break;
      toast.dismiss(older);
      notices.delete(older);
    }
  };
  const target = () => ({ spaceId: props.spaceId, itemId: props.itemId });
  const shown = createMemo(() => shownReactions(target(), props.reactions ?? []));
  const ownReaction = (emoji: string) => shown().reactions.some((reaction) => reaction.emoji === emoji && reaction.own);

  const notice = createMemo(() => {
    // The detail can show another item without remounting. A failure and its Retry keep the item that made them.
    const origin = target();
    const callbacks: ReactionNotice = {
      failed: (intent) => retryToast(t.reactionSaveFailed, t.reactionRetry, () => queueReaction(origin, intent, callbacks)),
      refreshFailed: (retry) => retryToast(t.itemRefreshFailed, t.retry, retry),
      // A coded limit failure explains the cap without offering a Retry that cannot add another emoji.
      limitReached: () => {
        if (!disposed) toast(t.reactionLimitReached({ count: MAX_ITEM_REACTION_EMOJI }), { status: "bad" });
      },
    };
    return callbacks;
  });
  if (!isServer) createEffect(() => onCleanup(showReactions(target(), notice())));
  const queue = (intent: ReactionIntent) => queueReaction(target(), intent, notice());
  // A chip turns the person's own reaction off or on; the picker only adds, so a pick of their own emoji changes nothing.
  const toggle = (emoji: string) => queue({ emoji, on: !ownReaction(emoji) });
  const pick = (emoji: string) => {
    if (ownReaction(emoji)) return;
    const known = shown().reactions.some((reaction) => reaction.emoji === emoji);
    if (!known && shown().reactions.length >= MAX_ITEM_REACTION_EMOJI) notice().limitReached();
    else queue({ emoji, on: true });
  };

  const items = () =>
    shown().reactions.map((reaction) => ({
      key: reaction.emoji,
      emoji: reaction.emoji,
      count: reaction.count,
      own: reaction.own,
      label: reactionPeople(
        { names: reaction.people.map((person) => person.displayName), own: reaction.own, count: reaction.count },
        locale(),
      ),
    }));

  let wrapper: HTMLDivElement | undefined;
  const chips = () => [...(wrapper?.querySelectorAll<HTMLElement>("[data-reaction-key]") ?? [])];
  const addButton = () => wrapper?.querySelector<HTMLElement>('[data-k2-part="Reactions"] > button[aria-label]');
  const tryFocus = (control: HTMLElement | null | undefined) => {
    control?.focus({ preventScroll: true });
    return Boolean(control) && document.activeElement === control;
  };
  /**
   * Gives the focus back after it fell to the page with its control: to the same control, else to the chip now at its
   * place or the one before, "Add reaction", or the surface's fallback. A hidden control does not take focus, so the
   * next one is tried.
   */
  const restoreFocus = () => {
    const previous = lastFocus;
    if (!wrapper || previous?.itemId !== props.itemId) return;
    // Focus elsewhere stays where it is.
    if (document.activeElement && document.activeElement !== document.body) return;
    const all = chips();
    const same = previous.key === ADD ? addButton() : all.find((chip) => chip.dataset.reactionKey === previous.key);
    if (tryFocus(same)) return;
    for (const control of [all[previous.position], all[previous.position - 1], addButton(), props.focusFallback?.()]) {
      if (tryFocus(control)) return;
    }
  };
  // A live change or the person's own toggle can remove the focused chip while the bar stays.
  createEffect(() => {
    const state = shown();
    // k2b-ui gap: Reactions has no per-chip ref/key attribute or busy prop. Bridge only the queue's identity and
    // pending announcement; v2 owns the controls, keyed rendering, picker, tooltip and every visual state.
    const controls = wrapper?.querySelectorAll<HTMLElement>('[data-k2-part="Reactions"] > [aria-pressed]');
    controls?.forEach((control, index) => {
      const reaction = state.reactions[index];
      if (!reaction) return;
      control.dataset.reactionKey = reaction.emoji;
      if (state.busy.has(reaction.emoji)) control.setAttribute("aria-busy", "true");
      else control.removeAttribute("aria-busy");
    });
    restoreFocus();
  });
  onMount(() => {
    if (!focusDocuments.has(document)) {
      focusDocuments.add(document);
      const clear = (event: Event) => {
        if (controlKey(event.target) === undefined) lastFocus = undefined;
      };
      document.addEventListener("pointerdown", clear, true);
      document.addEventListener("focusin", clear, true);
    }
    // A rebuilt card gives back the focus its old card lost.
    restoreFocus();
  });

  return (
    // Approved spaces-v2-mockup v7, task/event: the reaction row beneath the item's properties.
    <div
      ref={wrapper}
      data-port="item-reactions"
      onFocusIn={(event) => {
        const key = controlKey(event.target);
        const position = key === ADD ? chips().length : chips().findIndex((chip) => chip.dataset.reactionKey === key);
        lastFocus = key ? { itemId: props.itemId, key, position } : undefined;
      }}
      onFocusOut={(event) => {
        const left = event.target;
        if (event.relatedTarget instanceof Node) {
          if (!wrapper?.contains(event.relatedTarget)) lastFocus = undefined;
          return;
        }
        // Focus that went to the page while its control stays, such as after a click outside, is not given back later.
        queueMicrotask(() => {
          if (left instanceof Node && left.isConnected) lastFocus = undefined;
        });
      }}
    >
      <Reactions
        label={t.reactions}
        reactions={items()}
        onToggle={props.canReact ? toggle : undefined}
        add={props.canReact ? { onPick: pick } : undefined}
      />
    </div>
  );
}
