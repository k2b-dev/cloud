import { expect, mock, test } from "bun:test";
import type { AccessDialogProps } from "@k2b/cloud/access/v2";
import type { AccessEntry } from "@k2b/cloud/contracts";
import { isServer, render } from "solid-js/web";
import { createDomTestHarness } from "../../../../../../../../../packages/ui/test/dom";
import type { Notebook } from "../sidebar/types";

let editor: AccessDialogProps | undefined;
if (!isServer)
  mock.module("@k2b/cloud/access/v2", () => ({
    AccessEditor: (props: AccessDialogProps) => {
      editor = props;
      return null;
    },
  }));
const notebook: Notebook = {
  id: "notes1",
  name: "Research",
  description: null,
  icon: "ti ti-flask",
  homepageNoteId: null,
  defaultPresentationMode: "write",
  noteDeletePermission: "write",
  defaultNoteTitleTemplate: "{{ date }}",
  createdBy: "user-id",
  createdAt: "2026-08-10T10:00:00.000Z",
  updatedAt: "2026-08-10T10:00:00.000Z",
};

const manager = (id: string, principal: AccessEntry["principal"], displayName: string, extra: Partial<AccessEntry> = {}): AccessEntry => ({
  id,
  principal,
  permission: "admin",
  displayName,
  createdAt: "2026-08-10T10:00:00.000Z",
  ...extra,
});
const person = manager("access-person", { type: "user", userId: "user-1" }, "Ada Lovelace");
const agent = manager("access-agent", { type: "service_account", serviceAccountId: "agent-1" }, "Research agent", {
  serviceAccountOwner: "organization",
});
if (!isServer)
  test("the embedded notebook editor leaves the accounts of the notebook to their own list and reports a partial save", async () => {
    const dom = createDomTestHarness();
    const { createSettings } = await import("@k2b/ui/v2");
    const { PermissionsSection } = await import("./AccessSection");
    const requests: string[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = Object.assign(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const method = init?.method ?? "GET";
        requests.push(method);
        if (method === "GET") {
          expect(String(input)).toEndWith("/notes1/access?ownAccounts=false");
          return Response.json([person, agent]);
        }
        if (method === "DELETE") return Response.json({ message: "Offline" }, { status: 503 });
        expect(String(input)).toEndWith("/notes1/access/access-person");
        return Response.json({});
      },
      { preconnect: original.preconnect },
    );
    const dispose = render(() => <PermissionsSection settings={createSettings()} notebook={notebook} />, dom.root);
    try {
      expect(editor?.target).toEqual({ type: "notebooks.notebook", id: notebook.id });
      expect((await editor!.loadEntries!(new AbortController().signal)).map((item) => item.id)).toEqual([person.id, agent.id]);
      await editor!.updateAccess(person.id, "write");
      await expect(editor!.revokeAccess(agent.id)).rejects.toThrow();
      expect(requests).toEqual(["GET", "PATCH", "DELETE"]);
    } finally {
      dispose();
      globalThis.fetch = original;
      dom.cleanup();
    }
  });
