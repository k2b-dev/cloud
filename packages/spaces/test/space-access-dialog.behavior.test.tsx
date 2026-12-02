import { describe, expect, mock, spyOn, test } from "bun:test";
import { createComponent } from "solid-js";
import { delegateEvents, isServer, render } from "solid-js/web";
import type { AccessEntry } from "@/contracts";
import { createDomTestHarness } from "../../ui/test/dom";

const entry = (id: string, name: string, permission: AccessEntry["permission"], extra: Partial<AccessEntry> = {}): AccessEntry => ({
  id: `00000000-0000-4000-8000-00000000000${id}`,
  principal: { type: "user", userId: `10000000-0000-4000-8000-00000000000${id}` },
  permission,
  createdAt: "2026-11-03T00:00:00.000Z",
  displayName: name,
  ...extra,
});
const mia = entry("1", "Mia Hoffmann", "admin");
const lea = entry("2", "Lea Schmitt", "read");
const ben = entry("4", "Ben Albers", "read");
const key = entry("3", "Launch API keys", "admin", {
  principal: { type: "service_account", serviceAccountId: "20000000-0000-4000-8000-000000000003" },
  serviceAccountKind: "resource_bound",
});

let stored: AccessEntry[] = [];
const revoked: string[] = [];
const updated: string[] = [];
// Set to hold the next list read, and to answer it with a failure.
const reads: { held: PromiseWithResolvers<void> | null; fail: boolean } = { held: null, fail: false };
/**
 * The shared access dialog (`@k2b/cloud/access/v2`) is tested where it lives, in its own browser tests. Here it stands
 * in as the seams it calls on Save, so these tests check what the space does with them: the list it reads afterwards,
 * the workspace it tells, and what it says when a read fails.
 */
type DialogProps = {
  initialEntries?: AccessEntry[];
  updateAccess: (accessId: string, permission: AccessEntry["permission"]) => Promise<void>;
  revokeAccess: (accessId: string) => Promise<void>;
};
const dialogs: { props: DialogProps; close: (saved: boolean) => void }[] = [];
if (!isServer) {
  mock.module("@k2b/cloud/access/v2", () => ({
    openAccessDialog: (props: DialogProps) => new Promise<boolean>((close) => dialogs.push({ props, close })),
    // The settings' key list comes from the same module; these tests never draw it.
    ResourceApiKeys: () => null,
  }));
  mock.module("@/api/client", () => ({
    apiClient: {
      ":id": {
        access: {
          $get: async () => {
            const held = reads.held;
            if (held) await held.promise;
            return reads.fail ? Response.json({ message: "Offline" }, { status: 503 }) : Response.json(stored);
          },
          ":accessId": {
            $patch: async ({ param, json }: { param: { accessId: string }; json: { permission: AccessEntry["permission"] } }) => {
              updated.push(`${param.accessId} ${json.permission}`);
              stored = stored.map((item) => (item.id === param.accessId ? { ...item, permission: json.permission } : item));
              return Response.json({ updated: true });
            },
            $delete: async ({ param }: { param: { accessId: string } }) => {
              if (param.accessId === ben.id) return Response.json({ message: "Offline" }, { status: 503 });
              revoked.push(param.accessId);
              stored = stored.filter((item) => item.id !== param.accessId);
              return Response.json({ revoked: true });
            },
          },
        },
      },
    },
  }));
}

const waitFor = async (condition: () => boolean, label: string) => {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (condition()) return;
    await Bun.sleep(10);
  }
  throw new Error(`Timed out waiting for ${label}`);
};

describe("Spaces settings: access", () => {
  if (isServer) {
    test.skip("runs in the dedicated browser-conditions test process", () => {});
    return;
  }

  const setup = async () => {
    const dom = createDomTestHarness();
    dom.document.documentElement.lang = "en";
    delegateEvents(["click", "input"], dom.document);
    const { prompts } = await import("@k2b/ui");
    const confirm = spyOn(prompts, "confirm").mockResolvedValue(true);
    const error = spyOn(prompts, "error").mockResolvedValue(undefined);
    const changed = mock(() => {});
    const { PermissionsSection } = await import("../src/frontend/[id]/_components/edit/AccessSection");
    const dispose = render(
      () =>
        createComponent(PermissionsSection, { spaceId: "Space1", spaceName: "Launch", accessEntries: stored, onWorkspaceChange: changed }),
      dom.root,
    );
    const button = (text: string) =>
      Array.from(dom.document.querySelectorAll<HTMLButtonElement>("button")).find((item) => item.textContent?.trim() === text);
    const dialog = () => dialogs.at(-1);
    let disposed = false;
    const disposeSection = () => {
      if (disposed) return;
      disposed = true;
      dispose();
    };
    const cleanup = () => {
      disposeSection();
      confirm.mockRestore();
      error.mockRestore();
      reads.held = null;
      reads.fail = false;
      dom.cleanup();
      dialogs.length = 0;
      revoked.length = 0;
      updated.length = 0;
    };
    return { dom, confirm, error, changed, button, dialog, disposeSection, cleanup };
  };

  test("Edit access opens the dialog without API keys; a saved removal shows in the list", async () => {
    stored = [mia, lea, key];
    const { dom, changed, button, dialog, cleanup } = await setup();
    try {
      expect(dom.root.textContent).toContain("Lea Schmitt");
      button("Edit access")!.click();
      await waitFor(() => dialog() !== undefined, "the access dialog");
      // object keys have their own tab, so the dialog gets who may use the space only
      expect(dialog()!.props.initialEntries?.map((item) => item.id)).toEqual([mia.id, lea.id]);
      await dialog()!.props.revokeAccess(lea.id);
      dialog()!.close(true);
      await waitFor(() => !dom.root.textContent?.includes("Lea Schmitt"), "the list to show the saved change");
      expect(revoked).toEqual([lea.id]);
      expect(changed).toHaveBeenCalledTimes(1);
      expect(dom.root.textContent).toContain("Mia Hoffmann");
    } finally {
      cleanup();
    }
  });

  test("a save that fails halfway and is discarded still shows what was saved", async () => {
    stored = [mia, lea, ben];
    const { dom, changed, button, dialog, cleanup } = await setup();
    try {
      button("Edit access")!.click();
      await waitFor(() => dialog() !== undefined, "the access dialog");
      await dialog()!.props.updateAccess(lea.id, "write");
      // the removal fails; the person discards what is still open, and the dialog closes without a full save
      await expect(dialog()!.props.revokeAccess(ben.id)).rejects.toThrow();
      expect(updated).toEqual([`${lea.id} write`]);
      dialog()!.close(false);
      await waitFor(() => changed.mock.calls.length === 1, "the saved change to reach the workspace");
      await waitFor(() => dom.root.textContent?.replace("Edit access", "").includes("Edit") === true, "the list to show Lea's new level");
      expect(dom.root.textContent).toContain("Ben Albers");
    } finally {
      cleanup();
    }
  });

  test("a reload that fails after the settings closed says nothing over the next page", async () => {
    stored = [mia, lea];
    const { error, button, dialog, disposeSection, cleanup } = await setup();
    try {
      button("Edit access")!.click();
      await waitFor(() => dialog() !== undefined, "the access dialog");
      const held = Promise.withResolvers<void>();
      reads.held = held;
      reads.fail = true;
      await dialog()!.props.revokeAccess(lea.id);
      dialog()!.close(true);
      await waitFor(() => revoked.length === 1, "the saved removal");
      disposeSection();
      held.resolve();
      await Bun.sleep(30);
      expect(error).not.toHaveBeenCalled();
    } finally {
      cleanup();
    }
  });
});
