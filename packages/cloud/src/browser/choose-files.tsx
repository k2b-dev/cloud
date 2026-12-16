import { showFileDialog } from "@k2b/stdlib/browser";
import { dialogCore, panelDialogWorkspaceOptions, toast } from "@k2b/ui";
import { createSignal, onCleanup } from "solid-js";
import type { FileChooserPlace } from "../contracts/file-chooser-place";
import { deviceFilesProblem } from "./choice-limits";
import type { ChooseFilesOptions, FileProviderList } from "./FileChooser";
import type { FileChooserPlaceState } from "./file-chooser-place";
import type { FileProviderCaller, FileProviderSource } from "./file-providers";
import type { ProviderList } from "./provider-list";
import { importOnDemand } from "./reload";

/**
 * One page's file choosing over its provider list. `caller` carries the locale and, in tests, the transport.
 */
export const createFileChoosing = (
  list: ProviderList,
  caller: () => FileProviderCaller = () => ({ locale: document.documentElement.lang || "en" }),
) => {
  // The person's last place, read once per page and kept with every place the chooser remembers afterwards.
  let knownPlace: FileChooserPlaceState | undefined;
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
      void settle(list.providers(discovery.signal));
    };
    if (known) void settle(list.refresh(discovery.signal));
    else load();
    const [place, setPlace] = createSignal<FileChooserPlaceState>(knownPlace ?? { state: "loading" });
    // The place module validates with Zod, so it loads with the chooser, never with the page. A failed load only
    // means the chooser opens on This device, like `files.tsx` loading the provider list.
    const places = () => import("./file-chooser-place");
    if (!knownPlace)
      void places()
        .then((module) => module.readFileChooserPlace(caller(), discovery.signal))
        .catch(() => null)
        .then((value) => {
          if (!open) return;
          knownPlace = { state: "ready", place: value };
          setPlace(knownPlace);
        });
    const remember = (value: FileChooserPlace | null) => {
      knownPlace = { state: "ready", place: value };
      void places()
        .then((module) => module.rememberFileChooserPlace(caller(), value))
        .catch(() => undefined);
    };
    return (async () => {
      let abort = () => {};
      const chooser = await Promise.race([
        importOnDemand(() => import("./FileChooser")),
        new Promise<undefined>((resolve) => {
          abort = () => resolve(undefined);
          signal?.addEventListener("abort", abort, { once: true });
          if (signal?.aborted) abort();
        }),
      ]).finally(() => signal?.removeEventListener("abort", abort));
      if (!chooser) {
        discovery.abort();
        return [];
      }
      const content = (close: (files: File[]) => void) => (
        <chooser.FileChooser
          options={options}
          providers={providers}
          retryProviders={load}
          caller={caller}
          place={place}
          remember={remember}
          close={close}
        />
      );
      try {
        if (options.openDetail) {
          const picked = await options.openDetail<File[]>((close) => {
            const cancel = () => close([]);
            signal?.addEventListener("abort", cancel, { once: true });
            onCleanup(() => signal?.removeEventListener("abort", cancel));
            if (signal?.aborted) queueMicrotask(cancel);
            return <div class="cloud-file-chooser-dialog cloud-file-chooser-dialog--preview h-full">{content(close)}</div>;
          });
          return picked ?? [];
        }
        return (
          (await dialogCore.open<File[]>(content, {
            ...panelDialogWorkspaceOptions,
            // Only choosing has the preview column, so only it grows on wide screens.
            panelClassName: `${panelDialogWorkspaceOptions.panelClassName} cloud-file-chooser-dialog cloud-file-chooser-dialog--preview`,
            // A remembered folder that already shows its rows keeps focus there; otherwise the open source takes it.
            initialFocus: (dialog) =>
              dialog.querySelector<HTMLElement>('.cloud-file-dialog__list [role="gridcell"][tabindex="0"]') ??
              dialog.querySelector<HTMLElement>('.cloud-file-dialog__source[aria-current="true"]'),
            signal: options.signal,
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
