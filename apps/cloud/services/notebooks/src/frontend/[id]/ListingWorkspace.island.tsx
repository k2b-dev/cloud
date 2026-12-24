import { WorkspaceNavigationProvider } from "@k2b/cloud/ssr/islands";
import { layout } from "@k2b/cloud/ssr/layout-runtime";
import {
  documentNavigate,
  type LinkNavigateEvent,
  listenPopState,
  navigate,
  onBeforeLeave,
  type PopStateNavigationEvent,
  swapPage,
} from "@k2b/ssr/nav";
import { useToast, VisuallyHidden, Workspace } from "@k2b/ui/v2";
import { batch, createSignal, onCleanup, onMount, Show } from "solid-js";
import {
  LISTING_HEADER,
  type Listing,
  type ListingContext,
  type ListingResponse,
  notebookContext,
} from "./_components/sidebar/listing-context";
import NotebookSidebarBody from "./_components/sidebar/NotebookSidebarBody";
import { useNotebookSidebar } from "./_components/sidebar/notebook-sidebar-state";
import AttachmentsScreen from "./attachments/AttachmentsScreen";
import NotesListScreen from "./notes/NotesListScreen";

/** Both listings belong to this notebook. Keep its tree, scroll and live subscription while the other pane loads. */
export default function ListingWorkspace(props: { ctx: ListingContext; listing: Listing }) {
  const ctx = notebookContext(props.ctx);
  const [listing, setListing] = createSignal(props.listing);
  // The shown list has no rows and could not be read again: its place says so, because "none yet" may no longer be true.
  const [unread, setUnread] = createSignal(false);
  const retry = () => (unread() ? () => void open(new URL(listing().graphBack, location.href)) : undefined);
  const toast = useToast();
  let pending: AbortController | undefined;
  let failure: string | undefined;
  const cancel = () => {
    pending?.abort();
    if (failure) toast.dismiss(failure);
    failure = undefined;
  };
  onCleanup(cancel);
  onBeforeLeave(cancel);

  const replaceAddress = (href: string) => navigate(href, { replace: true, scroll: "manual", viewTransition: false });
  const open = async (url: URL, link?: LinkNavigateEvent): Promise<void> => {
    cancel();
    const href = url.pathname + url.search;
    if (url.pathname !== `/app/notebooks/${ctx.notebook.id}/notes` && url.pathname !== `/app/notebooks/${ctx.notebook.id}/attachments`)
      return swapPage(href, { replace: !link });
    let departure = location.href;
    const startFocus = document.activeElement;
    const controller = new AbortController();
    pending = controller;
    const current = () => !controller.signal.aborted && departure === location.href;
    const replace = !link;
    let data: ListingResponse;
    try {
      const response = await fetch(href, { headers: { [LISTING_HEADER]: "1" }, signal: controller.signal, cache: "no-store" });
      if (!current()) return;
      if (response.redirected || response.status === 401 || response.status === 403 || response.status === 404) {
        documentNavigate(href, { replace });
        return;
      }
      if (!response.ok) throw new Error(`Listing request returned ${response.status}`);
      if (!response.headers.get("content-type")?.includes("application/json")) return swapPage(href, { replace });
      data = await response.json();
      if (!current()) return;
      if (
        data.userId !== ctx.userId ||
        data.permission !== ctx.permission ||
        data.notebookId !== ctx.notebook.id ||
        data.dateConfig.locale !== ctx.dateConfig.locale ||
        data.dateConfig.firstDayOfWeek !== ctx.dateConfig.firstDayOfWeek ||
        data.dateConfig.timeZone !== ctx.dateConfig.timeZone
      ) {
        documentNavigate(href, { replace });
        return;
      }
      if (
        data.listing.graphBack !== href ||
        data.presentationMode !== ctx.presentationMode ||
        url.pathname !== `/app/notebooks/${ctx.notebook.id}/${data.listing.kind}`
      )
        return swapPage(href, { replace });
    } catch {
      if (current()) {
        if (href === listing().graphBack && listing().total === 0) {
          setUnread(true);
          return;
        }
        // Back/Forward has already changed the address. Keep the shown list reloadable and the forward entry intact.
        if (replace) {
          replaceAddress(listing().graphBack);
          departure = location.href;
        }
        failure = toast(sidebar.t().listingLoadFailed, {
          status: "bad",
          keep: true,
          retry: () => current() && open(url, link),
        });
      }
      return;
    }
    if (link) link.push(href, { scroll: "manual", scrollSnapshot: link.captureScroll() });
    else if (location.pathname + location.search !== href) replaceAddress(href); // retry after a failed traversal
    if (location.pathname + location.search !== href) return;
    batch(() => {
      setUnread(false);
      setListing(data.listing);
    });
    layout.update({ title: data.title });
    if (document.activeElement === startFocus || document.activeElement === document.body) {
      const heading = document.querySelector<HTMLElement>("main h1");
      if (heading) {
        heading.tabIndex = -1;
        heading.focus({ preventScroll: true });
      }
    }
  };
  const follow = (nav: LinkNavigateEvent) => {
    // Following an unfiltered link clears a sidebar filter in both the URL and the tree.
    if (sidebar.filter().view) return swapPage(nav.url.href);
    return open(nav.url, nav);
  };
  const sidebar = useNotebookSidebar({
    ctx,
    get current() {
      return listing().kind;
    },
    get graphBack() {
      return listing().graphBack;
    },
    onListingNavigate: follow,
  });
  const traverse = ({ url, deferScrollRestore }: PopStateNavigationEvent) => {
    cancel();
    if (url.pathname + url.search === listing().graphBack) return;
    const done = deferScrollRestore();
    void open(url).finally(done);
  };
  onMount(() => onCleanup(listenPopState(traverse)));

  return (
    <>
      {/* k2b-ui gap: Nav tree (link + fold, lazy levels, drag and drop). The same tree serves both lists. */}
      <VisuallyHidden as="h1">{listing().kind === "notes" ? sidebar.t().allNotes : sidebar.t().attachments}</VisuallyHidden>
      <WorkspaceNavigationProvider navigation={sidebar.mobileNavigation} label={ctx.notebook.name} />
      <Workspace
        sidebar={<NotebookSidebarBody sidebar={sidebar} current={listing().kind} />}
        primary={
          listing().kind === "notes" && sidebar.canWrite
            ? { label: sidebar.t().newNote, icon: "pencil-plus", onClick: () => sidebar.actions.handleCreateNote() }
            : undefined
        }
      >
        <Show when={listing()} keyed>
          {(pane) =>
            pane.kind === "notes" ? (
              <NotesListScreen {...pane} ctx={ctx} sidebar={sidebar} onRetry={retry()} />
            ) : (
              <AttachmentsScreen {...pane} ctx={ctx} sidebar={sidebar} onRetry={retry()} />
            )
          }
        </Show>
      </Workspace>
    </>
  );
}
