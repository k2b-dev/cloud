import { expect, mock, test } from "bun:test";

import { isServer, render } from "solid-js/web";
import type { AccessEntry } from "@/contracts";
import { createDomTestHarness } from "../../../../../packages/ui/test/dom";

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

let stored: AccessEntry[] = [];
const revoked: string[] = [];
const updated: string[] = [];
/** Whether each read of the list wanted the service accounts of the Space itself. */
const asked: string[] = [];
// Set to hold the next list read, and to answer it with a failure.
const reads: { held: PromiseWithResolvers<void> | null; fail: boolean } = { held: null, fail: false };
type DialogProps = {
  initialEntries?: AccessEntry[];
  loadEntries: (signal: AbortSignal) => Promise<AccessEntry[]>;
  updateAccess: (accessId: string, permission: AccessEntry["permission"]) => Promise<void>;
  revokeAccess: (accessId: string) => Promise<void>;
};
let editor: DialogProps | undefined;
if (!isServer) {
  mock.module("@k2b/cloud/access/v2", () => ({
    createAccessEditor: (props: DialogProps) => {
      editor = props;
      return () => null;
    },
  }));
  mock.module("@/api/client", () => ({
    apiClient: {
      ":id": {
        access: {
          $get: async ({ query }: { query: { ownAccounts: string } }) => {
            asked.push(query.ownAccounts);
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

if (!isServer)
  test("the Space page leaves the accounts of the Space to their own section and preserves a partial save", async () => {
    const dom = createDomTestHarness();
    const { createSettings } = await import("@k2b/ui/v2");
    const { createSpaceAccess } = await import("../src/frontend/[id]/_components/edit/AccessSection");
    stored = [mia, lea, ben];
    const dispose = render(
      () => createSpaceAccess({ spaceId: "Space1", spaceName: "Launch", accessEntries: stored, settings: createSettings() })(),
      dom.root,
    );
    try {
      expect(editor!.initialEntries?.map((item) => item.id)).toEqual([mia.id, lea.id, ben.id]);
      await editor!.loadEntries(new AbortController().signal);
      expect(asked).toEqual(["false"]);
      await editor!.updateAccess(lea.id, "write");
      await expect(editor!.revokeAccess(ben.id)).rejects.toThrow();
      expect(updated).toEqual([lea.id + " write"]);
      expect(stored.find((item) => item.id === lea.id)?.permission).toBe("write");
      await editor!.revokeAccess(lea.id);
      expect(revoked).toEqual([lea.id]);
    } finally {
      dispose();
      dom.cleanup();
    }
  });
