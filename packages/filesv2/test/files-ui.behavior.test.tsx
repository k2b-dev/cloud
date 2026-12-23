import { afterEach, describe, expect, mock, test } from "bun:test";
import { createComponent } from "solid-js";
import { delegateEvents, isServer, render } from "solid-js/web";
import { createDomTestHarness } from "../../ui/test/dom";
import type { DirectoryResult, PublicConfiguration } from "../src/contracts";
import { browserWithUploads } from "./browser-with-uploads";

const requests: Array<{ kind: string; input: unknown; signal: AbortSignal; resolve: (response: Response) => void }> = [];
let refreshes = 0;
if (!isServer) {
  // a request without options (a save) still gets a signal of its own
  const request = (kind: string) => (input: unknown, options?: { init?: { signal?: AbortSignal } }) =>
    new Promise<Response>((resolve) =>
      requests.push({ kind, input: structuredClone(input), signal: options?.init?.signal ?? new AbortController().signal, resolve }),
    );
  mock.module("../src/api/client", () => ({
    apiClient: {
      bases: {
        ":baseId": {
          download: { $post: request("download") },
          entry: {
            $get: async (input: { query: { path: string } }) =>
              Response.json({ base: directory.base, entry: [...directory.items, notPdf].find((item) => item.path === input.query.path) }),
          },
        },
      },
      admin: { configuration: { $put: request("configuration") }, adopt: { $post: request("adopt") } },
    },
  }));
  const navigation = await import("@k2b/ssr/nav");
  mock.module("@k2b/ssr/nav", () => ({
    ...navigation,
    refreshCurrentPath: async () => {
      refreshes++;
      return "refreshed" as const;
    },
  }));
}
const flush = async () => {
  for (let index = 0; index < 16; index++) await Promise.resolve();
};
const configuration: PublicConfiguration = {
  activityRetentionDays: 365,
  url: "http://filegate:4000",
  tokenConfigured: true,
  cloud: {
    autoCreate: false,
    autoArchive: true,
    enabled: false,
    root: "cloud",
    prefix: "",
    homes: "users",
    groups: "groups",
    archive: "archive",
  },
  freeipa: { enabled: true, root: "freeipa", prefix: "", homes: "users", groups: "groups", archive: "archive" },
  collabora: { url: "", internalUrl: "", wopiOrigin: "", documentFormat: "odf" },
};
const directory: DirectoryResult = {
  base: {
    id: "base-1",
    area: "freeipa",
    kind: "groups",
    name: "Finance",
    status: "existing",
    reason: null,
    indexEnabled: false,
    versioningEnabled: false,
  },
  path: "Budget #1",
  items: [
    { name: "Final ?", path: "Budget #1/Final ?", directory: true, size: 0, modified: "2026-09-17T10:00:00Z" },
    { name: "report.txt", path: "Budget #1/report.txt", directory: false, size: 4, modified: "2026-09-17T10:00:00Z" },
    { name: "Bericht Q3.pdf", path: "Budget #1/Bericht Q3.pdf", directory: false, size: 8, modified: "2026-09-17T10:00:00Z" },
  ],
  next: "next/+=",
};

const notPdf = {
  name: "Kein PDF (Demo).pdf",
  path: "Budget #1/Kein PDF (Demo).pdf",
  directory: false,
  size: 17,
  modified: "2026-09-17T10:00:00Z",
};

