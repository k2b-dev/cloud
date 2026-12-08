import { describe, expect, spyOn, test } from "bun:test";
import type { AccountSourceTakeoverError, SourceTakeoverReservation, SourceTakeoverResult } from "@k2b/cloud/contracts";
import { audit } from "@k2b/cloud/services";
import { TAKEOVER_MAX_BUDGET_MS } from "@k2b/cloud/services/account-source/takeover-budget";
import { fail, ok, type Result } from "@k2b/stdlib";
import type { DirectoryRead } from "./snapshot";
import { auditSourceSwitch, runSourceSwitch, SWITCH_ATTEMPTS, type SwitchDeps } from "./switch";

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
  options: { lease?: boolean; switchedAt?: number; owned?: boolean; syncFails?: boolean } = {},
) => {
  const events: string[] = [];
  /** Everything the run handed to its store and audit, to check that no ticket reaches them. */
  const written: unknown[] = [];
  let reservations = 0;
  const deps: SwitchDeps = {
    source: {
      status: async () => {
        events.push("status");
        return ok({ owned: options.owned ?? false, generation: 1, next: null });
      },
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
        written.push(report);
        events.push(`switched:${report ? "report" : "none"}`);
        return true;
      },
      fail: async (_id, _owner, failure) => {
        written.push(failure);
        events.push(`failed:${failure.reason}:${failure.lastReason}`);
        return true;
      },
      syncFailed: async (_id, message) => {
        written.push(message);
        events.push(`sync_failed:${message}`);
      },
    },
    wait: async (ms) => void events.push(ms === TAKEOVER_MAX_BUDGET_MS ? "wait" : `wait:${ms}`),
    sync: async () => {
      if (options.syncFails) throw new Error("the sync queue is unavailable");
      events.push("sync");
    },
    audit: async (outcome, metadata) => {
      written.push(metadata);
      events.push(`audit:${outcome}`);
    },
  };
  return { deps, events, written, reserved: () => reservations };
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
      ["pending_requests", 409],
      ["ticket_invalid", 403],
      ["account_source_unavailable", 500],
    ] as const) {
      const { deps, events } = harness([refusal(code, status)]);
      await runSourceSwitch(deps, run());
      expect(events).toEqual(["attempt:1:null", "take:ticket-0123456789", `failed:${code}:null`, "audit:denied"]);
    }
  });

  test("a takeover Core already committed finishes without a ticket; without it an open takeover cannot start", async () => {
    const done = harness([], { owned: true });
    await runSourceSwitch(done.deps, run(null));
    expect(done.events).toEqual(["attempt:1:null", "status", "switched:none", "sync"]);
    // Without a ticket nothing is reserved: Core's reservation stays with a run that can use it.
    const open = harness([]);
    await runSourceSwitch(open.deps, run(null));
    expect(open.events).toEqual(["attempt:1:null", "status", "failed:ticket_required:null", "audit:denied"]);
    expect(open.reserved()).toBe(0);
  });

  test("a restart with the ticket after Core committed finishes as well", async () => {
    const { deps, events } = harness([], { switchedAt: 1 });
    await runSourceSwitch(deps, run());
    expect(events).toEqual(["attempt:1:null", "switched:none", "sync"]);
  });

  test("a first sync that does not start leaves the switched run with the reason", async () => {
    const logged = spyOn(console, "error").mockImplementation(() => {});
    try {
      const { deps, events } = harness([ok(switched)], { syncFails: true });
      await runSourceSwitch(deps, run());
      expect(events.slice(-2)).toEqual(["switched:report", "sync_failed:the sync queue is unavailable"]);
    } finally {
      logged.mockRestore();
    }
  });

  test("the ticket reaches Core only: never the store, the audit or a log", async () => {
    const ticket = "ticket-must-stay-secret-0123456789";
    const output: string[] = [];
    const streams = (["log", "info", "warn", "error", "debug"] as const).map((level) =>
      spyOn(console, level).mockImplementation((...args: unknown[]) => void output.push(args.map(String).join(" "))),
    );
    try {
      const outcomes = [
        [refusal("changed_after_read"), ok(switched)],
        [refusal("ticket_invalid", 403)],
        [refusal("account_source_unavailable", 503), refusal("account_source_unavailable", 503), refusal("changed_after_read")],
      ];
      for (const takes of outcomes) {
        const { deps, events, written } = harness(takes, { syncFails: true });
        await runSourceSwitch(deps, run(ticket));
        expect(events.filter((event) => event.startsWith("take:")).every((event) => event === `take:${ticket}`)).toBe(true);
        expect(JSON.stringify(written)).not.toContain(ticket);
      }
    } finally {
      for (const stream of streams) stream.mockRestore();
    }
    expect(output.join("\n")).not.toContain(ticket);
  });

  test("a run that lost its lease stops before the next attempt", async () => {
    const { deps, events } = harness([refusal("changed_after_read"), ok(switched)], { lease: false });
    await runSourceSwitch(deps, run());
    expect(events).toEqual(["attempt:1:null"]);
  });
});

test("the application's audit names a service account only when an agent started the takeover", async () => {
  const person = "11111111-1111-4111-8111-111111111111";
  const agent = "22222222-2222-4222-8222-222222222222";
  const recorded = spyOn(audit, "record").mockResolvedValue(undefined);
  try {
    await auditSourceSwitch({ userId: person, serviceAccountId: null })("denied", { reason: "ticket_invalid" });
    await auditSourceSwitch({ userId: person, serviceAccountId: agent })("allowed", { outcome: "switched" });
    await auditSourceSwitch({ userId: null, serviceAccountId: agent })("denied", { reason: "ticket_required" });
    expect(recorded.mock.calls.map(([entry]) => ({ outcome: entry.outcome, actor: entry.actor, metadata: entry.metadata }))).toEqual([
      { outcome: "denied", actor: { userId: person }, metadata: { reason: "ticket_invalid" } },
      {
        outcome: "allowed",
        actor: { userId: person },
        metadata: { actorKind: "service_account", serviceAccountId: agent, outcome: "switched" },
      },
      {
        outcome: "denied",
        actor: undefined,
        metadata: { actorKind: "service_account", serviceAccountId: agent, reason: "ticket_required" },
      },
    ]);
  } finally {
    recorded.mockRestore();
  }
});
