import { expect, spyOn, test } from "bun:test";
import { isServer } from "solid-js/web";
import { createDomTestHarness } from "../../../ui/test/dom";
import type { FileProviderCaller, FileProviderSource } from "./file-providers";

const domTest = isServer ? test.skip : test;

const drive: FileProviderSource = {
  appId: "drive",
  name: "Drive",
  icon: "ti ti-folders",
  list: "folder.list",
  context: false,
  tree: false,
  recent: false,
  parts: [],
  read: "file.read",
  maxBytes: 1_000,
  save: { id: "file.save", maxBytes: 1_000 },
};
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const json = (body: unknown, status = 200) => Response.json(body, { status });

domTest("aborting while the FileSaver chunk loads resolves immediately and never opens a late dialog", async () => {
  const dom = createDomTestHarness();
  const { dialogCore } = await import("@k2b/ui");
  const reload = await import("./reload");
  const { createFileSaving } = await import("./save-files");
  const { createProviderList } = await import("./provider-list");
  const pending = Promise.withResolvers<void>();
  const loaded = Promise.withResolvers<void>();
  const load = spyOn(reload, "importOnDemand").mockImplementation(async (loader) => {
    await pending.promise;
    const module = await loader();
    loaded.resolve();
    return module;
  });
  const open = spyOn(dialogCore, "open");
  const controller = new AbortController();
  const remove = spyOn(controller.signal, "removeEventListener");
  try {
    const result = createFileSaving(createProviderList(async () => [drive])).saveFiles([{ name: "a.txt", content: new Blob(["a"]) }], {
      signal: controller.signal,
    });
    expect(load).toHaveBeenCalledTimes(1);
    controller.abort();
    // The result must settle while the import is still blocked, within one event-loop turn.
    expect(await Promise.race([result, settle().then(() => "still pending")])).toEqual([]);
    expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
    expect(open).not.toHaveBeenCalled();
    pending.resolve();
    await loaded.promise;
    await settle();
    expect(open).not.toHaveBeenCalled();
    expect(dom.document.querySelector("dialog[open]")).toBeNull();
  } finally {
    controller.abort();
    pending.resolve();
    load.mockRestore();
    open.mockRestore();
    remove.mockRestore();
    dom.cleanup();
  }
});

domTest("a failed on-demand saver load resolves no files without opening a dialog", async () => {
  const dom = createDomTestHarness();
  const { dialogCore } = await import("@k2b/ui");
  const reload = await import("./reload");
  const { createFileSaving } = await import("./save-files");
  const { createProviderList } = await import("./provider-list");
  const load = spyOn(reload, "importOnDemand").mockResolvedValue(undefined);
  const open = spyOn(dialogCore, "open");
  try {
    const saving = createFileSaving(createProviderList(async () => [drive]));
    expect(await saving.saveFiles([{ name: "a.txt", content: new Blob(["a"]) }])).toEqual([]);
    expect(load).toHaveBeenCalledTimes(1);
    expect(open).not.toHaveBeenCalled();
    expect(dom.document.querySelector("dialog[open]")).toBeNull();
  } finally {
    load.mockRestore();
    open.mockRestore();
    dom.cleanup();
  }
});

/** One provider: its root lists a base that cannot take files, inside it a writable folder with a taken name. */
const provider = () => {
  const stored = new Map<string, string>([["docs/report.pdf", "old"]]);
  const saves: { name: string; key: string | null }[] = [];
  const fetch = async (url: string | URL | Request, init?: RequestInit) => {
    const path = String(url);
    const headers = new Headers(init?.headers);
    if (path.endsWith("/streams/write")) {
      const target = headers.get("x-cloud-stream-id")!;
      stored.set(target, await new Response(init?.body).text());
      const name = target.split("/").at(-1)!;
      return json({ data: { file: { id: target, name, size: 5 } }, links: [{ rel: "open", href: "/app/drive?path=docs" }] });
    }
    const { input } = JSON.parse(String(init?.body)) as { input: Record<string, string | number> };
    if (path.endsWith("/folder.list")) {
      if (input.parent === undefined)
        return json({ data: { writable: false, items: [{ kind: "folder", id: "home", name: "Home" }], next: null } });
      if (input.parent === "home")
        return json({
          data: {
            writable: false,
            items: [
              { kind: "folder", id: "docs", name: "Docs" },
              { kind: "file", id: "x", name: "notes.txt", size: 4 },
            ],
            next: null,
          },
        });
      return json({ data: { writable: true, items: [{ kind: "file", id: "r", name: "report.pdf", size: 3 }], next: null } });
    }
    saves.push({ name: String(input.name), key: headers.get("idempotency-key") });
    const target = `${input.parent}/${input.name}`;
    if (stored.has(target)) return json({ code: "FILE_NAME_CONFLICT", message: "Taken" }, 409);
    return json({
      data: {},
      stream: {
        id: target,
        direction: "write",
        name: input.name,
        mediaType: input.mediaType,
        size: input.size,
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      },
    });
  };
  return { stored, saves, fetch };
};

