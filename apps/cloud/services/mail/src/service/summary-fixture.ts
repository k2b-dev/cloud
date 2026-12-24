import type { sql } from "@k2b/cloud";
import { appendSummaryEntry } from "./conversation-summary";

export const seedSummary = (db: typeof sql, mailboxId: string, conversationId: string, text: string) =>
  appendSummaryEntry(db, { mailboxId, conversationId }, text, {
    source: "automation",
    author: null,
    generatedAt: "2026-03-05T12:00:00.000Z",
    coveredMessageCount: 0,
    coveredThrough: null,
  });
