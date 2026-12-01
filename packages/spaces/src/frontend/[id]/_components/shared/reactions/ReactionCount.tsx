import { createMemo, Show } from "solid-js";
import type { SpaceItemReaction } from "@/contracts";
import { useSpaceMessages } from "../../../messages";
import { shownReactions } from "./reaction-queue";

/**
 * The reactions of an item as one quiet chip on a board card (approved board, mockup v6): the most used emoji and the
 * total, with the person's saving reactions included at once. An image, not a control: the item's detail toggles them.
 * Nothing shows while there is none.
 */
export default function ReactionCount(props: { spaceId: string; itemId: string; reactions: SpaceItemReaction[] | undefined }) {
  const t = useSpaceMessages();
  const shown = createMemo(() => shownReactions({ spaceId: props.spaceId, itemId: props.itemId }, props.reactions ?? []));
  const total = () => shown().reactions.reduce((sum, reaction) => sum + reaction.count, 0);
  // The most used first; on a tie the one the item got first, as the server orders them.
  const top = () =>
    shown().reactions.reduce<SpaceItemReaction | undefined>(
      (best, reaction) => (!best || reaction.count > best.count ? reaction : best),
      undefined,
    );
  return (
    <Show when={total() > 0 && top()}>
      {(reaction) => (
        <span
          data-spaces-reaction-count
          class="spaces-card-reaction-count"
          role="img"
          aria-label={t.reactionTotal({ count: total(), emoji: reaction().emoji })}
          aria-busy={shown().busy.size > 0 ? "true" : undefined}
        >
          <span aria-hidden="true">{reaction().emoji}</span> <span aria-hidden="true">{total()}</span>
        </span>
      )}
    </Show>
  );
}
