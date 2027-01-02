import { swapPage } from "@k2b/ssr/nav";
import { query } from "@k2b/stdlib/solid";
import { toast, useLocale } from "@k2b/ui";
import { Dialog, Failed, overlayParent, SearchDialog } from "@k2b/ui/v2";
import { createEffect, createSignal, ErrorBoundary, onCleanup, onMount } from "solid-js";
import { render } from "solid-js/web";
import type { SearchRecentItem } from "../api/search/recent-schemas";
import type { SearchItem } from "../api/search/schemas";
import { formWords } from "../blocks/form-messages";
import { COMMANDS_CHANGED, collectContextAwareCommands } from "../browser/command-bridge";
import { contextCommandsWithShortcuts } from "../browser/command-shortcuts";
import { openCommand, runContextAwareCommand } from "../browser/commands";
import type { NavigationSearchItem } from "../browser/navigation-search";
import { resourceSearchMessages } from "../browser/resource-search-messages";
import { type CloudResourceSearchProps, createResourceSearch } from "../browser/resource-search-state";
import type { GlobalSearchOptions } from "../browser/search-bridge";
import { loadSearchCommands, type PaletteCommand } from "../browser/search-commands";
import { searchDialogMessages } from "../browser/search-dialog-messages";
import { requestSearchNavigation } from "../browser/search-navigation";
import { loadRecentSearchItems, rememberSearchOpen } from "../browser/search-recent";
import { resolveCommand } from "../capabilities/client";
import GlobalSearchPort from "./global-search.port";

type GlobalSearchDialogProps = {
  request?: GlobalSearchOptions;
  close: () => void;
  registerDismiss?: (dismiss: () => void) => void;
  searchLinks?: NavigationSearchItem[];
  searchResources?: boolean;
  /** The list's width the person dragged, as the server read it from `k2b-search-layout`. */
  listWidth?: number;
  /** Keeps a dragged width (`undefined`: the default again) for the next opening and the next page. */
  onListWidth?: (px: number | undefined) => void;
};

export default function GlobalSearchDialog(props: GlobalSearchDialogProps) {
  const locale = useLocale();
  const messages = () => resourceSearchMessages.resolve([locale()]).t;
  const [contextCommands, setContextCommands] = createSignal<PaletteCommand[]>([]);
  const updateContextCommands = () => setContextCommands(contextCommandsWithShortcuts().map((command) => ({ ...command, context: true })));
  const commandsQuery = query.create({
    source: locale,
    enabled: () => props.searchResources !== false,
    load: (locale, { abortSignal }) => loadSearchCommands(locale, abortSignal),
  });
  onMount(() => {
    window.addEventListener(COMMANDS_CHANGED, updateContextCommands);
    updateContextCommands();
    onCleanup(() => window.removeEventListener(COMMANDS_CHANGED, updateContextCommands));
  });
  const runCommand = async (command: PaletteCommand, newTab: boolean) => {
    if (navigating()) return;
    // Check live ownership once more; a background panel may have closed since rendering.
    if (
      command.context &&
      !collectContextAwareCommands().some((current) => current.id === command.id && current.action === command.action)
    ) {
      updateContextCommands();
      toast.error(messages().commandUnavailable);
      return;
    }
    const target = command.action;
    if (typeof target !== "function" && "search" in target) {
      if (!newTab) await runContextAwareCommand(command);
      return;
    }
    if (!newTab && search.preview.hasDraft() && !(await confirmDiscard())) return;
    setNavigating(true);
    setNavigationError(false);
    if (newTab && typeof target !== "function") {
      // Reserve synchronously inside the user gesture; never lose it to popup blocking.
      const tab = window.open("about:blank", "_blank");
      if (tab) tab.opener = null;
      try {
        if (!tab) throw new Error("Popup blocked");
        const result = await resolveCommand(target.command, target.input, target.options);
        if (!result.ok) throw new Error(result.error.message);
        tab.location.replace(result.data.href);
      } catch {
        tab?.close();
        if (active) setNavigationError(true);
      } finally {
        if (active) setNavigating(false);
      }
      return;
    }
    props.close();
    try {
      if (command.context) await runContextAwareCommand(command);
      else if (typeof target === "function") await target();
      else await openCommand(target.command, target.input, target.options);
    } catch (error) {
      toast.error(error instanceof Error && error.message ? error.message : messages().commandFailed);
    }
  };
  /** A hit with a resource the person opens is listed as recently opened next time (actions and pages are not). */
  const remember = (item: SearchItem) => {
    if (props.searchResources !== false && item.ref.type !== "cloud.navigation" && item.ref.type !== "cloud.command")
      rememberSearchOpen(item.ref);
  };
  const openInNewTab = (item: SearchItem) => {
    remember(item);
    window.open(item.href, "_blank", "noopener,noreferrer");
  };
  // What the person opened recently, read for them as the search opens; without it the empty search lists actions only.
  const [recent, setRecent] = createSignal<readonly SearchRecentItem[]>([]);
  onMount(() => {
    if (props.searchResources === false) return;
    const controller = new AbortController();
    void loadRecentSearchItems(controller.signal).then(setRecent, () => undefined);
    onCleanup(() => controller.abort());
  });
  const [navigating, setNavigating] = createSignal(false);
  const [navigationError, setNavigationError] = createSignal(false);
  createEffect(() => {
    props.request;
    setNavigationError(false);
  });
  let confirming = false;
  const confirmDiscard = async () => {
    if (confirming) return false;
    confirming = true;
    const words = formWords(locale());
    try {
      return (
        (await Dialog.confirm({
          title: words.formDiscardTitle,
          description: words.formDiscardDetail,
          confirm: words.formDiscard,
          danger: true,
        })) && active
      );
    } finally {
      confirming = false;
    }
  };
  const dismiss = () => {
    if (!search.preview.hasDraft()) return props.close();
    void confirmDiscard().then((discard) => {
      if (discard) props.close();
    });
  };
  let active = true;
  onCleanup(() => {
    active = false;
  });
  /** Opens the hit, or the editor its Action answered with. False when the person stays in the search. */
  const openItem = async (item: SearchItem, editor?: string): Promise<boolean> => {
    if (navigating()) return false;
    if (search.preview.hasDraft() && !(await confirmDiscard())) return false;
    setNavigating(true);
    setNavigationError(false);
    try {
      if (!editor) remember(item);
      const handled = await requestSearchNavigation({
        href: editor ?? item.href,
        ...(editor || item.ref.type === "cloud.navigation" ? {} : { ref: item.ref }),
      });
      if (!active) return true;
      props.close();
      if (!handled) void swapPage(editor ?? item.href);
      return true;
    } catch {
      if (active) setNavigationError(true);
      return false;
    } finally {
      if (active) setNavigating(false);
    }
  };
  const searchProps: CloudResourceSearchProps = {
    get commands() {
      return [
        ...contextCommands(),
        ...(commandsQuery.data() ?? []).filter((command) => !contextCommands().some((context) => context.id === command.id)),
      ];
    },
    get commandsLoading() {
      return commandsQuery.loading();
    },
    get commandsError() {
      return Boolean(commandsQuery.error());
    },
    get onCommand() {
      return props.searchResources === false ? undefined : (command: PaletteCommand, newTab: boolean) => void runCommand(command, newTab);
    },
    get request() {
      return props.request;
    },
    get disabled() {
      return navigating();
    },
    get navigationError() {
      return navigationError() ? messages().navigationFailed : undefined;
    },
    get navigationItems() {
      return props.searchLinks;
    },
    get recentItems() {
      return recent();
    },
    get searchResources() {
      return props.searchResources;
    },
    onClose: dismiss,
    onSelect: (item) => void openItem(item),
    onOpenInNewTab: openInNewTab,
  };
  // Mod+Enter runs the hit's main Action; the port sets it, and a hit without one opens.
  const primary = { run: (item: SearchItem) => void openItem(item) };
  const search = createResourceSearch(searchProps, { keys: "v2", onPrimary: (item) => primary.run(item) });
  props.registerDismiss?.(dismiss);
  return (
    <GlobalSearchPort
      search={search}
      listWidth={props.listWidth}
      onListWidth={(px) => props.onListWidth?.(px)}
      onOpen={openItem}
      onClose={dismiss}
      primary={primary}
      commandsLoading={commandsQuery.loading()}
      commandsError={Boolean(commandsQuery.error())}
      navigationError={navigationError() ? messages().navigationFailed : undefined}
    />
  );
}

