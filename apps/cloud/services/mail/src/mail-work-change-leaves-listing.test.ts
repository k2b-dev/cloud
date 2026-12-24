import { describe, expect, test } from "bun:test";
import type { ConversationView } from "./contracts";
import { mailWorkChangeLeavesListing } from "./folder-display-rules";

const done = { workStatus: "done", snoozed: false } as const;
const reopened = { workStatus: "open", snoozed: false } as const;
const later = (workStatus: "needs_action" | "waiting") => ({ workStatus, snoozed: true });
const listing = (activeView: ConversationView | null, openOnly = false, search = false) => ({ activeView, openOnly, search });

// The same rule as the server's list: a row the change takes out leaves at once, before the server answers (#3730).
describe("a work change takes a row out of the list it no longer belongs to", () => {
  test.each([
    ["Done in All mail, which shows open work", listing(null, true), done, true],
    ["Later in the Inbox, which shows open work", listing(null, true), later("needs_action"), true],
    ["Done in the Archive, which shows everything", listing(null), done, false],
    ["Done in Needs action", listing("needs_action"), done, true],
    ["Later in Waiting", listing("waiting"), later("waiting"), true],
    ["Done in Assigned to me", listing("mine"), done, true],
    ["Later in Unassigned", listing("unassigned"), later("needs_action"), true],
    ["reopened in Done", listing("done"), reopened, true],
    ["reopened from Later's view, whose snooze the change ends", listing("snoozed"), reopened, true],
    ["reopened in Needs action: the server picks needing action or waiting", listing("needs_action"), reopened, false],
    ["reopened in Waiting: the server picks", listing("waiting"), reopened, false],
    ["reopened in All mail", listing(null, true), reopened, false],
    ["Later in Later's view", listing("snoozed"), later("needs_action"), false],
    ["Done in Kept, whose rule is not the work", listing("kept"), done, false],
    ["Done in a search inside Needs action: the search replaces the view", listing("needs_action", false, true), done, false],
    ["reopened in a search inside Done", listing("done", false, true), reopened, false],
    ["Done in a search that shows open work", listing(null, true, true), done, true],
  ] as const)("%s", (_name, scope, next, expected) => {
    expect(mailWorkChangeLeavesListing(scope, next)).toBe(expected);
  });
});
