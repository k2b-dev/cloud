import { expect, test } from "bun:test";
import { compileCapabilityManifest } from "@k2b/cloud/capabilities/testing";
import { registerSsrTestPlugin } from "../../../../../../../../packages/ui/test/ssr-test-plugin";
import { mailCapabilities } from "../../../capabilities";

registerSsrTestPlugin({ dev: true, rootDir: import.meta.dir });

const { MAILBOX_EDIT_QUERIES, MAILBOX_VIEW_ACTIONS, mailboxLevelFor } = await import("./mail-code-access");

// "Give access" on the mailbox's Code page proposes the level the refused operation needs, from the kind the Code page
// hands (as Mail declares it): View for a Query at the mailbox and the Actions its service allows with View, Edit for
// every other operation there. Proposing View where the service checks Edit opens the dialog with nothing new to save,
// and the Code stays refused.

const manifest = compileCapabilityManifest("mail", mailCapabilities);
const at = <T extends { localId: string; target?: string }>(operations: T[]) =>
  operations.filter((operation) => operation.target === "mailbox").map((operation) => `mail.${operation.localId}`);

test("every Query at a mailbox proposes View, except those that check Edit", () => {
  const queries = at(manifest.queries);
  for (const query of MAILBOX_EDIT_QUERIES) expect(queries).toContain(query);
  for (const operation of queries)
    expect(mailboxLevelFor({ operation, kind: "query" })).toBe(MAILBOX_EDIT_QUERIES.includes(operation) ? "write" : "read");
});

test("reminders and comments, also changing and deleting one, propose View; every other Action at a mailbox proposes Edit", () => {
  const actions = at(manifest.actions);
  for (const action of MAILBOX_VIEW_ACTIONS) expect(actions).toContain(action);
  // The service checks View and authorship for changing and deleting a comment (`service/collaboration.ts`).
  for (const operation of ["mail.conversation.comment.update", "mail.conversation.comment.delete"])
    expect(mailboxLevelFor({ operation, kind: "action" })).toBe("read");
  for (const operation of actions)
    expect(mailboxLevelFor({ operation, kind: "action" })).toBe(MAILBOX_VIEW_ACTIONS.includes(operation) ? "read" : "write");
});

// Code can no longer be refused a reminder as a missing right, but the page still shows such a refusal from a run before
// that, until a newer run ends. Its "Give access" must not propose more than the service ever checked.
test("a reminder refusal recorded before reminders were only for people proposes View", () => {
  for (const operation of ["mail.conversation.reminder.set", "mail.conversation.reminder.cancel"])
    expect(mailboxLevelFor({ operation, kind: "action" })).toBe("read");
});

test("an operation Core could not name proposes Edit", () => {
  expect(mailboxLevelFor({ operation: "mail.conversation.list", kind: null })).toBe("write");
});
