import { highlight } from "@k2b/stdlib";
import { personColor } from "@k2b/ui";
import type { NotebookActivityActor } from "../../../../lib/activity-actions";
import type { TaskProgress } from "../../../../lib/note-insights";
import type { PresentationMode } from "../../../../lib/presentation-mode";
import { tagTone } from "../../../../lib/tag-tone";
import type { NoteHeadData } from "../../../../service/note-head";
import { dayAndTime } from "../../../lib/short-when";
import { buildTagPageUrl } from "../../../params";
import { notebookWorkspaceMessages } from "../../messages";

/** Who changed the note last and when, as far as it is known. */
export type LastChange = { by: NotebookActivityActor | null; at: string | null };
export type HeadPart = "change" | "links" | "files" | "tasks";
export type Writer = { id: string; name: string; color: string };

/** A heading of the contents as it is drawn. */
export type HeadHeading = {
  id: string;
  /** Stays the heading's own while the note is open, also when its words, and with them its id, change (`keepKeys`). */
  key: number;
  digest: string;
  /** Its place in Book's page; the editor finds a heading by its id. */
  anchor?: string;
  text: string;
  /** 0 for the headings of the highest level the note uses below its title. */
  depth: number;
  tasks: TaskProgress;
  changed: boolean;
  writers: Writer[];
};

/** What stands under the title now. */
export type NoteHeadState = {
  change: LastChange;
  links: number;
  files: number;
  tasks: TaskProgress;
  tags: string[];
  headings: HeadHeading[];
  /** The text has contents of its own (`:::toc`), so the note needs no second ones. */
  ownContents: boolean;
  /** The comparison with yesterday failed; `comparing` while it is tried again. */
  compare: "ready" | "failed" | "comparing";
  closed: boolean;
  expanded: boolean;
};

/** Contents help from three headings on; a shorter note shows them all anyway. */
export const CONTENTS_FROM = 3;
/** The contents open with this many headings; "n more headings" brings the rest. */
const CONTENTS_OPEN = 12;
/** The contents go this many levels below their highest one; what is deeper counts for the heading above it. */
const CONTENTS_DEPTH = 2;

/** The headings below the title, with what changed since yesterday and who writes where. */
export const headHeadings = (
  items: NoteHeadData["tocItems"],
  yesterday: NoteHeadData["yesterday"],
  writers: ReadonlyMap<string, Writer[]> = new Map(),
): HeadHeading[] => {
  const outline = items.filter((item) => !item.title);
  const base = Math.min(...outline.map((item) => item.level));
  const before = Array.isArray(yesterday) ? new Map(yesterday.map(({ id, digest }) => [id, digest])) : null;
  const headings: HeadHeading[] = [];
  for (const item of outline) {
    const changed = before !== null && before.get(item.id) !== item.digest;
    const here = writers.get(item.id) ?? [];
    const above = headings.at(-1);
    if (above && item.level - base > CONTENTS_DEPTH) {
      above.tasks = { done: above.tasks.done + item.tasks.done, total: above.tasks.total + item.tasks.total };
      above.changed ||= changed;
      above.writers = [...above.writers, ...here];
    } else
      headings.push({
        id: item.id,
        key: headings.length,
        digest: item.digest,
        anchor: item.anchor,
        text: item.text,
        depth: Math.min(CONTENTS_DEPTH, item.level - base),
        tasks: item.tasks,
        changed,
        writers: here,
      });
  }
  return headings;
};

/**
 * Gives each heading the key it had before the text changed, so whatever draws it keeps its element, and with it the
 * focus and a press that has begun. A heading is known by its words and the text under it, then by its words, and one
 * with new words by its place after the heading above it. Two headings with the same words are two.
 */
