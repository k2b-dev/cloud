import { expect, spyOn, test } from "bun:test";
import { createRoot } from "solid-js";
import { isServer, render } from "solid-js/web";
import { createDomTestHarness } from "../../../ui/test/dom";
import type { FileProviderContext } from "../contracts/file-provider";
import type { ChooseFilesOptions } from "./choose-files-options";
import type { FileProviderSource } from "./file-providers";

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
};
/** A page that names nobody asks the server who is signed in before it lists applications. */
const signedIn = () => ({ locale: "en", fetch: async () => Response.json({ id: "person-1" }) });
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** The device's dialog as `showFileDialog` opens it: a file input appended to the body. Cancelling it removes it. */
const cancelDeviceDialog = (document: Document) => {
  const input = document.body.querySelector<HTMLInputElement>(':scope > input[type="file"]');
  input?.dispatchEvent(new Event("cancel"));
  return input !== null;
};

domTest("aborting while the window's code loads answers at once, and a failed load closes the frame", async () => {
  const dom = createDomTestHarness();
  const reload = await import("./reload");
  const { createFileChoosing } = await import("./choose-files");
  const { createProviderList } = await import("./provider-list");
  const pending = Promise.withResolvers<undefined>();
  const load = spyOn(reload, "importOnDemand").mockReturnValue(pending.promise);
  const controller = new AbortController();
  try {
    const chooseFiles = createFileChoosing(createProviderList(async () => [drive]));
    const aborted = chooseFiles({ signal: controller.signal });
    expect(dom.document.querySelector("dialog[open]")?.textContent).toContain("Loading the files…");
    controller.abort();
    expect(await aborted).toEqual([]);
    expect(dom.document.querySelector("dialog[open]")).toBeNull();
    const failed = chooseFiles();
    pending.resolve(undefined);
    expect(await failed).toEqual([]);
    expect(load).toHaveBeenCalledTimes(2);
    expect(dom.document.querySelector("dialog[open]")).toBeNull();
  } finally {
    controller.abort();
    load.mockRestore();
    dom.cleanup();
  }
});

domTest("a catalog refusal sends Attach to the device's dialog and asks again, so a renewed session finds its apps", async () => {
  const dom = createDomTestHarness();
  const { createFileChoosing } = await import("./choose-files");
  const { createProviderList } = await import("./provider-list");
  const { FileProviderError } = await import("./file-providers");
  const answers = [
    () => Promise.reject(new FileProviderError("UNAUTHORIZED", "Sign in", 401)),
    () => Promise.resolve([drive]),
    () => Promise.resolve([drive]),
  ];
  let loads = 0;
  const providers = createProviderList(() => answers[loads++]!());
  const chooseFiles = createFileChoosing(providers, signedIn);
  try {
    providers.prefetch();
    await settle();
    expect(loads).toBe(1);

    // Refused: no chooser that could only show an error, the device's dialog opens at once.
    const refusedChoice = chooseFiles();
    expect(dom.document.querySelector("dialog[open]")).toBeNull();
    expect(cancelDeviceDialog(dom.document)).toBe(true);
    expect(await refusedChoice).toEqual([]);
    // The refusal was not kept: that Attach asked the catalog again, and this time it answers.
    expect(loads).toBe(2);
    await settle();

    const controller = new AbortController();
    const choice = chooseFiles({ signal: controller.signal });
    const shown = () => dom.document.querySelector('dialog[open] [data-port="file-window"]')?.textContent;
    for (let attempt = 0; attempt < 100 && !shown()?.includes("Drive"); attempt++) await Bun.sleep(10);
    expect(shown()).toContain("Drive");
    controller.abort();
    expect(await choice).toEqual([]);
    // The open dialog read the catalog once more behind the kept list.
    expect(loads).toBe(3);
  } finally {
    dom.cleanup();
  }
});

