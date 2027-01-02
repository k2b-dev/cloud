import { describe, expect, test } from "bun:test";
import { createRoot } from "solid-js";
import { isServer } from "solid-js/web";
import type { AccessEntry, PermissionLevel, Principal } from "../contracts/shared";
import type { AccessDialogProps } from "./AccessDialog";
import { type AccessQuestion, createAccessDialogState } from "./access-dialog-state";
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

const setup = (
  entries: AccessEntry[],
  calls: string[],
  overrides: Partial<AccessDialogProps> = {},
  ask = (_question: AccessQuestion) => true,
) => {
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
      async (question) => ask(question),
      (saved) => void closed.push(saved),
    ),
  }));
  const row = (entry: AccessEntry) => draftRows(root.state.draft()).find((shown) => shown.entry?.id === entry.id)!;
  return { ...root, closed, row };
};
const account = (id: number) => `30000000-0000-4000-8000-00000000000${id}`;
/** An entry of a service account of Anna that gives no access now. */
const resting = (id: number): AccessEntry => ({
  ...person(id, `Automat ${id}`, "write"),
  principal: { type: "service_account", serviceAccountId: account(id) },
  serviceAccountOwner: "person",
  serviceAccountOwnerName: "Anna",
  atRest: true,
});

// Carla manages too, so the server's rule about the last manager would not stop Anna's own removal.
describe("nobody loses access while new access is refused", () => {
  if (isServer) {
    test.skip("runs with browser export conditions", () => {});
    return;
  }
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
      expect(ui.state.refusal(ui.row(anna))).toBe("Still open: access is taken away only once the refused new access is saved.");
      expect(ui.state.refused()).toBe(2);
      expect(ui.state.failure()).toBe(
        "Still open: access is taken away only once the refused new access is saved. Dora · Access permissions are being updated. Try again.",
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

  test("a held back removal says so only while the refused grant is open, whatever became of an own account", async () => {
    const ui = setup([anna, carla], [], {
      grantAccess: async () => {
        throw refusal;
      },
    });
    try {
      ui.state.edit((draft) => addPrincipal(draft, dora, { displayName: "Dora" }, { permission: "admin" }));
      ui.state.edit((draft) => removeRow(draft, ui.row(anna)));
      ui.state.addOwn({ id: account(7), name: "Import" });
      await ui.state.save();
      expect(ui.state.refused()).toBe(3);
      const added = ui.state.rows().find((row) => row.display.displayName === "Dora")!;
      ui.state.edit((draft) => removeRow(draft, added));
      expect(ui.state.refusal(ui.row(anna))).toBeUndefined();
      expect(ui.state.refused()).toBe(0);
    } finally {
      ui.dispose();
    }
  });

  // Anna's own account would rest on the entry that she removes in the same save, and go with it on the next one.
  for (const refused of ["grant", "removal"] as const)
    test(`an own account waits while a removal is open, because the ${refused} was refused, and goes last on Try again`, async () => {
      let refuses = true;
      const calls: string[] = [];
      const ui = setup([anna, carla], calls, {
        grantAccess: async (principal, permission) => {
          const own = principal.type === "service_account";
          if (refuses && refused === "grant" && !own) throw refusal;
          calls.push(own ? "grant own" : "grant");
          return { id: own ? "own" : "saved", principal, permission, createdAt: "2026-12-05T00:00:00.000Z" };
        },
        revokeAccess: async (id) => {
          if (refuses && refused === "removal") throw refusal;
          calls.push(`revoke ${id}`);
        },
      });
      try {
        ui.state.edit((draft) => addPrincipal(draft, dora, { displayName: "Dora" }, { permission: "admin" }));
        ui.state.addOwn({ id: account(7), name: "Import" });
        ui.state.edit((draft) => removeRow(draft, ui.row(anna)));
        await ui.state.save();
        expect(calls).toEqual(refused === "grant" ? [] : ["grant"]);
        const own = ui.state.rows().find((row) => row.display.displayName === "Import")!;
        expect(ui.state.refusal(own)).toBe(
          "Still open: your own service account gets access only once the changes that take access away are saved.",
        );

        refuses = false;
        await ui.state.save();
        expect(calls).toEqual(["grant", `revoke ${anna.id}`, "grant own"]);
        expect(ui.closed).toEqual([true]);
      } finally {
        ui.dispose();
      }
    });

  test("a refused grant of an own account holds nothing back, because it goes last", async () => {
    const calls: string[] = [];
    const ui = setup([anna, carla], calls, {
      grantAccess: async () => {
        calls.push("grant");
        throw refusal;
      },
    });
    try {
      ui.state.addOwn({ id: account(7), name: "Import" });
      ui.state.edit((draft) => removeRow(draft, ui.row(anna)));
      await ui.state.save();
      expect(calls).toEqual([`revoke ${anna.id}`, "grant"]);
      expect(ui.state.changes().map((change) => change.kind)).toEqual(["add"]);
    } finally {
      ui.dispose();
    }
  });

  test("the reasons stay when the person goes back from the question of the next save", async () => {
    let agrees = true;
    const ui = setup(
      [anna, carla],
      [],
      {
        grantAccess: async () => {
          throw refusal;
        },
      },
      () => agrees,
    );
    try {
      ui.state.edit((draft) => addPrincipal(draft, dora, { displayName: "Dora" }, { permission: "admin" }));
      ui.state.edit((draft) => removeRow(draft, ui.row(anna)));
      await ui.state.save();
      const said = ui.state.failure();
      agrees = false;
      await ui.state.save();
      expect(ui.state.refused()).toBe(2);
      expect([ui.state.failed(), ui.state.failure()]).toEqual([true, said]);
      expect(ui.state.saving()).toBe(false);
    } finally {
      ui.dispose();
    }
  });

  test("whoever opened the dialog hears that something was saved, also when the person drops the rest", async () => {
    for (const saves of [true, false]) {
      const ui = setup([anna, ben], [], {
        grantAccess: async () => {
          throw refusal;
        },
      });
      try {
        if (saves) ui.state.edit((draft) => setLevel(draft, ui.row(ben), { permission: "write" }));
        ui.state.edit((draft) => addPrincipal(draft, dora, { displayName: "Dora" }, { permission: "read" }));
        await ui.state.save();
        expect(ui.closed).toEqual([]);
        await ui.state.dismiss();
        expect(ui.closed).toEqual([saves]);
      } finally {
        ui.dispose();
      }
    }
  });
});

describe("own service accounts in the state of the access dialog", () => {
  if (isServer) {
    test.skip("runs with browser export conditions", () => {});
    return;
  }

  test("a new account whose grant got no answer may have access; one that was never sent has none", async () => {
    const questions: string[] = [];
    let fails = true;
    const ui = setup(
      [anna],
      [],
      {
        grantAccess: async (principal, permission) => {
          if (fails) throw new Error("offline");
          return { id: "saved", principal, permission, createdAt: "2026-12-05T00:00:00.000Z" };
        },
      },
      (question) => {
        questions.push(question.body);
        return false;
      },
    );
    const sure = (name: string) => `“${name}” is one of your service accounts now, but it has no access here.`;
    const unsure =
      "“Import” is one of your service accounts now. It is not certain whether it has access here. Reload the page and look in this list.";
    try {
      ui.state.addCreated({ id: account(7), name: "Import" });
      await ui.state.dismiss();
      expect(questions.at(-1)).toContain(sure("Import"));
      await ui.state.save();
      ui.state.addCreated({ id: account(8), name: "Export" });
      await ui.state.dismiss();
      expect(questions.at(-1)).toContain(`${unsure} ${sure("Export")}`);
      ui.state.discardAll();
      expect(ui.state.createdLeftOut()).toEqual([unsure, sure("Export")]);
      // an answer makes it certain again
      ui.state.addOwn({ id: account(7), name: "Import" });
      fails = false;
      await ui.state.save();
      expect(ui.state.createdNotSaved()).toEqual([sure("Export")]);
    } finally {
      ui.dispose();
    }
  });

  test("only an active own account can be added again, and a lookup that failed is asked again with the next change", async () => {
    const original = globalThis.fetch;
    let asked = 0;
    globalThis.fetch = Object.assign(
      async (input: RequestInfo | URL) => {
        const query = new URL(String(input), "https://cloud.example.test").searchParams;
        if (query.get("service_account_owner") !== "me") return Response.json({ items: [], pagination: { total: 0 } });
        asked += 1;
        if (asked === 1) return Response.json({ message: "offline" }, { status: 503 });
        const found = [
          { id: account(5), name: "Automat 5", status: "active" },
          { id: account(6), name: "Automat 6", status: "disabled" },
        ];
        return Response.json({
          items: found.map((serviceAccount) => ({ kind: "service_account", serviceAccount })),
          pagination: { total: found.length },
        });
      },
      { preconnect: original.preconnect },
    );
    const entries = [resting(5), resting(6)];
    const ui = setup([anna, ben, ...entries], [], { ownAccounts: true });
    const yours = () => entries.map((entry) => ui.state.isYours(ui.row(entry)));
    try {
      await Bun.sleep(5);
      expect([asked, yours()]).toEqual([1, [false, false]]);
      ui.state.edit((draft) => setLevel(draft, ui.row(ben), { permission: "write" }));
      await Bun.sleep(5);
      expect([asked, yours()]).toEqual([2, [true, true]]);
      expect(entries.map((entry) => ui.state.canRenew(ui.row(entry)))).toEqual([true, false]);
      // an answer is not asked for twice
      ui.state.edit((draft) => setLevel(draft, ui.row(ben), { permission: "read" }));
      await Bun.sleep(5);
      expect(asked).toBe(2);
    } finally {
      ui.dispose();
      globalThis.fetch = original;
    }
  });

  test("an account that was added again elsewhere shows its newest entry; a pause alone stops no save", async () => {
    const [mine, other] = [resting(5), resting(6)];
    let stored: AccessEntry[] = [];
    const ui = setup([anna, mine, other], [], { loadEntries: async () => stored });
    try {
      // the draft does not touch the entry that changed
      ui.state.renew(ui.row(mine));
      stored = [anna, mine, { ...other, atRest: undefined }];
      await ui.state.verify();
      stored = [anna, { ...mine, atRest: undefined }, other];
      await expect(ui.state.verify()).rejects.toThrow("Access has changed since you opened it.");
      ui.state.discardAll();
      expect(ui.row(mine).entry?.atRest).toBeUndefined();
      expect(ui.state.changes()).toEqual([]);
    } finally {
      ui.dispose();
    }
  });
});
