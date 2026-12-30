import { earlyViewOf } from "../frontend/[id]/_components/editor/early-view.fixture";
import { earlyViewHtml } from "../frontend/[id]/_components/editor/note-preview";
import { renderNotebookBook } from "./book-renderer";

/** The notes, files and boxes that a page shows: ids once and in their order, and for each box whether it is checked. */
export type Shown = { links: string[]; files: string[]; tasks: boolean[] };

/**
 * The signs of a link, which the editor leaves as text around a picture. A picture it draws stands as "\ufffc". No name of
 * a link holds another link.
 */
const AROUND_PICTURE =
  /\[((?:\\.|!\[[^[\]]*\]|\[[^[\]]*\](?!\((?:note|attach):)|(?!!\[)[^[\]\\])*)\]\((note|attach):\/\/(\w{6})[^[\])]*\)/g;
const PICTURE = /!\[[^[\]]*\](?:\(attach:\/\/(\w{6})|\[([^[\]]*)\])/g;

/**
 * Reads them from finished HTML, as a person finds them there: a link by where it leads, a file by its address. Where a link
 * around a picture is text from its start to its end, the page alone does not say whether it is an example in code. There
 * `counted` decides. That the editor counts those as Book does has a test of its own.
 */
export const shownIn = async (html: string, counted?: Pick<Shown, "links" | "files">): Promise<Shown> => {
  const links = new Set<string>();
  const files = new Set<string>();
  const tasks: boolean[] = [];
  const text: string[] = [];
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
    .on(".cm-image-widget", { element: () => void text.push("\ufffc") })
    .onDocument({ text: (piece) => void text.push(piece.text) })
    .transform(new Response(html))
    .text();
  const words = text.join("");
  for (const [, name, kind, id] of words.matchAll(AROUND_PICTURE)) {
    const noted = kind === "note" ? "links" : "files";
    if (name!.includes("\ufffc") || (name!.includes("![") && counted?.[noted].includes(id!))) (noted === "links" ? links : files).add(id!);
    for (const [, address, word] of name!.matchAll(PICTURE)) {
      const file = address ?? words.split(`[${word}]: attach://`)[1]?.slice(0, 6);
      if (file && counted?.files.includes(file)) files.add(file);
    }
  }
  return { links: [...links], files: [...files], tasks };
};

export const editorPage = (text: string): string => earlyViewHtml(earlyViewOf(text), undefined);
export const bookPage = (text: string) => renderNotebookBook({ markdown: text, notebookId: "ABC123", locale: "en" });
