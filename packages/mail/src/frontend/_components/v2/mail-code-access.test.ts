import { expect, test } from "bun:test";
import { compileCapabilityManifest } from "@k2b/cloud/capabilities/testing";
import { mailCapabilities } from "../../../capabilities";
import { MAILBOX_READS, mailboxLevelFor } from "./mail-code-access";

// "Give access" on the mailbox's Code page proposes the level the refused operation needs: View for a Query at the
// mailbox and the Actions its service allows with View, Edit for every other Action there.

const manifest = compileCapabilityManifest("mail", mailCapabilities);
const at = <T extends { localId: string; target?: string }>(operations: T[]) =>
  operations.filter((operation) => operation.target === "mailbox").map((operation) => `mail.${operation.localId}`);
const READ_ACTIONS = ["mail.conversation.reminder.set", "mail.conversation.reminder.cancel", "mail.conversation.comment.create"];

test("every Query at a mailbox proposes View, as the manifest declares them", () => {
  expect(MAILBOX_READS.filter((operation) => !READ_ACTIONS.includes(operation)).sort()).toEqual(at(manifest.queries).sort());
  for (const query of at(manifest.queries)) expect(mailboxLevelFor(query)).toBe("read");
});

test("reminders and comments propose View; every other Action at a mailbox proposes Edit", () => {
  const actions = at(manifest.actions);
  for (const action of READ_ACTIONS) expect(actions).toContain(action);
  for (const action of actions) expect(mailboxLevelFor(action)).toBe(READ_ACTIONS.includes(action) ? "read" : "write");
});