export const keepKeys = (before: readonly HeadHeading[], next: readonly HeadHeading[]): HeadHeading[] => {
  if (before.length === 0) return [...next];
  /** For each heading, its index in `before`. */
  const known = new Map<HeadHeading, number>();
  const free = new Set(before.keys());
  const take = (heading: HeadHeading, index: number | undefined) => {
    if (index === undefined || !free.delete(index)) return;
    known.set(heading, index);
  };
  for (const name of [(heading: HeadHeading) => JSON.stringify([heading.text, heading.digest]), (heading: HeadHeading) => heading.text]) {
    const waiting = Map.groupBy(free, (index) => name(before[index]!));
    for (const heading of next) if (!known.has(heading)) take(heading, waiting.get(name(heading))?.shift());
  }
  let above = -1;
  for (const heading of next) {
    if (!known.has(heading)) take(heading, above + 1);
    above = known.get(heading) ?? above;
  }
  let fresh = Math.max(...before.map(({ key }) => key));
  return next.map((heading) => {
    const index = known.get(heading);
    return { ...heading, key: index === undefined ? ++fresh : before[index]!.key };
  });
};

/** What the server knows: the page's first picture, before the browser follows the note. */
export const headState = (data: NoteHeadData): NoteHeadState => ({
  change: { by: data.noteAuthors.lastEditedBy, at: data.updatedAt },
  links: data.backlinksTotal + data.outgoing.length,
  files: data.attachments.length,
  tasks: { done: data.tasks.filter((task) => task.done).length, total: data.tasks.length },
  tags: data.tags,
  headings: headHeadings(data.tocItems, data.yesterday),
  ownContents: data.ownContents,
  compare: data.yesterday === "failed" ? "failed" : "ready",
  closed: false,
  expanded: false,
});

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => Array.from(word)[0]?.toUpperCase() ?? "")
    .join("");

const faceHtml = (person: { name: string; color?: string; src?: string }) =>
  person.src
    ? `<img class="nb-title-face" alt="" aria-hidden="true" src="${highlight.escape(person.src)}">`
    : `<span class="nb-title-face" aria-hidden="true" style="background:${highlight.escape(person.color ?? personColor(person.name))}">${highlight.escape(initials(person.name))}</span>`;

const partHtml = (part: HeadPart, lead: string, text: string) =>
  `<button type="button" class="nb-part" data-nb-part="${part}" aria-haspopup="dialog">${lead}<span>${highlight.escape(text)}</span></button>`;
const icon = (name: string) => `<i class="${name}" aria-hidden="true"></i>`;

type HeadOptions = {
  now: string;
  timeZone: string;
  locale: string;
  notebookId: string;
  /** How the notes behind a tag open; without one, as their notebook does. */
  presentationMode?: PresentationMode;
  /** The person writes here, so the tags end with a button that starts another one. */
  addsTags?: boolean;
};

/** Who changed the note last and when, in the words of the line: a button for its panel, or the words alone. */
const changeHtml = (change: LastChange, options: HeadOptions, still?: { current: boolean }): string => {
  if (!change.at) return "";
  const t = notebookWorkspaceMessages.resolve([options.locale]).t;
  // `now` only decides whether the year is told.
  const when = dayAndTime(change.at, { base: options.now, timeZone: options.timeZone, locale: options.locale });
  const by = change.by && change.by.kind !== "system" ? change.by : null;
  const src =
    by?.kind === "user" && by.id && by.avatarHash
      ? `/api/accounts/users/${encodeURIComponent(by.id)}/avatar?rev=${encodeURIComponent(by.avatarHash)}`
      : undefined;
  const lead = by ? faceHtml({ name: by.displayName, src }) : icon("ti ti-history");
  // A version of the past is no last change.
  const words =
    still && !still.current
      ? [by?.displayName, when].filter(Boolean).join(" · ")
      : by
        ? t.titleMeta({ name: by.displayName, when })
        : t.titleMetaAt({ when });
  return still ? `<span class="nb-part">${lead}<span>${highlight.escape(words)}</span></span>` : partHtml("change", lead, words);
};

