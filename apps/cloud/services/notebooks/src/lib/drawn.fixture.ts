import { earlyViewOf } from "../frontend/[id]/_components/editor/early-view.fixture";
import { earlyViewHtml } from "../frontend/[id]/_components/editor/note-preview";
import { renderNotebookBook } from "./book-renderer";

/** The notes, files and boxes that a page shows: ids once and in their order, and for each box whether it is checked. */
export type Shown = { links: string[]; files: string[]; tasks: boolean[] };

/** Reads them from finished HTML, as a person finds them there: a link by where it leads, a file by its address. */
export const shownIn = async (html: string): Promise<Shown> => {
  const links = new Set<string>();
  const files = new Set<string>();
  const tasks: boolean[] = [];
  const read = (address: string | null) => {
    const [, kind, id] = /\/(notes|attachments)\/(\w{6})(?:[/?#]|$)/.exec(address ?? "") ?? [];
    if (id) (kind === "notes" ? links : files).add(id);
  };
  await new HTMLRewriter()
    .on("a[href], [data-note-href], img[src], [data-attachment]", {
      element(element) {
        for (const name of ["href", "data-note-href", "src"]) read(element.getAttribute(name));
        const file = element.getAttribute("data-attachment");
        if (file) files.add(file);
      },
    })
    .on('input[type="checkbox"]', { element: (element) => void tasks.push(element.hasAttribute("checked")) })
    .transform(new Response(html))
    .text();
  return { links: [...links], files: [...files], tasks };
};

export const editorPage = (text: string): string => earlyViewHtml(earlyViewOf(text), undefined);
export const bookPage = (text: string) => renderNotebookBook({ markdown: text, notebookId: "ABC123", locale: "en" });
