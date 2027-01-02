import { describe, expect, mock, test } from "bun:test";
import { createRoot } from "solid-js";
import { isServer } from "solid-js/web";
import type { AccessEntry } from "../contracts/shared";
import type { AccessDialogProps } from "./AccessDialog";
import { createAccessDialogState } from "./access-dialog-state";
import { type PendingAccessEntry, removeRow } from "./access-draft";

const manager: AccessEntry = {
  id: "10000000-0000-4000-8000-000000000001",
  principal: { type: "user", userId: "20000000-0000-4000-8000-000000000001" },
  permission: "admin",
  displayName: "Manager",
  createdAt: "2026-12-05T00:00:00.000Z",
};
const pending: PendingAccessEntry = {
  principal: { type: "service_account", serviceAccountId: "30000000-0000-4000-8000-000000000001" },
  permission: "write",
  display: { displayName: "Code of Inventory", serviceAccountOwner: "code", serviceAccountDescription: "Service account of an item" },
};
const stored = (id: string, proposal = pending): AccessEntry => ({
  id,
  principal: proposal.principal,
  permission: proposal.permission,
  scope: proposal.scope,
  ...proposal.display,
  createdAt: "2026-12-05T00:00:00.000Z",
});

describe("shared v1/v2 access dialog pending entries", () => {
  if (isServer) {
    test.skip("runs with browser export conditions", () => {});
    return;
  }
  const setup = (overrides: Partial<AccessDialogProps> = {}) => {
    const grant = mock(
      async (principal: AccessEntry["principal"], permission: AccessEntry["permission"], _display?: unknown, scope?: string) => ({
        id: "saved",
        principal,
        permission,
        scope,
        createdAt: "2026-12-05T00:00:00.000Z",
      }),
    );
    const update = mock(async () => {});
    const revoke = mock(async () => {});
    const close = mock((_saved: boolean) => {});
    const ask = mock(async () => true);
    const root = createRoot((dispose) => ({
      dispose,
      state: createAccessDialogState(
        {
          resourceName: "Inventory",
          initialEntries: [manager],
          pendingEntries: [pending],
          grantAccess: grant,
          updateAccess: update,
          revokeAccess: revoke,
          ...overrides,
        },
        () => "en",
        ask,
        close,
      ),
    }));
    return { ...root, grant, update, revoke, close, ask };
  };
  const settle = async () => {
    await Promise.resolve();
    await Promise.resolve();
  };

  test("a pending Code grant is a visible draft, and only Save writes it once", async () => {
    const ui = setup();
    try {
      expect(ui.state.changes()).toHaveLength(1);
      expect(ui.state.objectAccountRows()[0]?.display).toEqual(pending.display);
      expect(ui.state.changeItems()[0]?.name).toBe("Code of Inventory");
      expect(ui.grant).not.toHaveBeenCalled();
      expect(ui.update).not.toHaveBeenCalled();
      expect(ui.revoke).not.toHaveBeenCalled();
      await Promise.all([ui.state.save(), ui.state.save()]);
      expect(ui.grant).toHaveBeenCalledTimes(1);
      expect(ui.grant).toHaveBeenCalledWith(pending.principal, "write", pending.display, undefined);
      expect(ui.state.changes()).toEqual([]);
      expect(ui.close).toHaveBeenCalledWith(true);
    } finally {
      ui.dispose();
    }
  });
  test("pending entries seed after a delayed load and survive a failed load/retry without writes", async () => {
    const first = Promise.withResolvers<AccessEntry[]>();
    const retry = Promise.withResolvers<AccessEntry[]>();
    const load = mock(() => first.promise);
    const ui = setup({ initialEntries: undefined, loadEntries: load });
    try {
      expect(ui.state.loadState()).toBe("loading");
      expect(ui.state.changes()).toEqual([]);
      await ui.state.save();
      expect(ui.grant).not.toHaveBeenCalled();
      first.reject(new Error("offline"));
      await settle();
      expect(ui.state.loadState()).toBe("failed");
      load.mockImplementation(() => retry.promise);
      const read = ui.state.load();
      retry.resolve([manager]);
      await read;
      expect(ui.state.loadState()).toBe("ready");
      expect(ui.state.changes()).toHaveLength(1);
      expect(ui.state.objectAccountRows()).toHaveLength(1);
      expect(ui.grant).not.toHaveBeenCalled();
      await ui.state.save();
      expect(ui.grant).toHaveBeenCalledTimes(1);
    } finally {
      ui.dispose();
    }
  });
  test("duplicates merge, adequate stored grants remain unchanged, and a weaker row becomes a shown upgrade", async () => {
    const ui = setup({ pendingEntries: [pending, pending], initialEntries: [manager, { ...stored("read"), permission: "read" }] });
    try {
      expect(ui.state.changes()).toMatchObject([{ kind: "change", from: { permission: "read" }, to: { permission: "write" } }]);
      expect(ui.state.objectAccountRows()).toHaveLength(1);
      await ui.state.save();
      expect(ui.update).toHaveBeenCalledTimes(1);
      expect(ui.grant).not.toHaveBeenCalled();
    } finally {
      ui.dispose();
    }
    const enough = setup({ pendingEntries: [pending, { ...pending, permission: "read" }], initialEntries: [manager, stored("write")] });
    try {
      expect(enough.state.changes()).toEqual([]);
    } finally {
      enough.dispose();
    }
  });
  test("separate scopes stay separate and partial save retry does not repeat an applied pending grant", async () => {
    const scoped = { ...pending, scope: "assigned" };
    let attempts = 0;
    const applied: string[] = [];
    const ui = setup({
      pendingEntries: [pending, scoped, pending, scoped],
      allowedLevels: ["read", "write", { level: "write", scope: "assigned" }, "admin"],
      grantAccess: async (principal, permission, _display, scope) => {
        attempts++;
        if (attempts === 2) throw new Error("offline");
        applied.push(scope ?? "whole");
        return { id: `saved-${attempts}`, principal, permission, scope, createdAt: "2026-12-05T00:00:00.000Z" };
      },
    });
    try {
      expect(ui.state.objectAccountRows()).toHaveLength(2);
      expect(new Set(ui.state.objectAccountRows().map((row) => row.key)).size).toBe(2);
      await ui.state.save();
      expect(ui.state.failed()).toBe(true);
      expect(ui.state.changes()).toHaveLength(1);
      expect(ui.state.changes()[0]).toMatchObject({ kind: "add", level: { scope: "assigned" } });
      expect(ui.close).not.toHaveBeenCalled();
      await ui.state.save();
      expect(applied).toEqual(["whole", "assigned"]);
      expect(ui.state.changes()).toEqual([]);
      expect(ui.close).toHaveBeenCalledWith(true);
    } finally {
      ui.dispose();
    }
  });
  test("a deliberate stored denial blocks proposals for exactly that principal and scope", async () => {
    const ui = setup({
      initialEntries: [manager, { ...stored("denied"), permission: "none" }],
      pendingEntries: [pending, pending, { ...pending, scope: "assigned" }],
      allowedLevels: ["read", "write", { level: "write", scope: "assigned" }, "admin"],
    });
    try {
      expect(ui.state.objectAccountRows().find((row) => row.entry?.id === "denied")?.next).toEqual({ permission: "none" });
      expect(ui.state.changes()).toMatchObject([{ kind: "add", level: { permission: "write", scope: "assigned" } }]);
      await ui.state.save();
      expect(ui.grant).toHaveBeenCalledTimes(1);
      expect(ui.grant).toHaveBeenCalledWith(pending.principal, "write", pending.display, "assigned");
      expect(ui.update).not.toHaveBeenCalled();
      expect(ui.revoke).not.toHaveBeenCalled();
    } finally {
      ui.dispose();
    }
  });
  test("Cancel and discard write nothing, and a removed proposal is not reseeded while editing", async () => {
    const ui = setup();
    try {
      ui.ask.mockResolvedValueOnce(false);
      await ui.state.dismiss();
      expect(ui.close).not.toHaveBeenCalled();
      await ui.state.dismiss();
      expect(ui.close).toHaveBeenCalledWith(false);
      expect(ui.grant).not.toHaveBeenCalled();
    } finally {
      ui.dispose();
    }
    const discarded = setup();
    try {
      discarded.state.edit((draft) => removeRow(draft, discarded.state.objectAccountRows()[0]!));
      expect(discarded.state.changes()).toEqual([]);
      discarded.state.discardAll();
      await discarded.state.save();
      expect(discarded.grant).not.toHaveBeenCalled();
    } finally {
      discarded.dispose();
    }
  });
  test("read-only dialogs, disallowed scopes and Code Manage proposals cannot stage a grant", () => {
    for (const overrides of [
      { canEdit: false },
      { pendingEntries: [{ ...pending, permission: "admin" as const }] },
      { pendingEntries: [{ ...pending, scope: "not-offered" }] },
      { allowedLevels: ["read" as const] },
    ]) {
      const ui = setup(overrides);
      try {
        expect(ui.state.changes()).toEqual([]);
        expect(ui.grant).not.toHaveBeenCalled();
      } finally {
        ui.dispose();
      }
    }
  });
  test("a late baseline after disposal cannot apply pending entries or write grants", async () => {
    const held = Promise.withResolvers<AccessEntry[]>();
    const ui = setup({ initialEntries: undefined, loadEntries: () => held.promise });
    ui.dispose();
    held.resolve([manager]);
    await settle();
    expect(ui.state.changes()).toEqual([]);
    expect(ui.grant).not.toHaveBeenCalled();
  });
});
