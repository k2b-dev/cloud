import { type PDFArray, PDFBool, PDFDict, type PDFHexString, PDFName, type PDFObject, PDFRef, type PDFString } from "@cantoo/pdf-lib";
import { Grammar } from "./grammar";
import type { Resources } from "./resources";
import type { Roles } from "./roles";
import { isText, name, type Pace, perSource, type Source, type SourcePage } from "./source";

const ANNOTS = name("Annots");
const P = name("P");
const T = name("T");

/** Comments, links and places of fields with the pages that list them, and the videos among them by title. */
const onPages = perSource(async (source: Source, pages: readonly SourcePage[], pace: Pace) => {
  const places = new Map<PDFObject, PDFRef[]>();
  const videos = new Map<string, PDFObject[]>();
  for (const page of pages) {
    if (pace.due) await pace.pause();
    for (const value of source.items(page.dict, ANNOTS)) {
      const known = places.get(value);
      if (known) {
        known.push(page.ref);
        continue;
      }
      const dict = source.dict(value);
      if (!dict) continue;
      // Known by its reference and by itself: what it says about its page can be wrong.
      const list = [page.ref];
      places.set(value, list).set(dict, list);
      const title = source.get(dict.get(name("Subtype"))) === name("Movie") ? source.get(dict.get(T)) : undefined;
      if (!isText(title)) continue;
      const same = videos.get(source.shown(title));
      if (same) same.push(value);
      else videos.set(source.shown(title), [value]);
    }
  }
  return { places, videos };
});

/**
 * The result has no tags. An action, a comment or a layer can stand in the tree in the place of a tag. `roles` say what it is for the
 * rest of the document, and it stays that unless it is written as a tag.
 */
export const isTag = (source: Source, roles: Roles, dict: PDFDict) => {
  if (!source.roles.has(dict, "tag") || !(source.get(dict.get(name("S"))) instanceof PDFName)) return false;
  const [above, inside] = [source.dict(dict.get(P)), source.get(dict.get(name("K")))];
  return (
    roles.of(dict).length === 0 ||
    dict.has(name("Pg")) ||
    // A group of drawings can have the entry as well, as `true` or `false`.
    (inside !== undefined && !(inside instanceof PDFBool)) ||
    (above !== undefined && source.roles.has(above, "tag", "tags"))
  );
};

/** What one result needs to know when it does not have all pages of its file. */
export class LeaveOut {
  readonly grammar: Grammar;
  /** Fields and layers that are not in the result. */
  readonly without: ((value: PDFObject) => boolean)[] = [];
  /** Fields whose own place lies on a page that is left out, while other fields below them stay. They keep no place. */
  readonly unplaced = new Set<PDFObject>();
  /** Lists that the result has without some of their items. */
  readonly shorter = new Map<PDFArray, PDFArray>();
  /** Says that a name stands for fields that are all gone. */
  lostField: (field: string) => boolean = () => false;

  private constructor(
    private readonly source: Source,
    roles: Roles,
    private readonly found: { places: ReadonlyMap<PDFObject, readonly PDFRef[]>; videos: ReadonlyMap<string, readonly PDFObject[]> },
    private readonly lacksPage: (value: PDFObject) => boolean,
    readonly resources: Resources,
  ) {
    this.grammar = new Grammar(source, roles, (value) => this.isGone(value), this.shorter);
  }
  static async start(
    source: Source,
    pages: readonly SourcePage[],
    roles: Roles,
    lacksPage: (value: PDFObject) => boolean,
    resources: Resources,
    pace: Pace,
  ) {
    return new LeaveOut(source, roles, await onPages(source, pages, pace), lacksPage, resources);
  }

  /** The pages that show it. `named`: if none does, the one that it names. */
  pagesOf(value: PDFObject, named = true): readonly PDFRef[] | undefined {
    const places = this.found.places.get(value);
    if (places || !named) return places;
    // No list has it, but it says where it belongs.
    const dict = value instanceof PDFRef || value instanceof PDFDict ? this.source.dict(value) : undefined;
    const page = dict && this.grammar.roles.has(dict, "annotation") ? dict.get(P) : undefined;
    return page instanceof PDFRef ? [page] : undefined;
  }
  /** `page`: a page of the result shows it. `gone`: only other pages do. Undefined when no page shows it. */
  placeOf(value: PDFObject): "page" | "gone" | undefined {
    const pages = this.pagesOf(value);
    if (pages) this.source.spend(pages.length);
    if (pages?.every((page) => this.lacksPage(page))) return "gone";
    return this.found.places.has(value) ? "page" : undefined;
  }
  /** The object belongs to a page that is left out, or to something that no page of the result shows. */
  isGone(value: PDFObject): boolean {
    if (!(value instanceof PDFRef || value instanceof PDFDict) || this.unplaced.has(value)) return false;
    if (this.lacksPage(value) || this.placeOf(value) === "gone" || this.without.some((lacks) => lacks(value))) return true;
    const dict = this.source.dict(value);
    // An article goes over many pages, and its parts lead from one to the next.
    return dict !== undefined && (this.grammar.roles.has(dict, "thread", "bead") || isTag(this.source, this.grammar.roles, dict));
  }
  /** The result has none of the videos with this title. */
  lostVideo(title: string): boolean {
    const videos = this.found.videos.get(title);
    if (videos) this.source.spend(videos.length);
    return videos?.every((video) => this.isGone(video)) ?? false;
  }
  /** The first video with this title. One whose title only looks the same is another one. */
  video(title: PDFString | PDFHexString): PDFRef | undefined {
    const { source } = this;
    const videos = this.found.videos.get(source.shown(title)) ?? [];
    source.spend(videos.length);
    return videos.find((video): video is PDFRef => {
      const own = source.get(source.dict(video)?.get(T));
      return video instanceof PDFRef && isText(own) && source.bytes(own) === source.bytes(title);
    });
  }
}