domTest("a catalog without file providers is asked once per page", async () => {
  const dom = createDomTestHarness();
  const { createFileChoosing } = await import("./choose-files");
  const { createProviderList } = await import("./provider-list");
  let loads = 0;
  const providers = createProviderList(async () => {
    loads++;
    return [];
  });
  const chooseFiles = createFileChoosing(providers);
  try {
    providers.prefetch();
    await settle();
    for (let attempt = 0; attempt < 2; attempt++) {
      const choice = chooseFiles();
      expect(cancelDeviceDialog(dom.document)).toBe(true);
      expect(await choice).toEqual([]);
    }
    expect(loads).toBe(1);
  } finally {
    dom.cleanup();
  }
});

domTest("a discovery chunk failure is silent during prefetch and retryable in the window", async () => {
  const dom = createDomTestHarness();
  const { toast } = await import("@k2b/ui");
  const { createFileChoosing } = await import("./choose-files");
  const { createProviderList } = await import("./provider-list");
  const error = spyOn(toast, "error").mockImplementation(() => ({ dismiss: () => {}, update: () => {} }));
  const controller = new AbortController();
  let loads = 0;
  const providers = createProviderList(async () => {
    if (++loads < 3) throw new TypeError("Failed to fetch dynamically imported module");
    return [drive];
  });
  try {
    providers.prefetch();
    await settle();
    expect(providers.known()).toBeUndefined();
    expect(providers.requested()).toBe(false);
    expect(error).not.toHaveBeenCalled();
    const choice = createFileChoosing(providers, signedIn)({ signal: controller.signal });
    const shown = () => dom.document.querySelector('dialog[open] [data-port="file-window"]');
    for (let attempt = 0; attempt < 200 && !shown()?.textContent?.includes("could not be loaded"); attempt++) await Bun.sleep(10);
    const dialog = shown();
    expect(dialog?.textContent).toContain("The apps could not be loaded.");
    const retry = [...(dialog?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find((button) => button.textContent === "Try again");
    expect(retry).toBeDefined();
    retry?.click();
    await settle();
    expect(dialog?.textContent).toContain("Drive");
    expect(loads).toBe(3);
    expect(error).not.toHaveBeenCalled();
    controller.abort();
    expect(await choice).toEqual([]);
  } finally {
    controller.abort();
    error.mockRestore();
    dom.cleanup();
  }
});

const until = async (condition: () => boolean) => {
  for (let attempt = 0; attempt < 200 && !condition(); attempt++) await Bun.sleep(5);
  expect(condition()).toBe(true);
};

const invoices: FileProviderSource = { ...drive, appId: "invoices", name: "Invoices", context: true };
const customer = { type: "customers.customer", id: "c1" };

/** The state of the window alone, with a transport that records what each application is asked. */
const openState = async (options: ChooseFilesOptions, providers: readonly FileProviderSource[]) => {
  const { createFileWindow } = await import("./file-window-state");
  const { createFileWindowMemory } = await import("./file-window-memory");
  const { fileWindowMessages } = await import("./file-window-messages");
  const calls: { app: string; input: { context?: FileProviderContext } }[] = [];
  const caller = () => ({
    locale: "en",
    fetch: async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ app: String(url).includes("/invoices/") ? "invoices" : "drive", input: JSON.parse(String(init?.body)).input });
      return Response.json({ data: { writable: false, items: [], next: null } });
    },
  });
  return createRoot((dispose) => ({
    calls,
    dispose,
    state: createFileWindow({
      options,
      providers: () => ({ state: "ready", providers }),
      caller,
      memory: createFileWindowMemory({ userId: "person-1", generation: null, changed: false }, caller),
      order: [],
      room: () => ({ row: 34, head: 34, height: 500 }),
      placesShown: () => true,
      t: () => fileWindowMessages.resolve(["en"]).t,
      locale: () => "en",
      close: () => {},
    }),
  }));
};
const contexts = (calls: readonly { app: string; input: { context?: FileProviderContext } }[], app: string) =>
  calls.filter((call) => call.app === app).map((call) => call.input.context);

