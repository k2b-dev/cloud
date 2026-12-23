/** Server and tests draw an open approval at once; the browser loads its code through `proposal-lazy.tsx`. */
import type { ComponentProps } from "solid-js";
import { ServerDrawing } from "../../blocks/on-demand";
import { ChatProposal as Proposal } from "./ChatProposal";
import { drawingKey } from "./chart-handoff";

export const ChatProposal = (props: ComponentProps<typeof Proposal>) => (
  <ServerDrawing name={drawingKey("Proposal", { id: props.controls.anchorId, short: props.card.short })}>
    <Proposal {...props} />
  </ServerDrawing>
);

/** Nothing to load: the eager entry already holds the approval. */
export const preloadChatProposal = (): Promise<void> => Promise.resolve();
export const chatProposalFailed = (): boolean => false;