const open = async (
  dom: ReturnType<typeof createDomTestHarness>,
  providers: FileProviderSource[],
  fetch?: FileProviderCaller["fetch"],
  name = "report.pdf",
) => {
  const { createFileSaving } = await import("./save-files");
  const { createProviderList } = await import("./provider-list");
  const list = createProviderList(async () => providers);
  const saving = createFileSaving(list, () => ({ locale: "en", fetch }));
  dom.document.body.dataset.k2bPrimary = "ai";
  const result = saving.saveFiles([{ name, content: new Blob(["hello"], { type: "application/pdf" }) }]);
  for (let attempt = 0; attempt < 100 && !dom.document.querySelector("dialog[open] .cloud-file-chooser"); attempt++) await Bun.sleep(10);
  await settle();
  expect(dom.document.querySelector("dialog[open]")?.getAttribute("data-k2b-primary")).toBe("blue");
  const dialog = () => dom.document.querySelector("dialog[open] .cloud-file-chooser");
  const button = (label: string) =>
    [...(dialog()?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find((element) => element.textContent?.trim() === label);
  const row = (name: string) =>
    [...(dialog()?.querySelectorAll<HTMLElement>('[role="gridcell"]') ?? [])].find((cell) => cell.textContent?.includes(name));
  const status = () => dialog()?.querySelector(".cloud-file-chooser__status")?.textContent ?? "";
  return { result, dialog, button, row, status, saving };
};

domTest("without an app that stores files, the dialog says so calmly and saves nothing", async () => {
  const dom = createDomTestHarness();
  try {
    const readOnly = { ...drive, save: undefined };
    const { result, dialog, button } = await open(dom, [readOnly]);
    expect(dialog()?.textContent).toContain("No app can store files for you");
    expect(button("Save")?.disabled).toBe(true);
    button("Cancel")?.click();
    expect(await result).toEqual([]);
  } finally {
    dom.cleanup();
  }
});

domTest("one app opens straight into its folders; Save waits for a writable folder and a taken name asks for another", async () => {
  const dom = createDomTestHarness();
  const { stored, saves, fetch } = provider();
  try {
    const { result, dialog, button, row, status, saving } = await open(dom, [drive], fetch);
    expect(saving.label("en")).toBe("Save to Drive");
    expect(saving.label("de", { name: "a.pdf" })).toBe("a.pdf in Drive speichern");
    // No source list: the path starts at Drive, and its root cannot take files.
    expect(dialog()?.querySelector(".cloud-file-chooser__crumbs")?.textContent).not.toContain("Sources");
    expect(dialog()?.querySelector("h2")?.textContent).toBe("Save “report.pdf”");
    expect(status()).toBe("Choose a folder");
    expect(button("Save")?.disabled).toBe(true);

    row("Home")?.click();
    await settle();
    expect(status()).toBe("You cannot save in this folder");
    // Files are shown, so taken names are visible, but only folders open.
    expect(row("notes.txt")?.getAttribute("aria-disabled")).toBe("true");
    row("Docs")?.click();
    await settle();
    expect(status()).toBe("Saves to Docs");

    button("Save")?.click();
    for (let attempt = 0; attempt < 20 && !dialog()?.querySelector(".cloud-file-saver__rename"); attempt++) await settle();
    const input = dialog()?.querySelector<HTMLInputElement>(".cloud-file-saver__rename input");
    expect(input?.value).toBe("report (2).pdf");
    expect(dialog()?.textContent).toContain("This name is taken");
    expect(stored.get("docs/report.pdf")).toBe("old");

    [...(dialog()?.querySelectorAll<HTMLButtonElement>(".cloud-file-saver__rename button") ?? [])][0]?.click();
    expect(await result).toEqual([{ name: "report (2).pdf", app: "Drive", href: "/app/drive?path=docs" }]);
    expect(stored.get("docs/report (2).pdf")).toBe("hello");
    // The new name got a new key; the taken one never became a second file.
    expect(saves.map((save) => save.name)).toEqual(["report.pdf", "report (2).pdf"]);
    expect(saves[0]?.key).not.toBe(saves[1]?.key);
    expect(dom.document.body.textContent).toContain("Saved report (2).pdf to Drive");
  } finally {
    dom.cleanup();
  }
});

domTest("several apps sit beside the first one's folders, a click opens another, and Cancel resolves nothing", async () => {
  const dom = createDomTestHarness();
  const { fetch } = provider();
  try {
    const vault = { ...drive, appId: "vault", name: "Vault" };
    const { result, row, saving, button } = await open(dom, [drive, vault], fetch);
    expect(saving.label("en", { all: true })).toBe("Save all to…");
    expect(button("Drive")?.getAttribute("aria-current")).toBe("true");
    expect(button("Vault")?.getAttribute("aria-current")).toBeNull();
    expect(row("Home")).toBeDefined();
    button("Vault")?.click();
    expect(button("Vault")?.getAttribute("aria-current")).toBe("true");
    expect(button("Save")?.disabled).toBe(true);
    button("Cancel")?.click();
    expect(await result).toEqual([]);
  } finally {
    dom.cleanup();
  }
});

domTest("a catalog that refused the page is asked again, so a renewed session finds its apps", async () => {
  const dom = createDomTestHarness();
  try {
    const { createFileSaving } = await import("./save-files");
    const { createProviderList } = await import("./provider-list");
    const { FileProviderError } = await import("./file-providers");
    let loads = 0;
    const list = createProviderList(async () => {
      loads++;
      if (loads === 1) throw new FileProviderError("UNAUTHORIZED", "Sign in again", 401);
      return [drive];
    });
    list.prefetch();
    await settle();
    expect(list.known()).toEqual([]);
    const { fetch } = provider();
    const saving = createFileSaving(list, () => ({ locale: "en", fetch }));
    const result = saving.saveFiles([{ name: "a.txt", content: new Blob(["a"]) }]);
    // Bounded by the test's timeout: the lazy chunk and the refreshed catalog decide when the folder shows.
    while (!dom.document.querySelector("dialog[open] [role='gridcell']")) await Bun.sleep(10);
    const dialog = dom.document.querySelector("dialog[open] .cloud-file-chooser");
    expect(loads).toBe(2);
    expect(dialog?.textContent).not.toContain("No app can store files for you");
    expect(dialog?.textContent).toContain("Home");
    expect(saving.label("en")).toBe("Save to Drive");
    [...(dialog?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find((button) => button.textContent?.trim() === "Cancel")?.click();
    expect(await result).toEqual([]);
  } finally {
    dom.cleanup();
  }
});

domTest("Save tries a failed file again: with a new key when no stream opened, with the same key once one did", async () => {
  const dom = createDomTestHarness();
  const { fetch: base, saves } = provider();
  let actionDown = true;
  let writeDown = false;
  const fetch = async (url: string | URL | Request, init?: RequestInit) => {
    const path = String(url);
    // Core freezes a key after an Action it cannot judge, so the same key would fail for good.
    if (path.endsWith("/file.save") && actionDown) {
      actionDown = false;
      writeDown = true;
      saves.push({ name: "down", key: new Headers(init?.headers).get("idempotency-key") });
      return json({ code: "APP_UNAVAILABLE", message: "Down" }, 503);
    }
    if (path.endsWith("/streams/write") && writeDown) {
      writeDown = false;
      throw new TypeError("network");
    }
    if (path.endsWith("/streams/status")) throw new TypeError("network");
    return base(url, init);
  };
  try {
    const { result, dialog, button, row } = await open(dom, [drive], fetch, "q3.pdf");
    row("Home")?.click();
    await settle();
    row("Docs")?.click();
    await settle();
    const retry = async () => {
      for (let attempt = 0; attempt < 20 && button("Save")?.disabled !== false; attempt++) await settle();
      expect(dialog()?.textContent).toContain("Could not be saved");
      button("Save")?.click();
    };
    button("Save")?.click();
    await retry();
    await retry();
    expect(await result).toEqual([{ name: "q3.pdf", app: "Drive", href: "/app/drive?path=docs" }]);
    const [first, second, third] = saves;
    expect(saves.map((save) => save.name)).toEqual(["down", "q3.pdf", "q3.pdf"]);
    expect(second?.key).not.toBe(first?.key);
    expect(third?.key).toBe(second?.key);
  } finally {
    dom.cleanup();
  }
});

domTest("a file whose receipt arrives with Cancel still counts as saved", async () => {
  const dom = createDomTestHarness();
  const { fetch: base, stored } = provider();
  let cancel = () => {};
  const fetch = async (url: string | URL | Request, init?: RequestInit) => {
    const answer = await base(url, init);
    if (String(url).endsWith("/streams/write")) cancel();
    return answer;
  };
  try {
    const { result, button, row } = await open(dom, [drive], fetch, "q3.pdf");
    cancel = () => button("Cancel")?.click();
    row("Home")?.click();
    await settle();
    row("Docs")?.click();
    await settle();
    button("Save")?.click();
    expect(await result).toEqual([{ name: "q3.pdf", app: "Drive", href: "/app/drive?path=docs" }]);
    expect(stored.get("docs/q3.pdf")).toBe("hello");
  } finally {
    dom.cleanup();
  }
});
