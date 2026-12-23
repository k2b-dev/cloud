import type { ComponentProps } from "solid-js";
import { onDemandView } from "../../blocks/on-demand";
import { drawingKey } from "./chart-handoff";

const proposal = onDemandView(() => import("./ChatProposal"));

/** Loads the open approval's code ahead, while a turn that may ask still works. */
export const preloadChatProposal = proposal.preload;
/** The code could not load: the shared approval row asks instead, with the same answers and the full review. */
export const chatProposalFailed = proposal.failed;

/** An open approval in the conversation, loaded at its first use. */
export function ChatProposal(props: ComponentProps<typeof import("./ChatProposal")["ChatProposal"]>) {
  return (
    <proposal.View
      name={drawingKey("Proposal", { id: props.controls.anchorId, short: props.card.short })}
      pending={() => <div class="chat-proposal-container" aria-busy="true" style={{ "min-height": "9rem" }} />}
    >
      {(loaded) => <loaded.ChatProposal {...props} />}
    </proposal.View>
  );
}
