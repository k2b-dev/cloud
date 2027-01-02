import { describe, expect, test } from "bun:test";
import { isServer, render } from "solid-js/web";
import { createDomTestHarness } from "../../../ui/test/dom";
import type { AccessEntry } from "../contracts/shared";

const entry = (id: string, principal: AccessEntry["principal"], permission: AccessEntry["permission"], extra: Partial<AccessEntry> = {}) =>
  ({ id, principal, permission, createdAt: "2026-11-05T00:00:00.000Z", ...extra }) satisfies AccessEntry;
const mia = entry("1", { type: "user", userId: "u1" }, "admin", { displayName: "Mia Hoffmann" });
const logistik = entry("2", { type: "group", groupId: "g1" }, "write", { displayName: "Logistik" });
const lagerbot = entry("3", { type: "service_account", serviceAccountId: "s1" }, "read", {
  displayName: "Lagerbot",
  serviceAccountOwner: "organization",
});
const code = (id: string) =>
  entry(id, { type: "service_account", serviceAccountId: `c${id}` }, "write", {
    displayName: `Code ${id}`,
    serviceAccountOwner: "code",
  });
const apiKey = entry("6", { type: "service_account", serviceAccountId: "k1" }, "read", {
  displayName: "Einkauf 2027",
  serviceAccountOwner: "object",
});

