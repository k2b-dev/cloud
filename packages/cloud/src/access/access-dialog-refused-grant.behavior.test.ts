import { describe, expect, test } from "bun:test";
import { createRoot } from "solid-js";
import { isServer } from "solid-js/web";
import type { AccessEntry, PermissionLevel, Principal } from "../contracts/shared";
import type { AccessDialogProps } from "./AccessDialog";
import { createAccessDialogState } from "./access-dialog-state";
import { addPrincipal, draftRows, removeRow, setLevel } from "./access-draft";

const person = (id: number, displayName: string, permission: PermissionLevel): AccessEntry => ({
  id: `10000000-0000-4000-8000-00000000000${id}`,
  principal: { type: "user", userId: `20000000-0000-4000-8000-00000000000${id}` },
  permission,
  displayName,
  createdAt: "2026-12-05T00:00:00.000Z",
});
const anna = person(1, "Anna", "admin");
const ben = person(2, "Ben", "read");
const carla = person(3, "Carla", "admin");
const dora: Principal = { type: "user", userId: "20000000-0000-4000-8000-000000000004" };
const refusal = new Error("Access permissions are being updated. Try again.");

// Carla manages too, so the server's rule about the last manager would not stop Anna's own removal.
describe("nobody loses access while new access is refused", () => {
  if (isServer) {
    test.skip("runs with browser export conditions", () => {});
    return;
  }
  const setup = (entries: AccessEntry[], calls: string[], overrides: Partial<AccessDialogProps>) => {
    const closed: boolean[] = [];
    const root = createRoot((dispose) => ({
      dispose,
      state: createAccessDialogState(
        {
          resourceName: "Inventory",
          initialEntries: entries,
          grantAccess: async (principal, permission) => {
            calls.push("grant");
            return { id: "saved", principal, permission, createdAt: "2026-12-05T00:00:00.000Z" };
          },
          updateAccess: async (id) => void calls.push(`update ${id}`),
          revokeAccess: async (id) => void calls.push(`revoke ${id}`),
          ...overrides,
        },
        () => "en",
        async () => true,
        (saved) => void closed.push(saved),
      ),
    }));
    const row = (entry: AccessEntry) => draftRows(root.state.draft()).find((shown) => shown.entry?.id === entry.id)!;
    return { ...root, closed, row };
  };

  test("a refused new manager leaves the old one in place, and Try again sends both in order", async () => {
    let refuses = true;
    const calls: string[] = [];
    const ui = setup([anna, carla], calls, {
      grantAccess: async (principal, permission) => {
        if (refuses) throw refusal;
        calls.push("grant");
        return { id: "saved", principal, permission, createdAt: "2026-12-05T00:00:00.000Z" };
      },
    });
    try {
      ui.state.edit((draft) => addPrincipal(draft, dora, { displayName: "Dora" }, { permission: "admin" }));
      ui.state.edit((draft) => removeRow(draft, ui.row(anna)));
      await ui.state.save();
      expect(calls).toEqual([]);
      expect(ui.state.changes().map((change) => change.kind)).toEqual(["remove", "add"]);
      expect(ui.state.failed()).toBe(true);
      expect(ui.closed).toEqual([]);
      // each row says why it is open
      expect(ui.state.refusal(ui.row(anna))).toBe("Still open: access is taken away only once all new access is saved.");
      expect(ui.state.refused()).toBe(2);
      expect(ui.state.failure()).toBe(
        "Still open: access is taken away only once all new access is saved. Dora · Access permissions are being updated. Try again.",
      );

      refuses = false;
      await ui.state.save();
      expect(calls).toEqual(["grant", `revoke ${anna.id}`]);
      expect(ui.closed).toEqual([true]);
    } finally {
      ui.dispose();
    }
  });

  test("a refused raise holds back a lower level", async () => {
    const calls: string[] = [];
    const ui = setup([anna, ben, carla], calls, {
      updateAccess: async (id) => {
        if (id === ben.id) throw refusal;
        calls.push(`update ${id}`);
      },
    });
    try {
      ui.state.edit((draft) => setLevel(draft, ui.row(ben), { permission: "admin" }));
      ui.state.edit((draft) => setLevel(draft, ui.row(anna), { permission: "read" }));
      await ui.state.save();
      expect(calls).toEqual([]);
      expect(ui.state.changes()).toHaveLength(2);
    } finally {
      ui.dispose();
    }
  });

  test("a refused grant still lets other grants through, and holds back a group, everyone signed in and the public", async () => {
    const entry = (id: string, principal: Principal): AccessEntry => ({ ...ben, id, principal, displayName: undefined });
    const audiences = [
      entry("group", { type: "group", groupId: "30000000-0000-4000-8000-000000000001" }),
      entry("signed-in", { type: "authenticated" }),
      entry("public", { type: "public" }),
    ];
    const calls: string[] = [];
    const ui = setup([anna, ben, ...audiences], calls, {
      grantAccess: async () => {
        throw refusal;
      },
    });
    try {
      for (const audience of audiences) ui.state.edit((draft) => removeRow(draft, ui.row(audience)));
      ui.state.edit((draft) => setLevel(draft, ui.row(ben), { permission: "write" }));
      ui.state.edit((draft) => addPrincipal(draft, dora, { displayName: "Dora" }, { permission: "read" }));
      await ui.state.save();
      expect(calls).toEqual([`update ${ben.id}`]);
      expect(ui.state.changes().map((change) => change.kind)).toEqual(["remove", "remove", "remove", "add"]);
    } finally {
      ui.dispose();
    }
  });

  test("the removal of a denial gives access: a refused one holds back the others, and it is never held back itself", async () => {
    const denied: AccessEntry = { ...ben, permission: "none" };
    for (const refused of ["denial", "grant"] as const) {
      const calls: string[] = [];
      const ui = setup([anna, denied, carla], calls, {
        grantAccess: async (principal, permission) => {
          if (refused === "grant") throw refusal;
          return { id: "saved", principal, permission, createdAt: "2026-12-05T00:00:00.000Z" };
        },
        revokeAccess: async (id) => {
          if (refused === "denial" && id === denied.id) throw refusal;
          calls.push(`revoke ${id}`);
        },
      });
      try {
        ui.state.edit((draft) => addPrincipal(draft, dora, { displayName: "Dora" }, { permission: "admin" }));
        ui.state.edit((draft) => removeRow(draft, ui.row(denied)));
        ui.state.edit((draft) => removeRow(draft, ui.row(anna)));
        await ui.state.save();
        expect(calls).toEqual(refused === "grant" ? [`revoke ${denied.id}`] : []);
        expect(ui.state.changes().some((change) => change.row.entry?.id === anna.id)).toBe(true);
      } finally {
        ui.dispose();
      }
    }
  });

  test("a refused removal holds nothing back", async () => {
    const calls: string[] = [];
    const ui = setup([anna, ben, carla], calls, {
      revokeAccess: async (id) => {
        if (id === ben.id) throw refusal;
        calls.push(`revoke ${id}`);
      },
    });
    try {
      ui.state.edit((draft) => removeRow(draft, ui.row(ben)));
      ui.state.edit((draft) => removeRow(draft, ui.row(carla)));
      await ui.state.save();
      expect(calls).toEqual([`revoke ${carla.id}`]);
      expect(ui.state.changes().map((change) => change.row.entry?.id)).toEqual([ben.id]);
    } finally {
      ui.dispose();
    }
  });
});
