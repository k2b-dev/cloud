import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import type { AccessEntry } from "@k2b/cloud/contracts";
import { type JSX, onCleanup } from "solid-js";
import { delegateEvents, isServer, render } from "solid-js/web";
import { createDomTestHarness, type DomTestHarness } from "../../../../../packages/ui/test/dom";

/**
 * The shared access dialog (`@k2b/cloud/access/v2`) is tested where it lives, in its own browser tests, including the
 * handle lookup and the level menus. Here it stands in as its props and the seams it calls on Save, so these tests
 * check what the AI administration gives it (target, the Skill's projects) and what the page does with a save.
 */
type DialogProps = {
  target?: { type: string; id: string };
  initialEntries?: AccessEntry[];
  extraSections?: JSX.Element;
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
  projectsFail: boolean;
  deleteFails: boolean;
  entries: AccessEntry[];
  /** Holds the next answer of the access list or the projects until the test lets it through. */
  accessHeld: PromiseWithResolvers<void> | null;
  projectsHeld: PromiseWithResolvers<void> | null;
} = { projectsFail: false, deleteFails: false, entries: [mia, lea], accessHeld: null, projectsHeld: null };
/** One resource's access routes, as the core client exposes them for Skills and Projects. */
const accessRoutes = (kind: string) => ({
  access: {
    $get: async () => {
      await state.accessHeld?.promise;
      return Response.json({ access: state.entries });
    },
    $post: async ({ json }: { json: { principal: AccessEntry["principal"]; permission: AccessEntry["permission"] } }) => {
      calls.push(`${kind} POST ${JSON.stringify(json)}`);
      return Response.json({ access: { ...lea, ...json, displayName: "Code von Werkstatt", serviceAccountKind: "code" } });
    },
    ":accessId": {
      $patch: async ({ param, json }: { param: { accessId: string }; json: { permission: string } }) => {
        calls.push(`${kind} PATCH ${param.accessId.slice(-1)} ${json.permission}`);
        return Response.json({});
      },
      $delete: async ({ param }: { param: { accessId: string } }) => {
        calls.push(`${kind} DELETE ${param.accessId.slice(-1)}`);
        return state.deleteFails ? Response.json({ message: "offline" }, { status: 503 }) : Response.json({});
      },
    },
  },
});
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
            ":skillId": {
              ...accessRoutes("skill"),
              projects: {
                $get: async () => {
                  await state.projectsHeld?.promise;
                  return state.projectsFail
                    ? Response.json({ message: "offline" }, { status: 503 })
                    : Response.json({ projects: [{ id: "p1", name: "Support desk" }] });
                },
              },
            },
          },
          "ai-projects": { ":projectId": accessRoutes("project") },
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
    state.projectsFail = false;
    state.deleteFails = false;
    state.entries = [mia, lea];
    state.accessHeld = null;
    state.projectsHeld = null;
  });

  const setup = async (kind: "skill" | "project", options: { waitForDialog?: boolean } = {}) => {
    const dom = createDomTestHarness();
    dom.document.documentElement.lang = "en";
    installPopoverApi(dom);
    delegateEvents(["click", "input"], dom.document);
    const { openProjectAccess, openSkillAccess } = await import("../src/pages/admin/ai/content-access");
    // The screen's deed: its "Permissions" button opens the dialog and reads the page again when this resolves true.
    const leave = new AbortController();
    let failure: unknown = null;
    const saved = (
      kind === "skill"
        ? openSkillAccess({ shortId: "skill-1", name: "Triage" }, "en", leave.signal)
        : openProjectAccess({ shortId: "project-1", name: "Support desk" }, "en", leave.signal)
    ).catch((error: unknown) => {
      failure = error;
      return false;
    });
    const dialog = () => dialogs.find((opened) => opened.open);
    /** What the dialog shows below its list, the Skill's projects, rendered as the dialog would. */
    const extras = dom.document.createElement("div");
    dom.root.append(extras);
    let disposeExtras = () => {};
    cleanup = async () => {
      disposeExtras();
      dialog()?.close(false);
      leave.abort();
      await saved;
      dialogs.length = 0;
      dom.cleanup();
    };
    if (options.waitForDialog !== false) {
      await until(() => dialog() !== undefined);
      disposeExtras = render(() => dialog()!.props.extraSections, extras);
    }
    return { dom, dialog, extras, saved, failure: () => failure, leave: () => leave.abort(), disposeExtras: () => disposeExtras() };
  };

  for (const kind of ["skill", "project"] as const) {
    test(`${kind} finds by Kennung, adds a service-account row and saves its UUID`, async () => {
      const ui = await setup(kind);
      // the dialog looks handles up against this resource; Core checks Manage there
      expect(ui.dialog()!.props.target).toEqual({ type: `core.ai.${kind}`, id: `${kind}-1` });
      expect(ui.dialog()!.props.initialEntries?.map((item) => item.id)).toEqual([mia.id, lea.id]);
      expect(calls).toEqual([]);
      // Save adds the account the handle found, at Edit, by its UUID
      await ui.dialog()!.props.grantAccess({ type: "service_account", serviceAccountId: codeAccountId }, "write");
      ui.dialog()!.close(true);
      expect(await ui.saved).toBe(true);
      expect(calls.at(-1)).toBe(
        `${kind} POST ${JSON.stringify({ principal: { type: "service_account", serviceAccountId: codeAccountId }, permission: "write" })}`,
      );
    });
  }

  test("a Skill's dialog names the projects that include it and saves a change on Save", async () => {
    const ui = await setup("skill");
    await until(() => ui.extras.textContent?.includes("Support desk") === true);
    expect(ui.extras.textContent).toContain("Access through projects");
    expect(calls).toEqual([]);
    await ui.dialog()!.props.updateAccess(lea.id, "write");
    ui.dialog()!.close(true);
    expect(calls).toEqual(["skill PATCH 2 write"]);
    expect(await ui.saved).toBe(true);
  });

  test("closing the dialog disposes its project section while its request is still pending", async () => {
    state.projectsHeld = Promise.withResolvers<void>();
    const held = state.projectsHeld;
    const ui = await import("@k2b/ui/v2");
    const Loading = ui.Loading;
    let disposed = false;
    // Keep the actual loading surface and its parts, with a sentinel in its lifecycle. Production Solid does not emit
    // warnings.
    const loading = spyOn(ui, "Loading").mockImplementation(
      Object.assign(
        (props: Parameters<typeof Loading>[0]) => {
          onCleanup(() => {
            disposed = true;
          });
          return Loading(props);
        },
        { Text: Loading.Text, Lead: Loading.Lead },
      ),
    );
    try {
      const screen = await setup("skill");
      expect(loading).toHaveBeenCalledTimes(1);
      expect(disposed).toBe(false);
      screen.disposeExtras();
      expect(disposed).toBe(true);
    } finally {
      loading.mockRestore();
      held.resolve();
    }
  });

  test("a Skill opens before its projects answer, and failed projects can be loaded again", async () => {
    state.projectsHeld = Promise.withResolvers<void>();
    state.projectsFail = true;
    const held = state.projectsHeld;
    const ui = await setup("skill");
    // the dialog is open while the projects still load
    expect(ui.dialog()).toBeDefined();
    expect(ui.extras.textContent).not.toContain("Support desk");
    held.resolve();
    await until(() => ui.extras.textContent?.includes("Could not load the projects that include this Skill.") === true);
    state.projectsHeld = null;
    state.projectsFail = false;
    ui.extras.querySelector<HTMLButtonElement>("button")!.click();
    await until(() => ui.extras.textContent?.includes("Support desk") === true);
  });

  test("a save that fails halfway and is discarded still refreshes the page", async () => {
    state.entries = [mia, lea, ben];
    state.deleteFails = true;
    const ui = await setup("skill");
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
    const ui = await setup("project", { waitForDialog: false });
    ui.leave();
    held.resolve();
    expect(await ui.saved).toBe(false);
    await Bun.sleep(30);
    expect(ui.dialog()).toBeUndefined();
    expect(ui.failure()).toBeNull();
  });

  test("a Project's dialog refreshes nothing when it closes unchanged", async () => {
    const ui = await setup("project");
    ui.dialog()!.close(false);
    expect(await ui.saved).toBe(false);
    expect(calls).toEqual([]);
  });
});
