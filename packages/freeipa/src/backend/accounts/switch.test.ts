import { describe, expect, test } from "bun:test";
import type { AccountSourceTakeoverError, SourceTakeoverReservation, SourceTakeoverResult } from "@k2b/cloud/contracts";
import { fail, ok, type Result } from "@k2b/stdlib";
import type { DirectoryRead } from "./snapshot";
import { runSourceSwitch, SWITCH_ATTEMPTS, type SwitchDeps } from "./switch";

const read: DirectoryRead = {
  accounts: [],
  groups: [],
  memberships: [],
  knownNames: [],
  idRanges: [],
  skipped: [],
  held: { externalIds: [], handles: [] },
  expired: { externalIds: [], handles: [] },
  linux: [],
  unixGroups: [],
  directory: { groups: [], memberUsers: [], memberGroups: [], managerUsers: [], managerGroups: [] },
  transitionPolicy: "demote_to_local",
};
const switched: SourceTakeoverResult = {
  outcome: "switched",
  fingerprint: "f".repeat(64),
  result: {
    accounts: { created: 0, updated: 0, removed: 0, skipped: 0 },
    groups: { created: 0, updated: 0, deleted: 0 },
    memberships: 0,
    conflicts: [],
    protectedAdmins: [],
  },
};
const refusal = (code: AccountSourceTakeoverError["code"], status: AccountSourceTakeoverError["status"] = 409) =>
  fail<AccountSourceTakeoverError>({ code, status, message: `refused: ${code}` });

/** A run against fakes: Core answers `takes` in turn, and the store keeps what the run wrote. */
const harness = (
  takes: Result<SourceTakeoverResult, AccountSourceTakeoverError>[],
  options: { lease?: boolean; switchedAt?: number } = {},
) => {
  const events: string[] = [];
  let reservations = 0;
  const deps: SwitchDeps = {
    source: {
      reserveTakeover: async () => {
        reservations += 1;
        const reservation: SourceTakeoverReservation =
          options.switchedAt === reservations
            ? { switched: true }
            : { switched: false, generation: reservations, observedAt: "2030-01-01T00:00:00Z" };
        return ok(reservation);
      },
      takeOverSource: async (input) => {
        events.push(`take:${typeof input === "object" && input !== null && "ticket" in input ? String(input.ticket) : ""}`);
        return takes.shift() ?? refusal("account_source_unavailable", 503);
      },
    },
    read: async () => read,
    store: {
      renew: async () => options.lease ?? true,
      attempt: async (_id, _owner, attempt, lastReason) => {
        events.push(`attempt:${attempt}:${lastReason}`);
        return true;
      },
      finish: async (_id, _owner, report) => {
        events.push(`switched:${report ? "report" : "none"}`);
        return true;
      },
      fail: async (_id, _owner, failure) => {
        events.push(`failed:${failure.reason}:${failure.lastReason}`);
        return true;
      },
    },
    wait: async () => void events.push("wait"),
    sync: async () => void events.push("sync"),
    audit: async (outcome) => void events.push(`audit:${outcome}`),
  };
  return { deps, events };
};
const run = (ticket: string | null = "ticket-0123456789") => ({ id: "s", owner: "o", ticket, startedBy: null });

describe("a takeover run", () => {
  test("a passing refusal waits and reads again; success starts the first sync", async () => {
    const { deps, events } = harness([refusal("changed_after_read"), ok(switched)]);
    await runSourceSwitch(deps, run());
    expect(events).toEqual([
      "attempt:1:null",
      "take:ticket-0123456789",
      "wait",
      "attempt:2:changed_after_read",
      "take:ticket-0123456789",
      "audit:allowed",
      "switched:report",
      "sync",
    ]);
  });

  test(`after ${SWITCH_ATTEMPTS} passing refusals the window was not quiet: failed once, with the last reason`, async () => {
    const { deps, events } = harness([
      refusal("account_source_unavailable", 503),
      refusal("changed_after_read"),
      refusal("account_source_unavailable", 503),
    ]);
    await runSourceSwitch(deps, run());
    expect(events.filter((event) => event.startsWith("failed") || event.startsWith("audit"))).toEqual([
      "failed:window_not_quiet:account_source_unavailable",
      "audit:denied",
    ]);
    expect(events.filter((event) => event.startsWith("take"))).toHaveLength(SWITCH_ATTEMPTS);
  });

  test("a final refusal, also the size limit and a 500, ends the run without a retry", async () => {
    for (const [code, status] of [
      ["too_large_for_one_attempt", 409],
      ["ticket_invalid", 403],
      ["account_source_unavailable", 500],
    ] as const) {
      const { deps, events } = harness([refusal(code, status)]);
      await runSourceSwitch(deps, run());
      expect(events).toEqual(["attempt:1:null", "take:ticket-0123456789", `failed:${code}:null`, "audit:denied"]);
    }
  });

  test("a takeover Core already committed finishes without a ticket; without it an open takeover cannot start", async () => {
    const done = harness([], { switchedAt: 1 });
    await runSourceSwitch(done.deps, run(null));
    expect(done.events).toEqual(["attempt:1:null", "switched:none", "sync"]);
    const open = harness([]);
    await runSourceSwitch(open.deps, run(null));
    expect(open.events).toEqual(["attempt:1:null", "failed:ticket_required:null", "audit:denied"]);
  });

  test("a run that lost its lease stops before the next attempt", async () => {
    const { deps, events } = harness([refusal("changed_after_read"), ok(switched)], { lease: false });
    await runSourceSwitch(deps, run());
    expect(events).toEqual(["attempt:1:null"]);
  });
});
