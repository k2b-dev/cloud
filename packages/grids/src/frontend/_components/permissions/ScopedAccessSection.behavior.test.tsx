import { expect, mock, test } from "bun:test";
import type { AccessEntry, Principal } from "@k2b/cloud/contracts/shared";
import { isServer, render } from "solid-js/web";
import { unshadowedGrants } from "@/access-precedence";
import { precedenceScenarios, type ScenarioPrincipal } from "@/access-precedence.test-fixture";
import { createDomTestHarness, type DomTestHarness } from "../../../../../ui/test/dom";

/**
 * The shared access dialog (`@k2b/cloud/access/v2`) is tested where it lives, in its own browser tests: its rows, its
 * level menus and its search. Here it stands in as its props and the seams it calls on Save, so these tests check what
 * the base or app gives it (target, public access, warning, the precedence it counts managers by) and what the section
 * does with a save.
 */
type DialogProps = {
  target?: { type: string; id: string };
  allowPublic?: boolean;
  publicWarning?: string;
  initialEntries?: AccessEntry[];
  effectiveEntries?: (entries: readonly AccessEntry[]) => readonly AccessEntry[];
  updateAccess: (accessId: string, permission: AccessEntry["permission"]) => Promise<void>;
};
type OpenDialog = { props: DialogProps; close: (saved: boolean) => void; open: boolean };
const dialogs: OpenDialog[] = [];
if (!isServer)
  mock.module("@k2b/cloud/access/v2", () => ({
    openAccessDialog: (props: DialogProps) =>
      new Promise<boolean>((resolve) => {
        const opened: OpenDialog = {
          props,
          open: true,
          close: (saved) => {
            opened.open = false;
            resolve(saved);
          },
        };
        dialogs.push(opened);
      }),
  }));
const accessDialog = () => dialogs.find((opened) => opened.open);

const domTest = isServer ? test.skip : test;

const waitFor = async (condition: () => boolean, label: string) => {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (condition()) return;
    await Bun.sleep(10);
  }
  throw new Error(`Timed out waiting for ${label}`);
};

const manager = (id: string, displayName: string): AccessEntry => ({
  id,
  principal: { type: "user", userId: `user-${id}` },
  permission: "admin",
  createdAt: "2026-10-06T00:00:00.000Z",
  displayName,
});

/** Opens the access dialog from the section and returns it. */
const openDialog = async (dom: DomTestHarness) => {
  Array.from(dom.root.querySelectorAll<HTMLButtonElement>("button"))
    .find((button) => button.textContent?.trim() === "Edit access")!
    .click();
  await waitFor(() => accessDialog() !== undefined, "the access dialog");
  return accessDialog()!;
};

domTest("the base access section turns read-only once a saved change costs the person Manage access", async () => {
  const dom = createDomTestHarness();
  dom.document.documentElement.lang = "en";
  const originalFetch = globalThis.fetch;
  const requests: string[] = [];
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (input instanceof Request ? input.method : init?.method) ?? "GET";
      requests.push(`${method} ${new URL(url, "http://cloud.test").pathname}`);
      // Lowering their own entry left the person with Edit, and only managers may list the entries.
      if (method === "PATCH") return new Response(null, { status: 204 });
      return Response.json({ message: "You no longer have administrator access to this base." }, { status: 403 });
    },
    { preconnect: originalFetch.preconnect },
  );
  const { ScopedAccessSection } = await import("./ScopedAccessSection");
  const dispose = render(
    () => (
      <ScopedAccessSection
        scope={{ type: "base", id: "BASE01" }}
        resourceName="Projects"
        title="Base access"
        initialEntries={[manager("qdt", "Quentin Dorn"), manager("lym", "Lya Meyer")]}
        canEdit
      />
    ),
    dom.root,
  );
  const editButton = () =>
    Array.from(dom.root.querySelectorAll<HTMLButtonElement>("button")).find((button) => button.textContent?.trim() === "Edit access");
  try {
    const dialog = await openDialog(dom);
    expect(dialog.props.target).toEqual({ type: "grids.base", id: "BASE01" });
    // Save lowers Quentin to Edit
    await dialog.props.updateAccess("qdt", "write");
    dialog.close(true);
    await waitFor(() => !editButton(), "the read-only section");
    expect(requests).toEqual(["PATCH /api/grids/access/qdt", "GET /api/grids/access/by-base/BASE01"]);
    // The saved change still shows, although the list could not be read again.
    const listed = Array.from(dom.root.querySelectorAll<HTMLElement>(".group\\/access-row")).find((item) =>
      item.textContent?.includes("Quentin Dorn"),
    )!;
    expect(listed.textContent).toContain("Edit");
  } finally {
    accessDialog()?.close(false);
    dialogs.length = 0;
    dispose();
    globalThis.fetch = originalFetch;
    dom.cleanup();
  }
});

