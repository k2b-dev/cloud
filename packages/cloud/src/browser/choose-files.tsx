import { showFileDialog } from "@k2b/stdlib/browser";
import { dialogCore, panelDialogWorkspaceOptions, toast } from "@k2b/ui";
import { createSignal, onCleanup, Show } from "solid-js";
import { deviceFilesProblem } from "./choice-limits";
import type { ChooseFilesOptions, FileProviderList } from "./choose-files-options";
import { fileActionMessages } from "./file-action-messages";
import type { FileProviderCaller, FileProviderSource } from "./file-providers";
import type { FilePage } from "./file-window-memory";
import type { ProviderList } from "./provider-list";
import { importOnDemand } from "./reload";
import { signOutGeneration } from "./user-storage";

/** The window's code, once a window of this page has loaded it: the next one opens complete. */
let windowCode: typeof import("./file-window-page") | undefined;

/**
 * One page's file choosing over its provider list. `caller` carries the locale and, in tests, the transport.
 */
export const createFileChoosing = (
  list: ProviderList,
  caller: () => FileProviderCaller = () => ({ locale: document.documentElement.lang || "en" }),
) => {
  // Read as the page loads: after a sign-out this page no longer belongs to the person.
  const page: FilePage = { generation: signOutGeneration(), changed: false };
  /** The session is someone else's now. The next window begins as on a new page, with the applications of that person. */
  const changeHands = () => {
    Object.assign(page, { userId: undefined, generation: signOutGeneration(), changed: true } satisfies FilePage);
    list.forget();
  };
  const chooseFiles = (options: ChooseFilesOptions = {}): Promise<File[]> => {
    const { signal } = options;
    if (signal?.aborted) return Promise.resolve([]);
    const known = list.known();
    if (known?.length === 0) {
      // Synchronous on purpose: the native dialog needs the caller's user activation.
      const picked = options.multiple
        ? showFileDialog({ accept: options.accept, multiple: true })
        : showFileDialog({ accept: options.accept }).then((file) => [file]);
      // Only a refusal leaves no request behind; asking again now lets the next choice find a renewed session's apps.
      if (!list.requested()) list.prefetch();
      // The page cannot close a native dialog; an abort resolves `[]` at once and a later pick is dropped.
      // Without the chooser to say it, a choice above the caller's limits resolves nothing and a toast says why.
      const fitting = picked.then((files) => {
        if (signal?.aborted) return [];
        const why = deviceFilesProblem(files, options, caller().locale);
        if (!why) return files;
        toast.error(why);
        return [];
      });
      return new Promise((resolve) => {
        const abort = () => resolve([]);
        signal?.addEventListener("abort", abort, { once: true });
        fitting.then(resolve, () => resolve([])).finally(() => signal?.removeEventListener("abort", abort));
      });
    }
    // The kept list shows at once and the catalog is read again behind it, once per open; a failed refresh keeps it.
    const [providers, setProviders] = createSignal<FileProviderList>(known ? { state: "ready", providers: known } : { state: "loading" });
    let open = true;
    // Closing stops the catalog reads this dialog started.
    const discovery = new AbortController();
    const settle = (request: Promise<readonly FileProviderSource[]>) =>
      request.then(
        (value) => {
          if (open) setProviders({ state: "ready", providers: value });
        },
        () => {
          if (open) setProviders({ state: "error" });
        },
      );
    const load = () => {
      setProviders({ state: "loading" });
      void settle(list.refresh(discovery.signal));
    };
    if (known) void settle(list.refresh(discovery.signal));
    else load();
    const t = fileActionMessages.resolve([caller().locale]).t;
    const loading = windowCode ? undefined : importOnDemand(() => import("./file-window-page"));
    const [code, setCode] = createSignal(windowCode);
    // The frame stands at once. Only the first window of a page waits for its code, and says so inside the frame.
    const content = (close: (files: File[]) => void, focus?: (target: HTMLElement | null) => void) => {
      void loading?.then((module) => {
        if (!open) return;
        if (!module) return close([]);
        windowCode = module;
        setCode(module);
      });
      return (
        <Show
          when={code()}
          fallback={
            <div class="k2-ui fw-host">
              <div data-port="file-window-wait" aria-busy="true">
                <span role="status">{t.loadingWindow}</span>
                <div />
                <button type="button" onClick={() => close([])}>
                  {t.cancel}
                </button>
              </div>
            </div>
          }
        >
          {(module) => {
            const { FileWindowPage } = module();
            return (
              <FileWindowPage
                options={options}
                providers={providers}
                retryProviders={load}
                caller={caller}
                page={page}
                onOther={changeHands}
                ready={focus}
                close={close}
              />
            );
          }}
        </Show>
      );
    };
    return (async () => {
      try {
        if (options.openDetail) {
          const picked = await options.openDetail<File[]>((close) => {
            const cancel = () => close([]);
            signal?.addEventListener("abort", cancel, { once: true });
            onCleanup(() => signal?.removeEventListener("abort", cancel));
            if (signal?.aborted) queueMicrotask(cancel);
            return <div class="h-full">{content(close)}</div>;
          });
          return picked ?? [];
        }
        return (
          (await dialogCore.open<File[]>((close, { focusReady }) => content(close, focusReady), {
            ...panelDialogWorkspaceOptions,
            panelClassName: `${panelDialogWorkspaceOptions.panelClassName} cloud-file-window`,
            ariaLabel: t.addFiles,
            initialFocus: (dialog) => dialog.querySelector<HTMLElement>('[data-port="file-window-wait"] button'),
            signal,
            history: true,
          })) ?? []
        );
      } finally {
        open = false;
        discovery.abort();
      }
    })();
  };

  return chooseFiles;
};
