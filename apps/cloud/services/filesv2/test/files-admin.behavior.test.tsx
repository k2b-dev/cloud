import { afterAll, afterEach, describe, expect, mock, test } from "bun:test";
import { createComponent, createSignal } from "solid-js";
import { delegateEvents, isServer, render } from "solid-js/web";
import { createDomTestHarness } from "../../../../../packages/ui/test/dom";
import type { AdminBrowseResult, AdminResult, ArchiveEntry, FileEntry, InventoryEntry, RootSummary } from "../src/contracts";
import type { AdminLocation } from "../src/frontend/admin-location";

// The Files administration on UI v2 with its islands running: every view is a page the server renders, so a deed
// sends one request and then reads the page again (refreshCurrentPath). The test answers the requests itself.
// Native JSX handlers install delegated listeners while the screens' modules are evaluated.
const moduleDom = isServer ? undefined : createDomTestHarness();
afterAll(() => moduleDom?.cleanup());
const requests: Array<{ kind: string; input: unknown; signal: AbortSignal; resolve: (response: Response) => void }> = [];
let refreshes = 0;
let onRefresh: (() => void) | undefined;
if (!isServer) {
  const request = (kind: string) => (input: unknown, options?: { init?: { signal?: AbortSignal } }) =>
    new Promise<Response>((resolve) =>
      requests.push({ kind, input: structuredClone(input), signal: options?.init?.signal ?? new AbortController().signal, resolve }),
    );
  mock.module("../src/api/client", () => ({
    apiClient: {
      admin: {
        adopt: { $post: request("adopt") },
        root: { refresh: { $post: request("root-refresh") }, rebuild: { $post: request("root-rebuild") } },
        operations: { ":id": { retry: { $post: request("retry") } } },
        directories: {
          create: { $post: request("create") },
          archive: { $post: request("archive") },
          retire: { $post: request("retire") },
          delete: { $post: request("delete") },
        },
        archives: { ":id": { restore: { $post: request("restore") }, $delete: request("delete-archive") } },
        entries: { $delete: request("delete-entry") },
        versions: { $get: request("versions"), $delete: request("delete-version") },
        download: { $post: request("download") },
        shares: { ":id": { revoke: { $post: request("share-revoke") } } },
        "machine-storage": {
          $post: request("machine-create"),
          ":id": { grants: { $post: request("grant"), ":accessId": { $delete: request("revoke") } } },
        },
      },
    },
  }));
  const nav = await import("@k2b/ssr/nav");
  mock.module("@k2b/ssr/nav", () => ({
    ...nav,
    refreshCurrentPath: () => {
      refreshes++;
      onRefresh?.();
    },
  }));
}
// Load the island after the module mocks. A cold bundle belongs to setup, outside the first interaction's timeout.
const admin = isServer ? undefined : await import("../src/frontend/admin-v2/FilesAdmin.island");
const flush = async () => {
  for (let i = 0; i < 24; i++) await Promise.resolve();
};
const settle = async () => {
  await flush();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await flush();
};
const buttonNamed = (root: ParentNode, label: string) =>
  [...root.querySelectorAll<HTMLButtonElement>("button")].find((element) => element.textContent?.trim() === label);
const nav = { title: "Administration", icon: "settings", groups: [] };
/** The dialog on top: a v2 Dialog, or the question of confirm. */
const lastDialog = (dom: { document: Document }) =>
  [...dom.document.querySelectorAll<HTMLElement>('[data-k2-part="Dialog"], [role="dialog"], [role="alertdialog"]')].at(-1)!;
const clock = { now: "2026-11-30T09:40:00.000Z", dateConfig: { locale: "en", timeZone: "Europe/Berlin" } };
const row = (patch: Partial<InventoryEntry> & Pick<InventoryEntry, "name">): InventoryEntry => ({
  identityId: `${patch.name}-id`,
  backend: "filegate",
  baseId: null,
  operationId: null,
  area: "cloud",
  kind: "users",
  displayName: "Alice Example",
  path: `users/${patch.name}`,
  status: "existing",
  reason: null,
  uid: null,
  gid: null,
  actions: { create: false, adopt: false, browse: true, archive: false, delete: false, retire: false },
  ...patch,
});

