import type { ChatDecisionAnswer } from "@k2b/ui";
import { createContext, type JSX } from "solid-js";
import type { ActionCard } from "../ai/chat/action-card";
import type { BlockDraftState } from "../blocks/BlockTree";

/** Only a tool in the conversation brings an inline proposal. The frame still owns every answer and the detail dialog. */
export type ChatProposal = {
  card: ActionCard;
  draft: BlockDraftState;
  cancel: () => void;
  controls: {
    ref: (element: HTMLElement) => void;
    anchorId?: string | number;
    reason: JSX.Element;
    error: boolean;
    disabled: boolean;
    waiting: boolean;
    pending: "confirm" | "secondary" | null;
    remembered: boolean;
    setRemembered: (value: boolean) => void;
    remember?: ChatDecisionAnswer;
    edit?: () => void;
    cancel: (reset: () => void) => void;
    confirm: () => void;
    decline: () => void;
    details: () => void;
  };
};

export const ChatProposalContext = createContext<() => ((controls: ChatProposal["controls"]) => JSX.Element) | undefined>();
