import { fromJSON } from "seroval";
import { PROPS_COMMENT } from "../../packages/ssr/src/props-comment";

/** One island wrapper of server-rendered HTML with the props `@k2b/ssr` wrote for it. */
export type IslandProps = {
  tag: "solid-island" | "solid-client";
  /** The wrapper's `data-id`. */
  id: string;
  /** The wrapper's `data-file`, which the transform writes in development mode only. */
  file: string | undefined;
  /** The props as `mount()` reads them: Seroval JSON, parsed and decoded. */
  props: unknown;
  /** The serialized props as the HTML carries them, in UTF-8 bytes: what the browser downloads and parses. */
  bytes: number;
};

/** The wrapper elements the transform emits (`packages/ssr/src/transform.ts`). */
const WRAPPERS = ["solid-island", "solid-client"] as const;

/**
 * Every island's props in `html`, read where `@k2b/ssr` writes them: the comment `<!--ssr-props:{…}-->`, the wrapper's
 * first child (`packages/ssr/src/transform.ts`), parsed as `mount()` parses it. The sizes are for payload budgets.
 *
 * It throws instead of measuring nothing: on HTML without island wrappers, on a wrapper without its props comment, on a
 * props comment that belongs to no wrapper, and on a total of 0 bytes. When the format changes, a budget fails here
 * instead of passing on 0 bytes (#4649).
 */
export function islandProps(html: string): { islands: IslandProps[]; total: number } {
  const islands: IslandProps[] = [];
  const missing: string[] = [];
  const orphans: string[] = [];
  // The wrapper whose props comment may still come: a comment before its first child element, as in mount().
  let open: { tag: IslandProps["tag"]; id: string; file: string | undefined } | undefined;
  const close = () => {
    if (open) missing.push(`<${open.tag} data-id="${open.id}">`);
    open = undefined;
  };
  new HTMLRewriter()
    .on("*", {
      element(element) {
        close();
        const tag = WRAPPERS.find((wrapper) => wrapper === element.tagName);
        if (!tag) return;
        const wrapper = {
          tag,
          id: element.getAttribute("data-id") ?? "",
          file: element.getAttribute("data-file") ?? undefined,
        };
        open = wrapper;
        if (element.canHaveContent)
          element.onEndTag(() => {
            if (open === wrapper) close();
          });
      },
    })
    .onDocument({
      comments(comment) {
        if (!comment.text.startsWith(PROPS_COMMENT)) return;
        const text = comment.text.slice(PROPS_COMMENT.length);
        if (!open) {
          orphans.push(text.slice(0, 60));
          return;
        }
        islands.push({ ...open, props: fromJSON(JSON.parse(text)), bytes: Buffer.byteLength(text) });
        open = undefined;
      },
    })
    .transform(html);
  close();
  if (missing.length) throw new Error(`Island wrapper without its <!--${PROPS_COMMENT}…--> comment as first child: ${missing.join(", ")}`);
  if (orphans.length) throw new Error(`<!--${PROPS_COMMENT}…--> comment outside an island wrapper's first child: ${orphans.join(", ")}`);
  if (!islands.length)
    throw new Error("No island wrapper (<solid-island>, <solid-client>) in the HTML: a props budget on it measures nothing.");
  const total = islands.reduce((sum, island) => sum + island.bytes, 0);
  if (total === 0) throw new Error("The islands in the HTML carry 0 bytes of props: a props budget on it measures nothing.");
  return { islands, total };
}