export type GlobalSearchMount = Omit<GlobalSearchDialogProps, "close" | "request" | "registerDismiss"> & {
  request: () => GlobalSearchOptions;
  /** Ends the dialog from outside, such as the layout leaving the page. */
  signal: AbortSignal;
  /** Called once the dialog has closed and left the page. */
  onClosed: () => void;
};

/**
 * Opens the global search in the v2 frame (`SearchDialog`), in a v2 scope of its own at the end of the page, for as
 * long as it is open. A dialog that cannot render shows the failure with "Try again" inside the frame.
 */
export const mountGlobalSearch = (options: GlobalSearchMount): void => {
  const locale = document.documentElement.lang || "en";
  const host = document.createElement("div");
  host.className = "k2-ui";
  host.style.display = "contents";
  // inside an open modal dialog when there is one, which would leave the search inert outside it
  overlayParent().append(host);
  let stop: (() => void) | undefined;
  let ended = false;
  const end = () => {
    if (ended) return;
    ended = true;
    options.signal.removeEventListener("abort", end);
    stop?.();
    host.remove();
    options.onClosed();
  };
  stop = render(() => {
    const [open, setOpen] = createSignal(true);
    const close = () => {
      setOpen(false);
      // the frame has given the focus back; the dialog leaves the page with its scope
      queueMicrotask(end);
    };
    let dismiss = close;
    return (
      <SearchDialog label={searchDialogMessages.resolve([locale]).t.dialog} open={open()} onOpenChange={(next) => !next && dismiss()}>
        <ErrorBoundary fallback={(_, reset) => <Failed text={resourceSearchMessages.resolve([locale]).t.searchFailed} onRetry={reset} />}>
          <GlobalSearchDialog
            request={options.request()}
            searchLinks={options.searchLinks}
            searchResources={options.searchResources}
            listWidth={options.listWidth}
            onListWidth={options.onListWidth}
            close={close}
            registerDismiss={(handler) => {
              dismiss = handler;
            }}
          />
        </ErrorBoundary>
      </SearchDialog>
    );
  }, host);
  if (options.signal.aborted) end();
  else options.signal.addEventListener("abort", end);
};