domTest("a context function runs once, for the application that accepts it, and never without one", async () => {
  let asked = 0;
  const context = async () => {
    asked++;
    return { refs: [customer] };
  };
  const without = await openState({ context }, [drive]);
  await until(() => without.state.groups()[0]?.state === "ready");
  expect(asked).toBe(0);
  without.dispose();
  const { state, calls, dispose } = await openState({ context }, [drive, invoices]);
  await until(() => state.groups().every((group) => group.state === "ready"));
  state.openPlace({ appId: "invoices", steps: [{ id: "deeper", name: "Deeper" }] });
  await until(() => contexts(calls, "invoices").length === 2);
  expect(asked).toBe(1);
  expect(contexts(calls, "invoices")).toEqual([{ refs: [customer] }, { refs: [customer] }]);
  expect(contexts(calls, "drive")).toEqual([undefined]);
  dispose();
});

domTest("a context function that fails holds up only its application, which asks it again on Try again", async () => {
  let asked = 0;
  const context = async () => {
    if (++asked === 1) throw new Error("Not known yet");
    return { refs: [customer] };
  };
  const { state, calls, dispose } = await openState({ context }, [drive, invoices]);
  await until(() => state.groups().every((group) => group.state !== "asking"));
  expect(state.groups().map((group) => group.state)).toEqual(["ready", "failed"]);
  expect(contexts(calls, "invoices")).toEqual([]);
  state.retryApp("invoices");
  await until(() => state.groups()[1]?.state === "ready");
  expect(contexts(calls, "invoices")).toEqual([{ refs: [customer] }]);
  dispose();
});

domTest("references are sent once each, without invalid ones, at most twenty; closing ends the function", async () => {
  const refs = [
    customer,
    customer,
    { type: "", id: "x" },
    ...Array.from({ length: 30 }, (_, index) => ({ type: customer.type, id: `n-${index}` })),
  ];
  const { state, calls, dispose } = await openState({ context: { refs } }, [invoices]);
  await until(() => state.groups()[0]?.state === "ready");
  const sent = contexts(calls, "invoices")[0]?.refs ?? [];
  expect(sent).toHaveLength(20);
  expect(sent.slice(0, 2)).toEqual([customer, { type: customer.type, id: "n-0" }]);
  dispose();
  let ended: AbortSignal | undefined;
  const closing = await openState(
    {
      context: (signal) => {
        ended = signal;
        return new Promise(() => {});
      },
    },
    [invoices],
  );
  await until(() => ended !== undefined);
  closing.dispose();
  expect(ended?.aborted).toBe(true);
  expect(closing.calls).toEqual([]);
});

domTest("a settings detail shows providers without a second modal and relinquishes the panel on abort", async () => {
  const dom = createDomTestHarness();
  const { createSettings } = await import("@k2b/ui/v2");
  const { Show } = await import("solid-js");
  const { createFileChoosing } = await import("./choose-files");
  const { createProviderList } = await import("./provider-list");
  const controller = new AbortController();
  let choose: Promise<File[]> | undefined;
  const dispose = render(() => {
    const settings = createSettings();
    choose = createFileChoosing(
      createProviderList(async () => [drive]),
      signedIn,
    )({ openDetail: settings.openDetail, signal: controller.signal });
    return (
      <Show keyed when={settings.detail()}>
        {(show) => show()}
      </Show>
    );
  }, dom.root);
  try {
    await until(() => dom.root.textContent?.includes("Drive") === true);
    expect(dom.root.textContent).toContain("Drive");
    expect(dom.document.querySelector("dialog[open]")).toBeNull();
    controller.abort();
    expect(await choose).toEqual([]);
    expect(dom.root.querySelector('[data-port="file-window"]')).toBeNull();
  } finally {
    controller.abort();
    dispose();
    dom.cleanup();
  }
});