describe("Files administration on UI v2", () => {
  if (!admin) {
    test.skip("requires the package DOM runner", () => {});
    return;
  }
  let cleanup = async () => {};
  afterEach(async () => {
    await cleanup();
    await settle();
    requests.length = 0;
    refreshes = 0;
    onRefresh = undefined;
  });
  const mount = (view: () => ReturnType<typeof createComponent>) => {
    const dom = createDomTestHarness();
    dom.root.className = "k2b-ui";
    delegateEvents(["click"]);
    const dispose = render(view, dom.root);
    cleanup = async () => {
      try {
        dispose();
        await dom.settlePopupTimers();
      } finally {
        await dom.cleanup();
      }
    };
    return dom;
  };
  const storages = async (options: {
    items?: InventoryEntry[];
    next?: string;
    location?: Partial<AdminLocation>;
    root?: Partial<RootSummary> | null;
    issue?: string | null;
    archives?: ArchiveEntry[];
    browse?: AdminBrowseResult | null;
  }) => {
    const { default: Storages } = await import("../src/frontend/admin-v2/Storages");
    const { result, people } = await import("../src/frontend/admin-v2/files-admin.fixture");
    const { AdminLocationSchema } = await import("../src/frontend/admin-location");
    const base = result(options.items ?? people);
    const data: AdminResult = {
      ...base,
      issue: options.issue ?? null,
      next: options.next ?? null,
      root: options.root === null ? null : { ...base.root!, ...options.root },
    };
    const dom = mount(() =>
      createComponent(Storages, {
        nav,
        clock,
        location: AdminLocationSchema.parse(options.location ?? {}),
        result: data,
        archives: options.archives ? { items: options.archives, next: null } : null,
        browse: options.browse ?? null,
      }),
    );
    await flush();
    return dom;
  };
  const text = (dom: ReturnType<typeof mount>) => dom.document.body.textContent ?? "";

  test("a pending revocation stays busy when another revocation refreshes the share objects", async () => {
    const { shareStates, shares } = await import("../src/frontend/admin-v2/files-admin.fixture");
    const initial = shareStates.freigaben!();
    const [data, setData] = createSignal(initial);
    const dom = mount(() =>
      createComponent(admin.default, {
        nav,
        clock,
        get data() {
          return data();
        },
      }),
    );
    const revokeButton = (title: string) => {
      const row = [...dom.root.querySelectorAll("tbody tr")].find((row) => row.textContent?.includes(title))!;
      return buttonNamed(row, "Revoke")!;
    };
    const first = shares[0]!;
    const second = shares[1]!;
    const original = revokeButton(first.title);
    for (const share of [first, second]) {
      revokeButton(share.title).click();
      await settle();
      buttonNamed(lastDialog(dom), "Revoke")!.click();
      await settle();
    }
    expect(requests.map((request) => request.input)).toEqual([{ param: { id: first.id } }, { param: { id: second.id } }]);
    expect(original.getAttribute("aria-busy")).toBe("true");
    onRefresh = () => {
      const refreshed = structuredClone(initial);
      if (refreshed.view !== "shares") throw new Error("Expected the shares fixture");
      refreshed.shares.items.find((share) => share.id === second.id)!.state = "revoked";
      setData(refreshed);
    };
    requests[1]!.resolve(Response.json({}));
    await settle();
    expect(refreshes).toBe(1);
    const refreshedButton = revokeButton(first.title);
    expect(refreshedButton).not.toBe(original);
    expect(refreshedButton.getAttribute("aria-busy")).toBe("true");
    refreshedButton.click();
    await settle();
    expect(dom.document.querySelector('[role="alertdialog"]')).toBeNull();
    expect(requests).toHaveLength(2);
    requests[0]!.resolve(Response.json({}));
    await settle();
    expect(refreshes).toBe(2);
  });

  test("the detail of a revoked link without an end says that it is revoked, as the list does", async () => {
    const { shareStates, shares } = await import("../src/frontend/admin-v2/files-admin.fixture");
    const initial = shareStates.freigaben!();
    if (initial.view !== "shares") throw new Error("Expected shares");
    const ended = { ...shares[0]!, state: "revoked" as const, expiresAt: null };
    const items = initial.shares.items.map((share) => (share.id === ended.id ? ended : share));
    const dom = mount(() =>
      createComponent(admin.default, {
        nav,
        clock,
        data: { ...initial, shares: { ...initial.shares, items }, location: { ...initial.location, open: ended.id } },
      }),
    );
    await settle();
    const detail = dom.root.querySelector(".fa-det")!;
    expect(detail.textContent).toContain("Revoked");
    expect(detail.textContent).not.toContain("no expiry");
  });

  test("a failed share revocation retries its confirmed share after the detail closes", async () => {
    const { shareStates, shares } = await import("../src/frontend/admin-v2/files-admin.fixture");
    const initial = shareStates.freigaben!();
    if (initial.view !== "shares") throw new Error("Expected shares");
    const [data, setData] = createSignal<typeof initial>({ ...initial, location: { ...initial.location, open: shares[0]!.id } });
    const dom = mount(() =>
      createComponent(admin.default, {
        nav,
        clock,
        get data() {
          return data();
        },
      }),
    );
    buttonNamed(dom.root, "Revoke link")!.click();
    await settle();
    buttonNamed(lastDialog(dom), "Revoke")!.click();
    await settle();
    const detail = dom.root.querySelector(".fa-det")!;
    const closeButton = detail.querySelector<HTMLAnchorElement>('a[aria-label="Close"]')!;
    closeButton.focus();
    setData({ ...data(), shares: { ...initial.shares, items: initial.shares.items.map((share) => ({ ...share })) } });
    await settle();
    expect(dom.root.querySelector(".fa-det")).toBe(detail);
    expect(dom.document.activeElement).toBe(closeButton);
    expect(buttonNamed(detail, "Revoke link")!.getAttribute("aria-busy")).toBe("true");
    setData({ ...data(), location: { ...initial.location, open: shares[1]!.id } });
    await settle();
    expect(buttonNamed(dom.root.querySelector(".fa-det")!, "Revoke link")!.getAttribute("aria-busy")).not.toBe("true");
    requests[0]!.resolve(Response.json({ code: "unavailable", message: "Offline" }, { status: 503 }));
    await settle();
    setData({ ...initial, location: { ...initial.location, open: undefined } });
    await settle();
    expect(dom.root.querySelectorAll(".fa-det")).toHaveLength(0);
    buttonNamed(dom.document, "Try again")!.click();
    await settle();
    expect(requests[1]!.input).toEqual({ param: { id: shares[0]!.id } });
    requests[1]!.resolve(Response.json({}));
    await settle();
  });

  test("the first view comes from the server and reads nothing; the figures say how far the last scan confirms them", async () => {
    const cases = [
      { observation: undefined, managed: undefined, notice: "No filesystem scan is available", checked: false },
      {
        observation: { complete: false, freshness: "observed", source: "filesystem", started: "", completed: "2026-11-30T03:10:00Z" },
        managed: true,
        notice: "The last scan was incomplete",
        checked: false,
      },
      {
        observation: { complete: true, freshness: "unknown", source: "index", started: "", completed: "2026-11-30T03:10:00Z" },
        managed: true,
        notice: "Cached index statistics do not confirm",
        checked: false,
      },
      {
        observation: { complete: true, freshness: "observed", source: "filesystem", started: "", completed: "2026-11-30T03:10:00Z" },
        managed: true,
        notice: null,
        checked: true,
      },
    ] as const;
    for (const state of cases) {
      const dom = await storages({
        root: { observation: state.observation, managed: state.managed, stableIds: state.managed, executionEnabled: false },
      });
      expect(requests).toHaveLength(0);
      expect(text(dom)).toContain(`Conflict check ${state.managed ? "on" : "unknown"}`);
      expect(text(dom)).toContain(`Stable IDs ${state.managed ? "on" : "unknown"}`);
      expect(text(dom)).toContain("Unix execution off");
      if (state.notice) expect(text(dom)).toContain(state.notice);
      else expect(dom.root.querySelector(".fa-hobs")).toBeNull();
      expect(text(dom).includes("checked ")).toBe(state.checked);
      await cleanup();
    }
  });

  test("an area that is switched off says so and leads to the settings, without a browse request or a retry", async () => {
    const dom = await storages({ issue: "area_disabled", root: null, location: { view: "archive" } });
    expect(requests).toHaveLength(0);
    expect(text(dom)).toContain("This area is switched off");
    expect(text(dom)).toContain("You can switch it on in the settings.");
    expect(text(dom)).not.toContain("Filegate cannot be reached");
    expect(buttonNamed(dom.root, "try again")).toBeUndefined();
    expect(dom.root.querySelector('a[href*="view=settings"]')).not.toBeNull();
  });

  test("the one refresh updates the root's statistics, then reads the page again", async () => {
    const dom = await storages({});
    buttonNamed(dom.root, "Check again")!.click();
    await flush();
    expect(requests.map((request) => request.kind)).toEqual(["root-refresh"]);
    expect(requests[0]!.input).toEqual({ json: { area: "cloud" } });
    expect(refreshes).toBe(0);
    requests[0]!.resolve(Response.json({}));
    await settle();
    expect(refreshes).toBe(1);
    expect(text(dom)).toContain("Done");
  });

  test("the kind of directory and the state keep a typed search in the address", async () => {
    const dom = await storages({ location: { q: "alice" } });
    const groups = [...dom.root.querySelectorAll<HTMLAnchorElement>("a")].find((link) => link.textContent?.trim() === "Groups")!;
    expect(groups.getAttribute("href")).toContain("kind=groups");
    expect(groups.getAttribute("href")).toContain("q=alice");
    expect(dom.root.querySelector<HTMLInputElement>('input[type="search"]')?.value).toBe("alice");
  });

  test("deletion takes the exact path and keeps the directory on a refusal; a pending archive says it started", async () => {
    const old = row({
      name: "old-user",
      displayName: null,
      identityId: null,
      status: "orphaned",
      locationKey: "shown-storage",
      entryId: "shown-directory",
      revision: "shown-revision",
      actions: { create: false, adopt: false, browse: true, archive: true, delete: true, retire: false },
    });
    const dom = await storages({ items: [old], location: { open: "old-user" } });
    buttonNamed(dom.root, "Delete for good")!.click();
    await settle();
    const dialog = lastDialog(dom);
    const confirm = () => buttonNamed(dialog, "Delete for good")!;
    const typed = [...dialog.querySelectorAll<HTMLInputElement>("input")].at(-1)!;
    typed.value = "users/other";
    typed.dispatchEvent(new Event("input", { bubbles: true }));
    await flush();
    expect(confirm().disabled).toBe(true);
    expect(dialog.textContent).toContain("The path does not match yet.");
    typed.value = old.path;
    typed.dispatchEvent(new Event("input", { bubbles: true }));
    await flush();
    expect(confirm().disabled).toBe(false);
    confirm().click();
    await flush();
    // The key names the storage of the shown row, so the deed cannot reach another one with the same name. The id and
    // revision name the directory as it was shown, so it cannot take what changed since.
    expect(requests[0]!.input).toEqual({
      json: {
        area: "cloud",
        kind: "users",
        name: "old-user",
        locationKey: "shown-storage",
        entryId: "shown-directory",
        revision: "shown-revision",
        confirmPath: "users/old-user",
      },
    });
    requests[0]!.resolve(Response.json({ ok: false, code: "binding_conflict", message: "Directory changed." }, { status: 409 }));
    await settle();
    expect(text(dom)).toContain("Directory changed.");
    expect(refreshes).toBe(0);

    buttonNamed(dom.root, "Archive")!.click();
    await settle();
    const archive = lastDialog(dom);
    expect([...archive.querySelectorAll<HTMLInputElement>("input")].at(-1)!.value).toBe("archive");
    buttonNamed(archive, "Archive")!.click();
    await flush();
    expect(requests[1]).toMatchObject({
      kind: "archive",
      input: { json: { name: "old-user", locationKey: "shown-storage", archivePath: "archive" } },
    });
    requests[1]!.resolve(Response.json({ id: "op", state: "pending", path: "archive/old-user" }));
    await settle();
    expect(text(dom)).toContain("Started");
    expect(refreshes).toBe(1);
  });

  test("an archive's retry sends the pending operation, not the archived record", async () => {
    const archived: ArchiveEntry = {
      id: "archive-record",
      operationId: "pending-restore",
      canRetry: true,
      area: "cloud",
      kind: "users",
      name: "old-user",
      path: "archive/old-user",
      originalPath: "users/old-user",
      state: "archived",
      createdAt: "2026-09-17T00:00:00Z",
      canRestore: false,
      canDelete: false,
    };
    const dom = await storages({ location: { view: "archive" }, archives: [archived] });
    buttonNamed(dom.root, "Try again")!.click();
    await settle();
    expect(requests).toHaveLength(0);
    buttonNamed(lastDialog(dom), "Try again")!.click();
    await flush();
    expect(requests[0]).toMatchObject({ kind: "retry", input: { param: { id: "pending-restore" } } });
  });

  test.each(["s3:next", ""])("a filtered page without matches keeps its continuation %p instead of an empty answer", async (next) => {
    const dom = await storages({ items: [], next, location: { status: "orphaned" } });
    expect(text(dom)).not.toContain("No storage in this state");
    expect(dom.root.querySelectorAll('[aria-rowcount="-1"], [aria-setsize="-1"]').length).toBeGreaterThan(0);
  });

  test("a Filegate outage keeps the directories that object storage answered for", async () => {
    const dom = await storages({ items: [row({ name: "alice", backend: "s3" })], next: "fs:", issue: "unavailable", root: null });
    expect(text(dom)).toContain("Alice Example");
  });

  test("a Filegate outage keeps the archive, which the database lists", async () => {
    const archived: ArchiveEntry = {
      id: "archive-s3",
      area: "cloud",
      kind: "users",
      operationId: null,
      canRetry: false,
      name: "former-user",
      path: "archive/former-user",
      originalPath: "users/former-user",
      state: "archived",
      createdAt: "2026-09-17T00:00:00Z",
      canRestore: true,
      canDelete: true,
    };
    const dom = await storages({ location: { view: "archive" }, archives: [archived], issue: "unavailable", root: null });
    expect(text(dom)).toContain("former-user");
    expect(text(dom)).not.toContain("Filegate cannot be reached");
  });

  test("an old name-only link never opens a different backend on a collision", async () => {
    const items = [row({ name: "alice", backend: "s3" }), row({ name: "alice" })];
    const dom = await storages({ items, location: { open: "alice" } });
    expect(dom.root.querySelectorAll(".fa-det")).toHaveLength(0);
    expect(dom.root.querySelectorAll("tr[data-sel]")).toHaveLength(0);
  });

  test("a row offers its permitted creation directly, asks first, and the open directory explains its state", async () => {
    const alice = row({
      name: "alice",
      status: "missing",
      reason: "missing",
      actions: { create: true, adopt: false, browse: false, archive: false, delete: false, retire: false },
    });
    const bob = {
      ...alice,
      name: "bob",
      identityId: null,
      displayName: null,
      path: "users/bob",
      actions: { ...alice.actions, create: false },
    };
    const dom = await storages({ items: [alice, bob], location: { open: "alice" } });
    const creates = [...dom.root.querySelectorAll<HTMLButtonElement>("button")].filter((button) => button.textContent?.trim() === "Create");
    // one in the row of alice and one in her open directory; bob may not be created
    expect(creates.length).toBeGreaterThan(0);
    expect(dom.root.querySelector("tr:has(a[href*='open=bob'])")?.textContent).not.toContain("Create");
    creates[0]!.click();
    await settle();
    expect(lastDialog(dom)?.textContent).toContain("users/alice");
    expect(requests).toHaveLength(0);
    const details = dom.root.querySelector(".fa-det")!;
    expect(details.textContent).toContain("This directory has not been created yet.");
    expect(details.textContent).toContain("Filegate system user");
    expect(details.textContent).not.toContain("unknown / unknown");
  });

  const report: FileEntry = { path: "report.txt", name: "report.txt", directory: false, size: 42, modified: "2026-09-19T12:00:00Z" };
  const browse: AdminBrowseResult = {
    locationKey: "shown-storage",
    area: "cloud",
    kind: "users",
    name: "alice",
    archiveId: null,
    basePath: "home/alice",
    path: "",
    next: null,
    versioningEnabled: true,
    items: [report, { path: "notes", name: "notes", directory: true, size: 0, modified: "2026-09-19T12:00:00Z" }],
  };
  const versions = async () => {
    const { default: Versions } = await import("../src/frontend/admin-v2/Versions");
    const [entry, setEntry] = createSignal<FileEntry | undefined>(report);
    const dom = mount(() =>
      createComponent(Versions, {
        browse,
        get entry() {
          return entry();
        },
        onClose: () => setEntry(undefined),
        clock,
      }),
    );
    await flush();
    return { dom, close: () => setEntry(undefined), open: setEntry };
  };

  test("a deletion sends the file as it was shown, and the page reads again when the file has changed since", async () => {
    const { storageActions } = await import("../src/frontend/admin-v2/actions");
    const remove = () => storageActions("Failed").deleteEntry(browse, { ...report, entryId: "shown-file", revision: "shown-revision" });
    const refuse = async (code: string) => {
      const refused = remove().catch((error: unknown) => error);
      await flush();
      requests.at(-1)!.resolve(Response.json({ ok: false, code, message: "Refused in the server's words." }, { status: 409 }));
      expect(await refused).toMatchObject({ message: "Refused in the server's words.", code });
    };
    await refuse("operation_pending");
    expect(requests[0]).toMatchObject({
      kind: "delete-entry",
      input: { json: { path: "report.txt", locationKey: "shown-storage", entryId: "shown-file", revision: "shown-revision" } },
    });
    expect(refreshes).toBe(0);
    for (const [index, code] of ["source_changed", "binding_changed", "location_key_required"].entries()) {
      await refuse(code);
      expect(refreshes).toBe(index + 1);
    }
  });

  test("changing the version file removes every discarded row from the pending DOM", async () => {
    const { dom, open } = await versions();
    requests[0]!.resolve(
      Response.json([
        {
          id: "old-version",
          created: "2026-09-19T12:00:00Z",
          size: 42,
          pinned: false,
          comment: "Discarded comment",
          author: "Discarded author",
        },
        {
          id: "old-version-2",
          created: "2026-09-18T12:00:00Z",
          size: 43,
          pinned: true,
          comment: "Earlier comment",
          author: "Earlier author",
        },
      ]),
    );
    await flush();
    expect(lastDialog(dom)?.textContent).toContain("Discarded comment");
    open({ ...report, name: "new.txt", path: "new.txt" });
    await flush();
    const dialog = lastDialog(dom)!;
    expect(dialog.textContent).not.toContain("Discarded comment");
    expect(dialog.textContent).not.toContain("Discarded author");
    expect(dialog.textContent).not.toContain("Earlier comment");
    expect(dialog.textContent).not.toContain("Earlier author");
    const pending = dialog.querySelector('.fa-events[aria-busy="true"]');
    expect(pending?.querySelectorAll('[data-k2-part="Digest.Entry"]')).toHaveLength(0);
    expect(pending?.querySelectorAll('[aria-hidden="true"][inert] [data-k2-part="Loading"] [data-timeline]')).toHaveLength(2);
    expect(pending?.querySelector("button")).toBeNull();
    expect(requests[1]!.input).toMatchObject({ query: { path: "new.txt" } });
    requests[1]!.resolve(Response.json([]));
    await flush();
    expect(dialog.textContent).toContain("This file has no saved versions.");
  });

  test("a version is deleted for good only with the file's full path, and the list reads again after it", async () => {
    const { dom } = await versions();
    const locator = { area: "cloud", kind: "users", name: "alice", path: "report.txt", locationKey: "shown-storage" };
    expect(requests[0]!.input).toEqual({ query: locator });
    expect(lastDialog(dom).querySelector('.fa-events[aria-busy="true"]')).not.toBeNull();
    // while the rows load only the version history waits; the path is known and stands whole, never as a loading placeholder
    const path = lastDialog(dom).querySelector('[data-k2-part="Facts"]')!;
    expect(path.getAttribute("aria-busy")).toBeNull();
    expect(path.querySelector("[data-mono]")!.textContent).toBe("home/alice/report.txt");
    requests[0]!.resolve(
      Response.json([{ id: "v1", created: "2026-09-19T12:00:00Z", size: 42, pinned: false, comment: "Old draft", author: "Alice" }]),
    );
    await flush();
    const dialog = lastDialog(dom);
    expect(dialog.textContent).toContain("Old draft");
    dialog.querySelector<HTMLButtonElement>('button[aria-label^="Delete the version of"]')!.click();
    await flush();
    expect(dialog.querySelector('[data-k2-part="Digest.Entry"][data-selected]')?.textContent).toContain("Old draft");
    const primary = () => buttonNamed(dialog, "Delete for good")!;
    const typed = [...dialog.querySelectorAll<HTMLInputElement>("input")].at(-1)!;
    typed.value = "report.txt";
    typed.dispatchEvent(new Event("input", { bubbles: true }));
    await flush();
    expect(primary().disabled).toBe(true);
    expect(dialog.textContent).toContain("The path does not match yet.");
    typed.value = "home/alice/report.txt";
    typed.dispatchEvent(new Event("input", { bubbles: true }));
    await flush();
    primary().click();
    await flush();
    expect(requests[1]!.input).toEqual({ json: { ...locator, id: "v1", confirmPath: "home/alice/report.txt" } });
    requests[1]!.resolve(Response.json({ deleted: true }));
    await settle();
    expect(requests[2]!.kind).toBe("versions");
    requests[2]!.resolve(Response.json([]));
    await settle();
    expect(dialog.textContent).toContain("This file has no saved versions.");
    expect(dialog.textContent).not.toContain("Old draft");
  });

  test.each([false, true])(
    "a failed version deletion retries its agreed target after selecting another or cancelling (%s)",
    async (cancel) => {
      const { dom } = await versions();
      requests[0]!.resolve(
        Response.json([
          { id: "version-a", created: "2026-09-19T12:00:00Z", size: 42, pinned: false, comment: "A", author: "Alice" },
          { id: "version-b", created: "2026-09-18T12:00:00Z", size: 43, pinned: false, comment: "B", author: "Alice" },
        ]),
      );
      await settle();
      const dialog = lastDialog(dom);
      const trash = () => [...dialog.querySelectorAll<HTMLButtonElement>('button[aria-label^="Delete the version of"]')];
      trash()[0]!.click();
      await settle();
      const input = dialog.querySelector<HTMLInputElement>("input")!;
      input.value = "home/alice/report.txt";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      buttonNamed(dialog, "Delete for good")!.click();
      await settle();
      const agreed = requests[1]!.input;
      requests[1]!.resolve(Response.json({ code: "unavailable", message: "Deletion offline" }, { status: 503 }));
      await settle();
      if (cancel) buttonNamed(dialog, "Cancel")!.click();
      else trash()[1]!.click();
      await settle();
      buttonNamed(dom.document, "Try again")!.click();
      await settle();
      expect(requests[2]?.kind).toBe("delete-version");
      expect(requests[2]?.input).toEqual(agreed);
      expect(requests[2]?.input).toMatchObject({ json: { id: "version-a", confirmPath: "home/alice/report.txt" } });
      requests[2]!.resolve(Response.json({ code: "unavailable", message: "Still offline" }, { status: 503 }));
      await settle();
    },
  );

  test("the versions show a failed read in safe words with a retry, and closing cancels a pending read", async () => {
    const { dom, close } = await versions();
    requests[0]!.resolve(Response.json({ ok: false, code: "unavailable", message: "private backend detail" }, { status: 503 }));
    await settle();
    const dialog = lastDialog(dom);
    expect(dialog.textContent).not.toContain("private backend detail");
    expect(dialog.textContent).toContain("The versions could not be loaded.");
    buttonNamed(dialog, "Retry")!.click();
    await flush();
    expect(requests[1]!.signal.aborted).toBe(false);
    close();
    await flush();
    expect(requests[1]!.signal.aborted).toBe(true);
  });

  test.each([false, true])("closing versions before a successful delete or its retry never waits for a paused read (%s)", async (retry) => {
    const { dom, close, open } = await versions();
    const version = { id: "version-a", created: "2026-09-19T12:00:00Z", size: 42, pinned: false, comment: "A", author: "Alice" };
    requests[0]!.resolve(Response.json([version]));
    await settle();
    const dialog = lastDialog(dom);
    dialog.querySelector<HTMLButtonElement>('button[aria-label^="Delete the version of"]')!.click();
    await settle();
    const input = dialog.querySelector<HTMLInputElement>("input")!;
    input.value = "home/alice/report.txt";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    buttonNamed(dialog, "Delete for good")!.click();
    await settle();
    if (retry) {
      requests[1]!.resolve(Response.json({ code: "unavailable", message: "Deletion offline" }, { status: 503 }));
      await settle();
    }
    close();
    await settle();
    if (retry) {
      buttonNamed(dom.document, "Try again")!.click();
      await settle();
      expect(requests[2]!.input).toEqual(requests[1]!.input);
    }
    requests.at(-1)!.resolve(Response.json({ deleted: true }));
    await settle();
    expect(buttonNamed(dom.document, "Try again")).toBeUndefined();
    expect(requests.map((request) => request.kind)).toEqual(
      retry ? ["versions", "delete-version", "delete-version"] : ["versions", "delete-version"],
    );
    open(report);
    await settle();
    requests.at(-1)!.resolve(Response.json([version]));
    await settle();
    expect(lastDialog(dom).querySelector<HTMLButtonElement>('button[aria-label^="Delete the version of"]')!.disabled).toBe(false);
  });

  test("a saved version deletion keeps rows mounted during its quiet refresh and reports a failed refresh", async () => {
    const { dom } = await versions();
    const version = { id: "v1", created: "2026-09-19T12:00:00Z", size: 42, pinned: false, comment: "Old draft", author: "Alice" };
    requests[0]!.resolve(Response.json([version]));
    await flush();
    const dialog = lastDialog(dom);
    const row = dialog.querySelector('[data-k2-part="Digest.Entry"]');
    expect(row?.textContent).toContain("Old draft");
    dialog.querySelector<HTMLButtonElement>('button[aria-label^="Delete the version of"]')!.click();
    const typed = [...dialog.querySelectorAll<HTMLInputElement>("input")].at(-1)!;
    typed.value = "home/alice/report.txt";
    typed.dispatchEvent(new Event("input", { bubbles: true }));
    buttonNamed(dialog, "Delete for good")!.click();
    await flush();
    requests[1]!.resolve(Response.json({ deleted: true }));
    await settle();
    expect(dialog.querySelector('[data-k2-part="Digest.Entry"]')).toBe(row);
    expect(dialog.querySelector('[data-k2-part="Loading"]')).toBeNull();
    expect(dialog.querySelector<HTMLButtonElement>('button[aria-label^="Delete the version of"]')!.disabled).toBe(true);
    requests[2]!.resolve(Response.json({ code: "unavailable", message: "private detail" }, { status: 503 }));
    await settle();
    expect(dialog.textContent).toContain("Old draft");
    const notice = dialog.querySelector('[data-k2-part="Notice"]');
    expect(notice).not.toBeNull();
    expect(dialog.querySelector('[data-k2-part="Failed"]')).toBeNull();
    expect(dialog.textContent).not.toContain("private detail");
    expect(dialog.querySelector<HTMLButtonElement>('button[aria-label^="Delete the version of"]')!.disabled).toBe(false);
    buttonNamed(dialog, "Try again")!.click();
    await flush();
    expect(dialog.querySelector('[data-k2-part="Notice"]')).toBe(notice);
    expect(dialog.querySelector('[data-k2-part="Digest.Entry"]')).toBe(row);
    expect(row?.textContent).toContain("Old draft");
    expect(dialog.querySelector('[data-k2-part="Loading"]')).toBeNull();
    requests[3]!.resolve(Response.json([]));
    await settle();
    expect(dialog.textContent).toContain("This file has no saved versions.");
  });

  test("files offer their versions only while versioning is on; folders never do", async () => {
    for (const versioningEnabled of [false, true]) {
      const dom = await storages({ location: { name: "alice" }, browse: { ...browse, versioningEnabled } });
      const offered = dom.root.querySelectorAll('button[aria-label^="Versions of"]');
      expect(offered).toHaveLength(versioningEnabled ? 1 : 0);
      expect(dom.root.querySelector('button[aria-label="Versions of notes"]')).toBeNull();
      expect(requests).toHaveLength(0);
      if (versioningEnabled) {
        (offered[0] as HTMLButtonElement).click();
        await flush();
        expect(requests[0]).toMatchObject({ kind: "versions", input: { query: { name: "alice", path: "report.txt" } } });
        expect(lastDialog(dom)?.textContent).toContain("home/alice/report.txt");
      }
      await cleanup();
    }
  });
});