describe("AccessSummary", () => {
  if (isServer) {
    test.skip("runs with browser export conditions", () => {});
    return;
  }

  const renderSummary = async (lang: string, props: import("solid-js").ComponentProps<typeof import("./AccessSummary").AccessSummary>) => {
    const dom = createDomTestHarness();
    dom.document.documentElement.lang = lang;
    const { AccessSummary } = await import("./AccessSummary");
    const dispose = render(() => <AccessSummary {...props} />, dom.root);
    const line = () => dom.root.querySelector("p")?.textContent ?? "";
    const listed = () =>
      Array.from(dom.root.querySelectorAll(".k2b-avatar-stack__row-copy")).map((row) => row.textContent?.replace(/\s+/g, " ").trim());
    return { dom, line, listed, cleanup: () => (dispose(), dom.cleanup()) };
  };

  test("counts people, groups and service accounts, General and the accounts of Code as in the mockup", async () => {
    const ui = await renderSummary("de", { entries: [mia, logistik, lagerbot, code("4"), apiKey] });
    try {
      // An object's account belongs to its API keys, which have their own section.
      expect(ui.line()).toBe("3 Personen, Gruppen und Dienstkonten · Alle angemeldeten Personen: aus · 1 Code-Konto");
      // The faces open the full list with each level, so nobody opens the editor only to read it.
      expect(ui.listed()).toEqual(["Mia HoffmannVerwalten", "LogistikBearbeiten", "LagerbotDienstkontoAnsehen"]);
      const trigger = ui.dom.root.querySelector<HTMLButtonElement>("button.k2b-avatar-stack__trigger")!;
      expect(trigger.getAttribute("aria-label")).toBe("Wer Zugriff hat: Mia Hoffmann und 2 weitere Einträge");
      // The faces are the button that opens exactly this list.
      expect(trigger.getAttribute("aria-haspopup")).toBe("dialog");
      const list = ui.dom.document.getElementById(trigger.getAttribute("aria-controls") ?? "");
      expect(list?.querySelectorAll(".k2b-avatar-stack__row-copy")).toHaveLength(3);
    } finally {
      ui.cleanup();
    }
  });

  test("an account that Cloud describes has this word, as in the dialog", async () => {
    const empfang = entry("16", { type: "service_account", serviceAccountId: "a1" }, "read", {
      displayName: "Empfang",
      serviceAccountOwner: "organization",
      serviceAccountAccess: "own",
      serviceAccountDescription: "Agent",
      serviceAccountManagedByApp: true,
    });
    const ui = await renderSummary("de", { entries: [mia, lagerbot, empfang] });
    try {
      expect(ui.listed()).toEqual(["Mia HoffmannVerwalten", "LagerbotDienstkontoAnsehen", "EmpfangAgentAnsehen"]);
    } finally {
      ui.cleanup();
    }
  });

  // N4-summary-allgemein: like the dialog, the line names General only where the resource offers it, as Mail does not.
  test("an app without All signed-in people leaves General out of the line", async () => {
    const ui = await renderSummary("de", { entries: [mia, logistik, code("4")], allowAuthenticated: false });
    try {
      expect(ui.line()).toBe("2 Personen, Gruppen und Dienstkonten · 1 Code-Konto");
    } finally {
      ui.cleanup();
    }
  });

  test("an app with All signed-in people names it, also when it is off", async () => {
    const off = await renderSummary("de", { entries: [mia], allowAuthenticated: true });
    try {
      expect(off.line()).toBe("1 Person, Gruppe oder Dienstkonto · Alle angemeldeten Personen: aus");
    } finally {
      off.cleanup();
    }
    // A grant stored before the app stopped offering it still shows, as the dialog keeps its row to turn it off.
    const stored = await renderSummary("de", { entries: [mia, entry("7", { type: "authenticated" }, "read")], allowAuthenticated: false });
    try {
      expect(stored.line()).toBe("1 Person, Gruppe oder Dienstkonto · Alle angemeldeten Personen: Ansehen");
    } finally {
      stored.cleanup();
    }
    // A stored denial is a row in the dialog too, so the line still names General, as off.
    const denied = await renderSummary("de", { entries: [mia, entry("8", { type: "authenticated" }, "none")], allowAuthenticated: false });
    try {
      expect(denied.line()).toBe("1 Person, Gruppe oder Dienstkonto · Alle angemeldeten Personen: aus");
    } finally {
      denied.cleanup();
    }
  });

  test("a part without entries is left out, and two service accounts read in the plural", async () => {
    const ui = await renderSummary("de", { entries: [mia, code("4"), code("5")] });
    try {
      expect(ui.line()).toBe("1 Person, Gruppe oder Dienstkonto · Alle angemeldeten Personen: aus · 2 Code-Konten");
    } finally {
      ui.cleanup();
    }
  });

  test("General shows its level in the app's words; denied and shadowed grants do not count", async () => {
    const signedIn = entry("7", { type: "authenticated" }, "read");
    const visitors = entry("8", { type: "public" }, "read");
    const leaDenied = entry("9", { type: "user", userId: "u2" }, "none", { displayName: "Lea Schmitt" });
    const ben = entry("10", { type: "user", userId: "u3" }, "write", { displayName: "Ben Albers" });
    const benDenied = entry("11", { type: "user", userId: "u3" }, "none", { displayName: "Ben Albers" });
    const unshadowed = (entries: readonly AccessEntry[]) => {
      const denied = new Set(entries.filter((stored) => stored.permission === "none").map((stored) => JSON.stringify(stored.principal)));
      return entries.filter((stored) => !denied.has(JSON.stringify(stored.principal)));
    };
    const ui = await renderSummary("en", {
      entries: [mia, signedIn, visitors, leaDenied, ben, benDenied],
      allowedLevels: [{ level: "read", label: "Use" }, "write", "admin"],
      effectiveEntries: unshadowed,
    });
    try {
      expect(ui.line()).toBe("1 person, group or service account · All signed-in people: Use · Public: Use");
      expect(ui.listed()).toEqual(["Mia HoffmannManage"]);
    } finally {
      ui.cleanup();
    }
  });

  test("someone with several grants counts once, at the strongest, also for General", async () => {
    const miaRead = entry("12", { type: "user", userId: "u1" }, "read", { displayName: "Mia Hoffmann" });
    const miaAssigned = entry("13", { type: "user", userId: "u1" }, "admin", { displayName: "Mia Hoffmann", scope: "assigned" });
    const signedInRead = entry("14", { type: "authenticated" }, "read");
    const signedInEdit = entry("15", { type: "authenticated" }, "write");
    const ui = await renderSummary("en", { entries: [miaRead, mia, miaAssigned, signedInRead, signedInEdit] });
    try {
      expect(ui.line()).toBe("1 person, group or service account · All signed-in people: Edit");
      expect(ui.listed()).toEqual(["Mia HoffmannManage"]);
    } finally {
      ui.cleanup();
    }
  });

  test("with nobody listed there are no faces, only the line", async () => {
    const ui = await renderSummary("en", { entries: [] });
    try {
      expect(ui.dom.root.querySelector(".k2b-avatar-stack")).toBeNull();
      expect(ui.line()).toBe("0 people, groups and service accounts · All signed-in people: off");
    } finally {
      ui.cleanup();
    }
  });
});