const headingHtml = (heading: HeadHeading, locale: string) => {
  const t = notebookWorkspaceMessages.resolve([locale]).t;
  const names = heading.writers.map((writer) => writer.name).join(", ");
  const sr = (text: string) => `<span class="nb-sr"> · ${highlight.escape(text)}</span>`;
  const inside = [
    `<span class="nb-nm">${highlight.escape(heading.text || t.untitled)}</span>`,
    heading.changed
      ? `<span class="nb-dot" title="${highlight.escape(t.changedSinceYesterday)}"></span>${sr(t.changedSinceYesterday)}`
      : "",
    heading.writers.length > 0
      ? `<span class="nb-writers">${heading.writers.slice(0, 2).map(faceHtml).join("")}</span>${sr(t.writesHere({ names }))}`
      : "",
    heading.tasks.total > 0
      ? `<span class="nb-count" aria-hidden="true">${heading.tasks.done}/${heading.tasks.total}</span>${sr(t.tasksDone(heading.tasks))}`
      : "",
  ].join("");
  return `<li data-depth="${heading.depth}" data-nb-key="${heading.key}">${
    heading.anchor === undefined
      ? `<button type="button" data-nb-heading="${highlight.escape(heading.id)}">${inside}</button>`
      : `<a href="#${highlight.escape(encodeURIComponent(heading.anchor))}" data-nb-heading="${highlight.escape(heading.id)}">${inside}</a>`
  }</li>`;
};

export const showsContents = (state: NoteHeadState) => !state.ownContents && state.headings.length >= CONTENTS_FROM;

const contentsHtml = (state: NoteHeadState, locale: string): string => {
  if (!showsContents(state)) return "";
  const t = notebookWorkspaceMessages.resolve([locale]).t;
  const shown = state.expanded || state.headings.length <= CONTENTS_OPEN + 1 ? state.headings : state.headings.slice(0, CONTENTS_OPEN);
  const more = state.headings.length - shown.length;
  const foldable = state.headings.length > CONTENTS_OPEN + 1;
  return `<nav class="nb-contents" aria-label="${highlight.escape(t.contents)}"><button type="button" class="nb-contents-head" data-nb-contents="" aria-expanded="${!state.closed}">${highlight.escape(t.contents)} <em>${state.headings.length}</em>${icon("ti ti-chevron-down")}</button>${
    state.closed
      ? ""
      : `<ul>${shown.map((heading) => headingHtml(heading, locale)).join("")}</ul>${
          foldable
            ? `<button type="button" class="nb-contents-more" data-nb-more="" aria-expanded="${state.expanded}">${highlight.escape(more > 0 ? t.moreHeadings({ count: more }) : t.showLess)}</button>`
            : ""
        }${
          state.compare === "ready"
            ? ""
            : `<p class="nb-contents-failed"><span>${highlight.escape(t.compareFailed)}</span> <button type="button" data-nb-compare="" aria-busy="${state.compare === "comparing"}">${highlight.escape(t.retry)}</button></p>`
        }`
  }</nav>`;
};

/** The note's tags as its one property, left of the contents. A note without any has no row: "+" in the bar starts the first. */
const tagsHtml = (tags: readonly string[], options: HeadOptions): string => {
  if (tags.length === 0) return "";
  const t = notebookWorkspaceMessages.resolve([options.locale]).t;
  const chips = tags.map(
    (tag) =>
      `<span data-nb-key="${highlight.escape(tag)}"><a class="nb-tag" data-tone="${tagTone(tag)}" href="${highlight.escape(buildTagPageUrl(options.notebookId, tag, options.presentationMode))}">#${highlight.escape(tag)}</a></span>`,
  );
  const add = options.addsTags
    ? `<button type="button" class="nb-tag nb-tag-add" data-nb-add-tag="">${icon("ti ti-plus")}${highlight.escape(t.inlineTag)}</button>`
    : "";
  return `<div class="nb-props"><div class="nb-prop" role="group" aria-label="${highlight.escape(t.tags)}"><span class="nb-prop-name" aria-hidden="true">${icon("ti ti-tag")}${highlight.escape(t.tags)}</span><span class="nb-prop-value">${chips.join("")}${add}</span></div></div>`;
};

