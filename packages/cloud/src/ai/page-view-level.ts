import { boundViewForLevel } from "../blocks/view-level";
import type { AiStreamEvent, AiTurnBlock } from "./protocol";
import type { AiStoredMessage } from "./types";

/**
 * Core reads capability results at its own level and stores them so, while the chat page that draws them is built with
 * its app: it can be older, and a tab stays open over an update. So what goes to a page takes the page's level here.
 */
export type AiPageReader = { viewLevel: number; locale: string };

const blockForPage = (block: AiTurnBlock, reader: AiPageReader): AiTurnBlock =>
  block.kind === "tool" && block.view ? { ...block, view: boundViewForLevel(block.view, reader.viewLevel, reader.locale) } : block;

export const aiMessagesForPage = (messages: readonly AiStoredMessage[], reader: AiPageReader): AiStoredMessage[] =>
  messages.map((message) =>
    message.meta?.resultView
      ? { ...message, meta: { ...message.meta, resultView: boundViewForLevel(message.meta.resultView, reader.viewLevel, reader.locale) } }
      : message,
  );

export const aiTurnForPage = <Turn extends { blocks: AiTurnBlock[] }>(turn: Turn, reader: AiPageReader): Turn => ({
  ...turn,
  blocks: turn.blocks.map((block) => blockForPage(block, reader)),
});

/** Every stream event that carries a view. */
export const aiEventForPage = (event: AiStreamEvent, reader: AiPageReader): AiStreamEvent => {
  switch (event.type) {
    case "state":
      return {
        ...event,
        messages: aiMessagesForPage(event.messages, reader),
        activeTurn: event.activeTurn && aiTurnForPage(event.activeTurn, reader),
      };
    case "turn_started":
      return event.blocks ? { ...event, blocks: event.blocks.map((block) => blockForPage(block, reader)) } : event;
    case "block_set":
      return { ...event, block: blockForPage(event.block, reader) };
    case "message_saved":
      return { ...event, message: aiMessagesForPage([event.message], reader)[0]! };
    case "turn_finished":
      return event.messages ? { ...event, messages: aiMessagesForPage(event.messages, reader) } : event;
    default:
      return event;
  }
};
