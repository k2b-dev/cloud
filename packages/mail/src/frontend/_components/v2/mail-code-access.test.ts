import { expect, test } from "bun:test";
import { compileCapabilityManifest } from "@k2b/cloud/capabilities/testing";
import { mailCapabilities } from "../../../capabilities";
import { MAILBOX_READS, mailboxLevelFor } from "./mail-code-access";

// "Give access" on the mailbox's Code page proposes the level the refused operation needs: View for a Query at the
// mailbox and the Actions its service allows with View, Edit for every other operation there. Proposing View where the
// service checks Edit opens the dialog with nothing new to save, and the Code stays refused.

const manifest = compileCapabilityManifest("mail", mailCapabilities);
const at = <T extends { localId: string; target?: string }>(operations: T[]) =>
  operations.filter((operation) => operation.target === "mailbox").map((operation) => `mail.${operation.localId}`);
const READ_ACTIONS = ["mail.conversation.reminder.set", "mail.conversation.reminder.cancel", "mail.conversation.comment.create"];
// The send review checks Edit on the draft (compose safety), as sending does.
const WRITE_QUERIES = ["mail.draft.send.review"];

test("every Query at a mailbox proposes View, as the manifest declares them, except those that check Edit", () => {
  const queries = at(manifest.queries);
  for (const query of WRITE_QUERIES) expect(queries).toContain(query);
  const reads = queries.filter((query) => !WRITE_QUERIES.includes(query));
  expect(MAILBOX_READS.filter((operation) => !READ_ACTIONS.includes(operation)).sort()).toEqual(reads.sort());
  for (const query of queries) expect(mailboxLevelFor(query)).toBe(WRITE_QUERIES.includes(query) ? "write" : "read");
});

test("reminders and comments propose View; every other Action at a mailbox proposes Edit", () => {
  const actions = at(manifest.actions);
  for (const action of READ_ACTIONS) expect(actions).toContain(action);
  for (const action of actions) expect(mailboxLevelFor(action)).toBe(READ_ACTIONS.includes(action) ? "read" : "write");
});
