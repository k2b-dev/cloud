import { Dropdown, type DropdownAction, type DropdownAnchor, type DropdownItem, LocaleProvider } from "@k2b/ui";
import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { apiClient } from "@/api/client";
import { noteEmoji, noteSignClass } from "../../lib/note-appearance";
import type { PresentationMode } from "../../lib/presentation-mode";
import { notebookWorkspaceMessages } from "../[id]/messages";
import { buildNoteUrl, buildTagPageUrl } from "../params";

/** The newest notes stand in the menu, all of them in the list of notes. */
const SHOWN = 20;

const taggedNotes = async (notebookId: string, tag: string) => {
  const response = await apiClient[":id"].tree.list.$get({
    param: { id: notebookId },
    query: { view: "tag", tag, offset: "0", limit: String(SHOWN) },
  });
  if (!response.ok) throw new Error(`Failed to load notes (${response.status})`);
  return response.json();
};

export type TagMenuOptions = {
  notebookId: string;
  /** The name of the tag, without "#". */
  tag: string;
  anchor: DropdownAnchor;
  /** An element of the page that the menu belongs to. */
  page: Element;
  /** In which view the notes open. */
  mode?: PresentationMode;
  /** Opens a note in place. Without it the link does it. */
  follow?: (href: string) => void;
  /** Takes the tag out of the text, where the person can write. */
  remove?: { allowed: () => boolean; run: () => void };
  /** Where the focus goes as the menu closes. */
  returnFocus: () => HTMLElement | undefined;
  onClose?: () => void;
};

let closeOpen: (() => void) | undefined;

/** The menu of a tag: the notes with it that this person may see, as the server says, and "Remove tag". */
export const openTagMenu = (options: TagMenuOptions): (() => void) => {
  closeOpen?.();
  const locale = document.documentElement.lang || "en";
  const { t } = notebookWorkspaceMessages.resolve([locale]);
  const host = document.createElement("div");
  host.className = "k2b-ui nb-tag-menu-host";
  (options.page.closest("[data-k2-workspace]") ?? document.body).append(host);
  const anchor = options.anchor instanceof HTMLElement ? options.anchor : undefined;
  let open: ((anchor: DropdownAnchor, returnFocus: () => HTMLElement | undefined) => void) | undefined;
  let close = () => {};
  let gone = false;

  const dispose = render(() => {
    const [notes, setNotes] = createSignal<Awaited<ReturnType<typeof taggedNotes>> | "loading" | "failed">("loading");
    const load = () => {
      setNotes("loading");
      taggedNotes(options.notebookId, options.tag).then(
        (list) => {
          if (gone) return;
          const entries = () => [...host.querySelectorAll<HTMLElement>("[role=menuitem]:not([aria-disabled=true])")];
          // The notes come above what stood there first. Whoever has not moved yet begins with the first note.
          const atStart = entries()[0] === document.activeElement;
          setNotes(list);
          if (atStart) entries()[0]?.focus({ preventScroll: true });
        },
        () => !gone && setNotes("failed"),
      );
    };
    load();
    const entry = (href: string, item: Pick<DropdownAction, "label" | "icon" | "class">): DropdownAction => {
      const { follow } = options;
      return { ...item, href, ...(follow ? { action: () => follow(href) } : {}) };
    };
    const found = (): DropdownAction[] => {
      const list = notes();
      if (list === "loading") return [{ label: t.tagNotesLoading, icon: "ti ti-loader-2 animate-spin", disabled: true }];
      if (list === "failed") return [{ label: t.tagNotesFailed, icon: "ti ti-refresh", closeOnSelect: false, action: load }];
      return list.items.map((note) => {
        const emoji = noteEmoji(note.icon);
        const title = note.title || t.untitled;
        return entry(buildNoteUrl(options.notebookId, note.id, options.mode), {
          label: emoji ? `${emoji} ${title}` : title,
          icon: emoji ? undefined : noteSignClass(note.icon, "ti ti-file-text"),
        });
      });
    };
    const heading = () => {
      const list = notes();
      return typeof list === "string" ? `#${options.tag}` : t.tagNotes({ count: list.total });
    };
    const items = (): DropdownItem[] => [
      { sectionLabel: heading(), items: found() },
      {
        items: [
          entry(buildTagPageUrl(options.notebookId, options.tag, options.mode), { label: t.tagNotesAll, icon: "ti ti-list" }),
          ...(options.remove?.allowed()
            ? [
                {
                  label: t.removeInlineTag,
                  icon: "ti ti-x",
                  variant: undefined, // not red: it takes one word out of the text, and undo brings it back
                  action: options.remove.run,
                },
              ]
            : []),
        ],
      },
    ];
    return (
      <LocaleProvider locale={locale}>
        <Dropdown.Root
          lazy
          width="18rem"
          label={t.tagButton({ tag: options.tag })}
          items={items()}
          openAt={(show) => {
            open = show;
          }}
          closeWith={(end) => {
            close = end;
          }}
          onClose={() => end()}
        />
      </LocaleProvider>
    );
  }, host);

  const end = () => {
    if (gone) return;
    gone = true;
    if (closeOpen === closeThis) closeOpen = undefined;
    anchor?.removeAttribute("aria-expanded");
    options.onClose?.();
    // The entry that was chosen still runs.
    setTimeout(() => {
      dispose();
      host.remove();
    });
  };
  const closeThis = () => {
    close();
    end();
  };
  closeOpen = closeThis;
  anchor?.setAttribute("aria-expanded", "true");
  open?.(options.anchor, options.returnFocus);
  return closeThis;
};
