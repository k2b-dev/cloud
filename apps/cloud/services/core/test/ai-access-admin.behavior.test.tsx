import { afterEach, describe, expect, mock, test } from "bun:test";
import type { AccessEntry } from "@k2b/cloud/contracts";
import { delegateEvents, isServer } from "solid-js/web";
import { createDomTestHarness, type DomTestHarness } from "../../../../../packages/ui/test/dom";

/**
 * The shared access dialog (`@k2b/cloud/access/v2`) is tested where it lives, in its own browser tests, including the
 * handle lookup and the level menus. Here it stands in as its props and the seams it calls on Save, so these tests
 * check what the AI administration gives it (target, entries) and what the page does with a save.
 */
type DialogProps = {
  target?: { type: string; id: string };
  initialEntries?: AccessEntry[];
  grantAccess: (principal: AccessEntry["principal"], permission: "read" | "write" | "admin") => Promise<AccessEntry>;
  updateAccess: (accessId: string, permission: "read" | "write" | "admin") => Promise<void>;
  revokeAccess: (accessId: string) => Promise<void>;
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

const entry = (id: string, name: string, permission: AccessEntry["permission"]): AccessEntry => ({
  id: `00000000-0000-4000-8000-00000000000${id}`,
  principal: { type: "user", userId: `10000000-0000-4000-8000-00000000000${id}` },
  permission,
  createdAt: "2026-11-04T00:00:00.000Z",
  displayName: name,
});
const mia = entry("1", "Mia Hoffmann", "admin");
const lea = entry("2", "Lea Schmitt", "read");
const ben = entry("3", "Ben Albers", "read");

const handle = "code-7k2q9m4xwt";
const codeAccountId = "20000000-0000-4000-8000-000000000001";
const calls: string[] = [];
const state: {
  deleteFails: boolean;
  entries: AccessEntry[];
  /** Holds the next answer of the access list until the test lets it through. */
  accessHeld: PromiseWithResolvers<void> | null;
} = { deleteFails: false, entries: [mia, lea], accessHeld: null };
/** A Skill's access routes, as the core client exposes them. */
const accessRoutes = {
  access: {
    $get: async () => {
      await state.accessHeld?.promise;
      return Response.json({ access: state.entries });
    },
    $post: async ({ json }: { json: { principal: AccessEntry["principal"]; permission: AccessEntry["permission"] } }) => {
      calls.push(`skill POST ${JSON.stringify(json)}`);
      return Response.json({ access: { ...lea, ...json, displayName: "Code von Werkstatt", serviceAccountKind: "code" } });
    },
    ":accessId": {
      $patch: async ({ param, json }: { param: { accessId: string }; json: { permission: string } }) => {
        calls.push(`skill PATCH ${param.accessId.slice(-1)} ${json.permission}`);
        return Response.json({});
      },
      $delete: async ({ param }: { param: { accessId: string } }) => {
        calls.push(`skill DELETE ${param.accessId.slice(-1)}`);
        return state.deleteFails ? Response.json({ message: "offline" }, { status: 503 }) : Response.json({});
      },
    },
  },
};
if (!isServer) {
  mock.module("@k2b/cloud/clients/core", () => ({
    coreClient: {
      accounts: {
        entities: {
          $get: async ({ query }: { query: Record<string, string> }, options: { init: { signal: AbortSignal } }) => {
            expect(options.init.signal).toBeInstanceOf(AbortSignal);
            expect(query).toMatchObject({ kinds: "service_account", service_account_kinds: "code" });
            // The platform rejects names before transport; the dialog supplies the lookup target.
            expect(query.search).toBe(handle);
            calls.push(`lookup ${query.target_type} ${query.target_id} ${query.search}`);
            return Response.json({
              items:
                query.search === handle
                  ? [
                      {
                        kind: "service_account",
                        serviceAccount: {
                          id: codeAccountId,
                          kind: "code",
                          handle,
                          name: "Code von Werkstatt",
                          status: "active",
                        },
                      },
                    ]
                  : [],
            });
          },
        },
      },
      admin: {
        core: {
          "ai-skills": {
            ":skillId": accessRoutes,
          },
        },
      },
    },
  }));
}

/** happy-dom has no Popover API; the actions menu opens through it. */
const installPopoverApi = (dom: DomTestHarness) => {
  const prototype = dom.window.HTMLElement.prototype as unknown as Record<string, unknown>;
  const open = new WeakSet<object>();
  const matches = prototype.matches as (this: Element, selector: string) => boolean;
  Object.assign(prototype, {
    matches(this: Element, selector: string) {
      return selector === ":popover-open" ? open.has(this) : matches.call(this, selector);
    },
    showPopover(this: object) {
      open.add(this);
    },
    hidePopover(this: object) {
      open.delete(this);
    },
    togglePopover(this: object) {
      if (open.has(this)) open.delete(this);
      else open.add(this);
    },
    scrollIntoView() {},
  });
};

/** Waits for the condition; the test's own timeout bounds it. */
const until = async (condition: () => boolean) => {
  while (!condition()) await Bun.sleep(10);
};

describe("AI administration access", () => {
  if (isServer) {
    test.skip("runs with browser export conditions", () => {});
    return;
  }
  let cleanup = async () => {};
  afterEach(async () => {
    await cleanup();
    calls.length = 0;
    state.deleteFails = false;
    state.entries = [mia, lea];
    state.accessHeld = null;
  });

  const setup = async (options: { waitForDialog?: boolean } = {}) => {
    const dom = createDomTestHarness();
    dom.document.documentElement.lang = "en";
    installPopoverApi(dom);
    delegateEvents(["click", "input"], dom.document);
    const { openSkillAccess } = await import("../src/pages/admin/ai/content-access");
    // The screen's deed: its "Permissions" button opens the dialog and reads the page again when this resolves true.
    const leave = new AbortController();
    let failure: unknown = null;
    const saved = openSkillAccess({ shortId: "skill-1", name: "Triage" }, "en", leave.signal).catch((error: unknown) => {
      failure = error;
      return false;
    });
    const dialog = () => dialogs.find((opened) => opened.open);
    cleanup = async () => {
      dialog()?.close(false);
      leave.abort();
      await saved;
      dialogs.length = 0;
      dom.cleanup();
    };
    if (options.waitForDialog !== false) await until(() => dialog() !== undefined);
    return { dialog, saved, failure: () => failure, leave: () => leave.abort() };
  };

  test("a Skill finds by Kennung, adds a service-account row and saves its UUID", async () => {
    const ui = await setup();
    // the dialog looks handles up against this resource; Core checks Manage there
    expect(ui.dialog()!.props.target).toEqual({ type: "core.ai.skill", id: "skill-1" });
    expect(ui.dialog()!.props.initialEntries?.map((item) => item.id)).toEqual([mia.id, lea.id]);
    expect(calls).toEqual([]);
    // Save adds the account the handle found, at Edit, by its UUID
    await ui.dialog()!.props.grantAccess({ type: "service_account", serviceAccountId: codeAccountId }, "write");
    ui.dialog()!.close(true);
    expect(await ui.saved).toBe(true);
    expect(calls.at(-1)).toBe(
      `skill POST ${JSON.stringify({ principal: { type: "service_account", serviceAccountId: codeAccountId }, permission: "write" })}`,
    );
  });

  test("a Skill's dialog saves a change on Save", async () => {
    const ui = await setup();
    expect(calls).toEqual([]);
    await ui.dialog()!.props.updateAccess(lea.id, "write");
    ui.dialog()!.close(true);
    expect(calls).toEqual(["skill PATCH 2 write"]);
    expect(await ui.saved).toBe(true);
  });

  test("a save that fails halfway and is discarded still refreshes the page", async () => {
    state.entries = [mia, lea, ben];
    state.deleteFails = true;
    const ui = await setup();
    await ui.dialog()!.props.updateAccess(lea.id, "write");
    await expect(ui.dialog()!.props.revokeAccess(ben.id)).rejects.toThrow();
    expect(calls).toEqual(["skill PATCH 2 write", "skill DELETE 3"]);
    // the person discards the rest; the dialog closes without a full save
    ui.dialog()!.close(false);
    expect(await ui.saved).toBe(true);
  });

  test("a page that changes while the list loads gets no dialog and no error", async () => {
    state.accessHeld = Promise.withResolvers<void>();
    const held = state.accessHeld;
    const ui = await setup({ waitForDialog: false });
    ui.leave();
    held.resolve();
    expect(await ui.saved).toBe(false);
    await Bun.sleep(30);
    expect(ui.dialog()).toBeUndefined();
    expect(ui.failure()).toBeNull();
  });

  test("a Skill's dialog refreshes nothing when it closes unchanged", async () => {
    const ui = await setup();
    ui.dialog()!.close(false);
    expect(await ui.saved).toBe(false);
    expect(calls).toEqual([]);
  });
});