const scenarioPrincipal = ({ type, name }: ScenarioPrincipal): Principal =>
  type === "user" ? { type, userId: name } : { type, groupId: name };

for (const scenario of precedenceScenarios) {
  domTest(`the base access dialog locks exactly the rows the service refuses: ${scenario.name}`, async () => {
    const dom = createDomTestHarness();
    dom.document.documentElement.lang = "en";
    const originalFetch = globalThis.fetch;
    // Group rows load their members; the directory withholds them here.
    globalThis.fetch = Object.assign(async () => new Response(null, { status: 403 }), { preconnect: originalFetch.preconnect });
    const { ScopedAccessSection } = await import("./ScopedAccessSection");
    // the shared rule of who manages; it loads with the browser's UI, so after the page exists
    const { isManagerEntry } = await import("@k2b/cloud/access/ui");
    const entries: AccessEntry[] = scenario.grants.map((grant) => ({
      id: grant.key,
      principal: scenarioPrincipal(grant.principal),
      permission: grant.permission,
      createdAt: "2026-10-06T00:00:00.000Z",
      displayName: grant.principal.name,
    }));
    const dispose = render(
      () => (
        <ScopedAccessSection
          scope={{ type: "base", id: "BASE01" }}
          resourceName="Projects"
          title="Base access"
          initialEntries={entries}
          canEdit
        />
      ),
      dom.root,
    );
    try {
      const dialog = await openDialog(dom);
      // Every entry reaches the dialog, in the order of the entries, also when one principal has a grant and a denial.
      expect(dialog.props.initialEntries?.map((entry) => entry.id)).toEqual(entries.map((entry) => entry.id));
      // The dialog counts managers by the base's own precedence; a row is locked when removing it leaves none, which
      // is what the dialog does with the precedence it gets.
      expect(dialog.props.effectiveEntries).toBe(unshadowedGrants);
      const counted = dialog.props.effectiveEntries!;
      const locked = entries
        .filter(
          (entry) =>
            counted(entries).some((item) => item.id === entry.id && isManagerEntry(item)) &&
            !counted(entries.filter((item) => item.id !== entry.id)).some(isManagerEntry),
        )
        .map((entry) => entry.id);
      expect(locked).toEqual(scenario.locked);
    } finally {
      accessDialog()?.close(false);
      dialogs.length = 0;
      dispose();
      globalThis.fetch = originalFetch;
      dom.cleanup();
    }
  });
}

for (const scopeType of ["base", "customApp"] as const) {
  domTest(`${scopeType} access offers public access only for apps, with the app's own warning`, async () => {
    const dom = createDomTestHarness();
    dom.document.documentElement.lang = "en";
    const { ScopedAccessSection } = await import("./ScopedAccessSection");
    const dispose = render(
      () => (
        <ScopedAccessSection
          scope={scopeType === "base" ? { type: "base", id: "SCOPE01" } : { type: "customApp", id: "SCOPE01", baseId: "BASE01" }}
          resourceName="Projects"
          title="Access"
          initialEntries={[]}
          canEdit
        />
      ),
      dom.root,
    );
    try {
      const dialog = await openDialog(dom);
      // People, groups and machine accounts are found by the base's target; Core checks Manage there.
      expect(dialog.props.target).toEqual({ type: "grids.base", id: scopeType === "base" ? "SCOPE01" : "BASE01" });
      // Only apps can be public, and a public app also accepts what it publishes, so its warning says so.
      expect(dialog.props.allowPublic).toBe(scopeType === "customApp");
      if (scopeType === "customApp") expect(dialog.props.publicWarning).toContain("send what it publishes, such as forms");
      else expect(dialog.props.publicWarning).toBeUndefined();
    } finally {
      accessDialog()?.close(false);
      dialogs.length = 0;
      dispose();
      dom.cleanup();
    }
  });
}
