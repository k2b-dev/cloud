import { expect, test } from "bun:test";
import { chatDot, chatListEntries } from "./assistant-nav";

// Where the list of every chat is offered. The sidebar lists only open chats without a place, so a person with only
// archived (or done, or place) chats still needs the way to the full list.
test("All chats stays while the person has any chat, also only archived ones, and leaves only when there is none", () => {
  expect(chatListEntries({ more: false, anyChats: true })).toEqual({ allChats: true, moreChats: false });
  expect(chatListEntries({ more: false, anyChats: false })).toEqual({ allChats: false, moreChats: false });
  // More open chats than the sidebar holds: one entry at the list's end says it, not a second at the top.
  expect(chatListEntries({ more: true, anyChats: true })).toEqual({ allChats: false, moreChats: true });
});

// A chat's state stands as one mark at the end of its row; a running chat keeps its own sign at the start.
test("a chat's state is one mark at its end: no spinner, waiting, failed, a new answer", () => {
  const chat = (runStatus: string, unreadCompletion = false) =>
    ({ id: "c1", runStatus, unreadCompletion }) as Parameters<typeof chatDot>[0];
  expect(chatDot(chat("running"), null)).toBeUndefined();
  expect(chatDot(chat("queued"), null)).toBeUndefined();
  expect(chatDot(chat("needs_attention"), null)).toBe("warn");
  expect(chatDot(chat("failed"), null)).toBe("bad");
  expect(chatDot(chat("idle", true), null)).toBe("ok");
  // The open chat's new answer is read where it stands.
  expect(chatDot(chat("idle", true), "c1")).toBeUndefined();
  expect(chatDot(chat("idle"), null)).toBeUndefined();
});