/**
 * What stands under a note's title: the line of who changed it last, its links, files and tasks, and below it the tags
 * with the contents to their right. One string for the server's preview, the editor and Book, so the three draw the same thing and nothing
 * moves when the browser takes over. Every name and word in it is escaped here.
 */
export const noteHeadHtml = (state: NoteHeadState, options: HeadOptions): string => {
  const t = notebookWorkspaceMessages.resolve([options.locale]).t;
  const parts = [
    changeHtml(state.change, options),
    state.links > 0 ? partHtml("links", icon("ti ti-link"), t.linkCount({ count: state.links })) : "",
    state.files > 0 ? partHtml("files", icon("ti ti-paperclip"), t.fileCount({ count: state.files })) : "",
    state.tasks.total > 0 ? partHtml("tasks", icon("ti ti-checklist"), t.tasksDone(state.tasks)) : "",
  ].join("");
  return `<div class="nb-head"><div class="nb-title-meta" role="group" aria-label="${highlight.escape(t.aboutNote)}">${parts}</div><div class="nb-head-row">${tagsHtml(state.tags, options)}${contentsHtml(state, options.locale)}</div></div>`;
};

/**
 * What stands under the title of a version in the note's history: who wrote it and when, its tags and its contents.
 * Nothing in it opens a panel or writes, and the row has the room that the note's has, so the text below stays where it
 * was.
 */
export const versionHeadHtml = (
  version: { change: LastChange; current: boolean; tags: string[]; headings: HeadHeading[]; ownContents: boolean },
  options: HeadOptions,
): string => {
  const t = notebookWorkspaceMessages.resolve([options.locale]).t;
  const { headings } = version;
  const shown = headings.length <= CONTENTS_OPEN + 1 ? headings : headings.slice(0, CONTENTS_OPEN);
  const more = headings.length - shown.length;
  const contents =
    version.ownContents || headings.length < CONTENTS_FROM
      ? ""
      : `<nav class="nb-contents" aria-label="${highlight.escape(t.contents)}"><div class="nb-contents-head">${highlight.escape(t.contents)} <em>${headings.length}</em></div><ul>${shown
          .map((heading) => headingHtml(heading, options.locale))
          .join(
            "",
          )}</ul>${more > 0 ? `<div class="nb-contents-more">${highlight.escape(t.moreHeadings({ count: more }))}</div>` : ""}</nav>`;
  return `<div class="nb-head"><div class="nb-title-meta">${changeHtml(version.change, options, version)}</div><div class="nb-head-row">${tagsHtml(version.tags, options)}${contents}</div></div>`;
};

/** Where the page's own text starts: after the note's symbol and cover (`bookLookHtml`, service/book.ts), nested divs. */
const textStart = (html: string): number => {
  if (!html.startsWith('<div class="nb-look"')) return 0;
  let depth = 0;
  for (const tag of html.matchAll(/<(\/?)div\b[^>]*>/g)) {
    depth += tag[1] ? -1 : 1;
    if (depth === 0) return tag.index + tag[0].length;
  }
  return 0;
};

/**
 * Book's article with what stands under its title: after the first heading when that is the note's title (`titleLines`).
 * A page whose first line is no title has it above its text, below the note's symbol and cover. An empty one has none, as
 * in the editor.
 */
export const withNoteHead = (html: string, head: string | null, titled: boolean): string => {
  const start = textStart(html);
  if (!head || html.slice(start).trim() === "") return html;
  const title = titled ? /^\s*<h1\b[^>]*>[\s\S]*?<\/h1>/.exec(html.slice(start)) : null;
  const at = start + (title?.[0].length ?? 0);
  return `${html.slice(0, at)}${head}${html.slice(at)}`;
};