// These tests exercise real components with controlled API responses, not a live browser.
describe("Filesv2 interactions", () => {
  if (isServer) {
    test.skip("requires the package DOM runner", () => {});
    return;
  }
  let cleanup = () => {};
  afterEach(() => {
    cleanup();
    requests.length = 0;
    refreshes = 0;
  });

  test("configuration never preloads a token and keeps user input after an API failure", async () => {
    const dom = createDomTestHarness();
    delegateEvents(["click"]);
    const { default: SettingsView } = await import("../src/frontend/admin-v2/SettingsView");
    const dispose = render(
      () =>
        createComponent(SettingsView, {
          nav: { title: "Administration", icon: "settings", groups: [] },
          configuration,
          availability: { localLinuxEnabled: false, freeipaEnabled: true },
          root: null,
          issue: null,
        }),
      dom.root,
    );
    cleanup = () => {
      dispose();
      dom.cleanup();
    };
    const secret = dom.root.querySelector<HTMLInputElement>('input[type="password"]')!;
    expect(secret.value).toBe("");
    expect(dom.root.textContent).toContain("Leave empty to keep it");
    expect(dom.root.textContent).toContain(
      "Without a Filegate address, new storage goes to object storage. Existing storage stays where it is",
    );
    const type = (input: HTMLInputElement, value: string) => {
      input.value = value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    };
    // settings save only through the floating bar, once while a save runs; after a failure it offers to try again
    const save = () =>
      [...dom.root.querySelectorAll<HTMLButtonElement>("button")]
        .find((button) => ["Save", "Try again"].includes(button.textContent?.trim() ?? ""))!
        .click();
    const url = dom.root.querySelector<HTMLInputElement>('input[type="url"]')!;
    type(url, "http://filegate:4001");
    await flush();
    save();
    save();
    await flush();
    expect(requests).toHaveLength(1);
    expect(requests[0]!.input).toEqual({
      json: {
        activityRetentionDays: 365,
        url: "http://filegate:4001",
        cloud: configuration.cloud,
        freeipa: configuration.freeipa,
        collabora: configuration.collabora,
      },
    });
    requests[0]!.resolve(Response.json({ code: "invalid_configuration", message: "Filegate rejected the address." }, { status: 400 }));
    await flush();
    expect(dom.root.querySelector('[role="alert"]')?.textContent).toContain("Filegate rejected the address.");
    expect(dom.root.querySelector<HTMLInputElement>('input[type="url"]')!.value).toBe("http://filegate:4001");
    expect(refreshes).toBe(0);
    type(secret, "replacement-test-token");
    await flush();
    save();
    await flush();
    expect(requests).toHaveLength(2);
    expect(requests[1]!.input).toEqual({
      json: {
        activityRetentionDays: 365,
        url: "http://filegate:4001",
        cloud: configuration.cloud,
        freeipa: configuration.freeipa,
        collabora: configuration.collabora,
        token: "replacement-test-token",
      },
    });
    requests[1]!.resolve(Response.json({}));
    await flush();
    expect(dom.root.querySelector<HTMLInputElement>('input[type="password"]')!.value).toBe("");
    expect(refreshes).toBe(1);
  });

  test("new storage stays on a connected Filegate until object storage is chosen, and has no choice without one", async () => {
    const { default: SettingsView } = await import("../src/frontend/admin-v2/SettingsView");
    const mounted = (url: string) => {
      const dom = createDomTestHarness();
      delegateEvents(["click"]);
      const dispose = render(
        () =>
          createComponent(SettingsView, {
            nav: { title: "Administration", icon: "settings", groups: [] },
            configuration: { ...configuration, url },
            availability: { localLinuxEnabled: true, freeipaEnabled: true },
            root: null,
            issue: null,
          }),
        dom.root,
      );
      cleanup = () => {
        dispose();
        dom.cleanup();
      };
      return { dom, choice: () => dom.root.querySelector<HTMLButtonElement>('[role="combobox"][aria-label="New storage"]')! };
    };
    const alone = mounted("");
    expect(alone.choice().textContent).toContain("Object storage");
    expect(alone.choice().disabled).toBe(true);
    cleanup();
    const both = mounted(configuration.url);
    expect(both.choice().textContent).toContain("Filegate");
    expect(both.choice().disabled).toBe(false);
  });

  test("downloads ask Cloud for an exact path once and preserve the directory on failure", async () => {
    const dom = createDomTestHarness();
    const Browser = await browserWithUploads();
    let opened = "";
    const navigate = mock(async () => {});
    const dispose = render(
      () =>
        createComponent(Browser, {
          directory,
          bases: [directory.base],
          onNavigate: navigate,
          onOpenDirectory: (path) => (opened = path),
        }),
      dom.root,
    );
    cleanup = () => {
      dispose();
      dom.cleanup();
    };
    const rows = [...dom.root.querySelectorAll<HTMLElement>(".filesv2-list__row")];
    rows[0]!.click();
    expect(opened).toBe("Budget #1/Final ?");
    // Continuation now appends through a button rather than navigating to a cursor link.
    const more = [...dom.root.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.trim() === "Load more");
    expect(more).toBeDefined();
    rows[1]!.click();
    await flush();
    const download = [...dom.root.querySelectorAll<HTMLButtonElement>(".k2b-detail-panel__header button")].find(
      (button) => button.textContent?.trim() === "Download",
    )!;
    expect(download).toBeDefined();
    // The inspector preview already asked for a lease; only the explicit download is counted here.
    const before = requests.length;
    download.click();
    download.click();
    await flush();
    expect(requests).toHaveLength(before + 1);
    // saving the file is a download, which the person's recent entries keep as such
    expect(requests[before]!.input).toEqual({ param: { baseId: "base-1" }, json: { path: "Budget #1/report.txt", intent: "download" } });
    requests[before]!.resolve(Response.json({ code: "forbidden", message: "Access changed." }, { status: 403 }));
    await flush();
    expect(dom.document.body.textContent).toContain("Access changed");
    expect([...dom.root.querySelectorAll(".filesv2-list__row .filesv2-list__name")].map((name) => name.getAttribute("title"))).toEqual(
      directory.items.map((item) => item.path),
    );
    expect(navigate).not.toHaveBeenCalled();
    expect(opened).toBe("Budget #1/Final ?");
    expect(more?.isConnected).toBe(true);
    expect(download.disabled).toBe(false);
    download.click();
    await flush();
    expect(requests).toHaveLength(before + 2);
    dispose();
    expect(requests[before + 1]!.signal.aborted).toBe(true);
    cleanup = () => dom.cleanup();
  });

  test("a previewed PDF opens in a new tab at its stable address and downloads through a fresh lease", async () => {
    const dom = createDomTestHarness();
    const Browser = await browserWithUploads();
    const pdf = directory.items[2]!;
    const bytes = "%PDF-1.4";
    const originalFetch = globalThis.fetch;
    const originalCreate = URL.createObjectURL;
    const originalRevoke = URL.revokeObjectURL;
    const fetched: string[] = [];
    const objectUrls = new Map<string, Blob>();
    const clicked: Array<{ href: string; download: string }> = [];
    const tab = {
      opener: {} as unknown,
      closed: false,
      document: { title: "", body: { textContent: "" } },
      location: { href: "" },
      close() {},
    };
    globalThis.fetch = Object.assign(
      async (input: RequestInfo | URL) => {
        fetched.push(String(input));
        return new Response(bytes, { headers: { "content-type": "application/pdf" } });
      },
      { preconnect: originalFetch.preconnect },
    );
    URL.createObjectURL = (blob) => {
      const url = `blob:preview-${objectUrls.size + 1}`;
      objectUrls.set(url, blob as Blob);
      return url;
    };
    URL.revokeObjectURL = () => {};
    const anchor = dom.window.HTMLAnchorElement.prototype;
    const originalClick = anchor.click;
    dom.window.open = (() => tab) as unknown as typeof dom.window.open;
    anchor.click = function (this: HTMLAnchorElement) {
      clicked.push({ href: this.href, download: this.download });
    };
    const dispose = render(
      () =>
        createComponent(Browser, {
          directory,
          bases: [directory.base],
          onNavigate: async () => {},
        }),
      dom.root,
    );
    cleanup = () => {
      dispose();
      globalThis.fetch = originalFetch;
      URL.createObjectURL = originalCreate;
      URL.revokeObjectURL = originalRevoke;
      anchor.click = originalClick;
      dom.cleanup();
    };
    // Every lease Cloud issues here is distinct, so a URL identifies the request that produced it.
    const settleLeases = async () => {
      for (let round = 0; round < 8; round++) {
        for (const [index, request] of requests.entries())
          if (request.kind === "download" && !request.signal.aborted)
            request.resolve(Response.json({ url: `https://filegate.test/lease/${index}`, method: "GET", expires: "2026-09-17T10:01:00Z" }));
        await flush();
        await Bun.sleep(0);
      }
    };

    [...dom.root.querySelectorAll<HTMLElement>(".filesv2-list__row")].find((row) => row.textContent?.includes(pdf.name))!.click();
    await settleLeases();
    // The preview stands in the panel; its corner icon opens it large, and no "Preview" action repeats it.
    expect([...dom.root.querySelectorAll<HTMLButtonElement>("button")].some((button) => button.textContent?.trim() === "Preview")).toBe(
      false,
    );
    dom.root.querySelector<HTMLButtonElement>('.filesv2-inspector-preview__expand button[aria-label="Open large preview"]')!.click();
    await settleLeases();

    // The large preview is the Lightbox; pdf.js draws only in a real browser, so here it ends in its failure state with
    // Download, without a frame.
    const lightbox = dom.document.querySelector<HTMLDialogElement>("dialog.k2-lightbox")!;
    expect(lightbox.getAttribute("aria-label")).toBe(pdf.name);
    expect(lightbox.querySelector("iframe")).toBeNull();
    // Each action keeps its name for keyboard and screen-reader users, in the pill at the top.
    const pill = () =>
      [...lightbox.querySelectorAll<HTMLElement>(".k2-lightbox-actions :is(a, button)")].filter(
        (action) => !action.closest(".k2-lightbox-narrow"),
      );
    expect(pill().map((action) => action.getAttribute("aria-label") ?? action.textContent?.trim())).toEqual([
      "Open in new tab",
      "Download",
      "Close",
    ]);
    // The tab reads the stored file from a Files page, so it reloads, signs in again, and the viewer names it after the file.
    const opened: unknown[][] = [];
    dom.window.open = ((...args: unknown[]) => {
      opened.push(args);
      return null;
    }) as unknown as typeof dom.window.open;
    pill()[0]!.click();
    expect(opened).toEqual([["/app/filesv2/pdf/base-1/Budget%20%231/Bericht%20Q3.pdf", "_blank", "noopener"]]);
    const download = pill()[1]!;
    const leasesBefore = requests.length;
    const fetchesBefore = fetched.length;

    download.click();
    await flush();
    expect(requests).toHaveLength(leasesBefore + 1);
    expect(requests[leasesBefore]!.input).toEqual({ param: { baseId: "base-1" }, json: { path: pdf.path, intent: "download" } });
    await settleLeases();
    expect(clicked).toEqual([{ href: `https://filegate.test/lease/${leasesBefore}`, download: pdf.name }]);
    expect(fetched).toHaveLength(fetchesBefore);
  });

  test("the details panel opens a PDF at the same page address as its preview and other files through a lease", async () => {
    const dom = createDomTestHarness();
    const Browser = await browserWithUploads();
    const opened: Array<[string, string | undefined, string | undefined]> = [];
    const tab = { opener: {} as unknown, location: { href: "" }, close() {} };
    dom.window.open = ((url: string | URL, target?: string, features?: string) => {
      opened.push([String(url), target, features]);
      return features === "noopener" ? null : tab;
    }) as unknown as typeof dom.window.open;
    const dispose = render(() => createComponent(Browser, { directory, bases: [directory.base], onNavigate: async () => {} }), dom.root);
    cleanup = () => {
      dispose();
      dom.cleanup();
    };
    const select = async (name: string) => {
      [...dom.root.querySelectorAll<HTMLElement>(".filesv2-list__row")].find((row) => row.textContent?.includes(name))!.click();
      for (let round = 0; round < 4; round++) {
        await flush();
        await Bun.sleep(0);
      }
    };
    // The panel keeps rarer commands in its "More actions" menu.
    const openInTab = () =>
      [...dom.root.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((action) =>
        action.textContent?.includes("Open in new tab"),
      )!;

    // The tab gets a reloadable address that signs an expired session in again, not a lease that expires after a minute.
    await select("Bericht Q3.pdf");
    const pdfLeases = requests.length;
    openInTab().click();
    await flush();
    expect(opened).toEqual([["/app/filesv2/pdf/base-1/Budget%20%231/Bericht%20Q3.pdf", "_blank", "noopener"]]);
    expect(requests).toHaveLength(pdfLeases);

    await select("report.txt");
    const textLeases = requests.length;
    openInTab().click();
    await flush();
    expect(opened.at(-1)).toEqual(["about:blank", "_blank", undefined]);
    expect(requests.slice(textLeases).map(({ kind, input }) => ({ kind, input }))).toEqual([
      // showing it in a tab opens it
      { kind: "download", input: { param: { baseId: "base-1" }, json: { path: "Budget #1/report.txt", intent: "open" } } },
    ]);
  });

  test("a .pdf whose content is not a PDF offers only its download, not the viewer tab", async () => {
    const dom = createDomTestHarness();
    const { default: FilePreview } = await import("../src/frontend/FilePreview");
    const originalFetch = globalThis.fetch;
    globalThis.fetch = Object.assign(async () => new Response("<html>Demo</html>", { headers: { "content-type": "text/html" } }), {
      preconnect: originalFetch.preconnect,
    });
    const downloads: string[] = [];
    const dispose = render(
      () =>
        createComponent(FilePreview, {
          baseId: "base-1",
          entry: { name: "Kein PDF (Demo).pdf", path: "Kein PDF (Demo).pdf", directory: false, size: 17, modified: "2026-09-17T10:00:00Z" },
          onDownload: () => downloads.push("download"),
        }),
      dom.root,
    );
    cleanup = () => {
      dispose();
      globalThis.fetch = originalFetch;
      dom.cleanup();
    };
    for (let round = 0; round < 8; round++) {
      for (const request of requests)
        if (request.kind === "download" && !request.signal.aborted)
          request.resolve(Response.json({ url: "https://filegate.test/lease/demo", method: "GET", expires: "2026-09-17T10:01:00Z" }));
      await flush();
      await Bun.sleep(0);
    }

    expect(dom.root.querySelector("iframe")).toBeNull();
    expect(dom.root.querySelector("a")).toBeNull();
    expect(dom.root.textContent).toContain("This file is not a PDF");
    const actions = [...dom.root.querySelectorAll<HTMLButtonElement>("button")];
    expect(actions.map((action) => action.textContent?.trim())).toEqual(["Download"]);
    actions[0]!.click();
    expect(downloads).toEqual(["download"]);
  });

  test("a .pdf that holds no PDF fails in the Lightbox with Download, and the details keep their commands", async () => {
    const dom = createDomTestHarness();
    const Browser = await browserWithUploads();
    const originalFetch = globalThis.fetch;
    globalThis.fetch = Object.assign(async () => new Response("<html>Demo</html>", { headers: { "content-type": "text/html" } }), {
      preconnect: originalFetch.preconnect,
    });
    const listing: DirectoryResult = { ...directory, items: [...directory.items, notPdf] };
    const dispose = render(
      () =>
        createComponent(Browser, {
          directory: listing,
          bases: [directory.base],
          onNavigate: async () => {},
        }),
      dom.root,
    );
    cleanup = () => {
      dispose();
      globalThis.fetch = originalFetch;
      dom.cleanup();
    };
    const actions = () => [...dom.root.querySelectorAll('[role="menuitem"]')].map((action) => action.textContent?.trim());

    [...dom.root.querySelectorAll<HTMLElement>(".filesv2-list__row")].find((row) => row.textContent?.includes(notPdf.name))!.click();
    await flush();
    await Bun.sleep(0);
    // A .pdf is treated as a PDF until its bytes are read. The details show its first-page preview, which reads no
    // bytes; the large preview in the Lightbox reads them.
    expect(actions()).toContain("Open in new tab");
    dom.root.querySelector<HTMLButtonElement>('.filesv2-inspector-preview__expand button[aria-label="Open large preview"]')!.click();
    for (let round = 0; round < 8; round++) {
      for (const request of requests)
        if (request.kind === "download" && !request.signal.aborted)
          request.resolve(Response.json({ url: "https://filegate.test/lease/demo", method: "GET", expires: "2026-09-17T10:01:00Z" }));
      await flush();
      await Bun.sleep(0);
    }

    // The Lightbox cannot draw it and says so, with Download in its place; the details keep their commands.
    const lightbox = dom.document.querySelector<HTMLDialogElement>("dialog.k2-lightbox")!;
    expect(lightbox.textContent).toContain("The preview could not be loaded");
    expect([...lightbox.querySelectorAll(".k2-lightbox-notice button")].map((button) => button.textContent?.trim())).toContain("Download");
    expect(actions()).toContain("Rename");
  });

  test("PDF preview actions follow the German locale", async () => {
    const dom = createDomTestHarness();
    dom.document.documentElement.lang = "de";
    const { default: FilePreview } = await import("../src/frontend/FilePreview");
    const { LocaleProvider } = await import("@k2b/ui");
    const { Lightbox } = await import("@k2b/ui/v2");
    const { fileLightboxItem } = await import("../src/frontend/file-lightbox");
    const { browserMessages } = await import("../src/frontend/browser-messages");
    const entry = { name: "Bericht.pdf", path: "Bericht.pdf", directory: false, size: 8, modified: "2026-09-17T10:00:00Z" };
    // On its own, the preview of a PDF is only the document.
    const dispose = render(() => createComponent(FilePreview, { baseId: "base-1", entry, onDownload: () => {} }), dom.root);
    expect(dom.root.querySelectorAll("a, button")).toHaveLength(0);
    // Large, the Lightbox names Files' commands and its own in German.
    const b = browserMessages.resolve(["de"]).t;
    const item = fileLightboxItem(
      "base-1",
      entry,
      { onDownload: () => {} },
      {
        open: b.open,
        openReadOnly: b.openReadOnly,
        openInTab: b.openInTab,
        copyText: b.copyText,
        copied: b.copiedText,
        share: b.shareSelection,
        failed: b.previewFailed,
      },
      "de",
    );
    const host = dom.document.createElement("div");
    dom.document.body.append(host);
    const disposeLightbox = render(
      () =>
        createComponent(LocaleProvider, {
          locale: "de",
          get children() {
            return createComponent(Lightbox, { renderers: null, items: [item], index: 0, onIndexChange: () => {}, onClose: () => {} });
          },
        }),
      host,
    );
    await flush();
    cleanup = () => {
      disposeLightbox();
      dispose();
      dom.cleanup();
    };
    const actions = dom.document.querySelectorAll("dialog.k2-lightbox:not([data-inline]) .k2-lightbox-actions :is(a, button)");
    const labels = [...actions]
      .filter((action) => !action.closest(".k2-lightbox-narrow"))
      .map((action) => action.getAttribute("aria-label") ?? action.textContent?.trim());
    expect(labels).toEqual(["In neuem Tab öffnen", "Herunterladen", "Schließen"]);
  });
});
