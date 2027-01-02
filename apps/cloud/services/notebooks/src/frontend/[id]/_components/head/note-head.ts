import { anchorHash, parseNoteLink } from "@k2b/editor/markdown/lib/heading-anchors";
import type { PropertyValue } from "@k2b/editor/markdown/lib/property-block";
import { accountOf, type FactKind, isFactKind, isMemberKind, type ValueKind } from "@k2b/editor/values";
import { dates, fileIcons, highlight } from "@k2b/stdlib";
import { markdownReferenceTypeLabel, personColor } from "@k2b/ui";
import type { NotebookActivityActor } from "../../../../lib/activity-actions";
import { parseNoteIcon } from "../../../../lib/note-appearance";
import type { TaskProgress } from "../../../../lib/note-insights";
import {
  type NoteProperty,
  type NotePropertyValue,
  type PropertyMember,
  type PropertyPeople,
  personName,
  propertyTags,
  propertyValues,
} from "../../../../lib/note-properties";
import type { PresentationMode } from "../../../../lib/presentation-mode";
import { propertyMessages } from "../../../../lib/property-messages";
import { tagLabelHtml } from "../../../../lib/tag-label";
import type { Backlink } from "../../../../service/links";
import type { NoteHeadData } from "../../../../service/note-head";
import { dayAndTime } from "../../../lib/short-when";
import { buildNoteUrl, buildTagPageUrl } from "../../../params";
import { notebookWorkspaceMessages } from "../../messages";
import { notePropertyMessages } from "./property-messages";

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
  createdAt: string;
  change: LastChange;
  /** The notes that link here, as far as they are loaded, and how many there are. */
  backlinks: readonly Backlink[];
  backlinksTotal: number;
  /** The readable notes that this one links to, in its text or in a property. */
  outgoing: readonly Backlink[];
  files: number;
  fileNames: readonly string[];
  tasks: TaskProgress;
  /** The people in the properties; one that is missing here is not known yet. */
  people: PropertyPeople;
  tags: string[];
  /** The properties of the notebook, and the values of this note. */
  properties: readonly NoteProperty[];
  values: readonly PropertyValue[];
  /** The keys of properties that show without a value, because this person added them. */
  added: ReadonlySet<string>;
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
  createdAt: data.createdAt,
  change: { by: data.noteAuthors.lastEditedBy, at: data.updatedAt },
  backlinks: data.backlinks,
  backlinksTotal: data.backlinksTotal,
  outgoing: data.outgoing,
  files: data.attachments.length,
  fileNames: data.attachments.map(({ filename }) => filename),
  people: data.people,
  tasks: { done: data.tasks.filter((task) => task.done).length, total: data.tasks.length },
  tags: data.tags,
  properties: data.properties,
  values: data.propertyValues,
  added: new Set(),
  headings: headHeadings(data.tocItems, data.yesterday),
  ownContents: data.ownContents,
  compare: data.yesterday === "failed" ? "failed" : "ready",
  closed: false,
  expanded: false,
});

export const initials = (name: string) =>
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

const avatarOf = (person: { id: string | null; avatarHash: string | null }) =>
  person.id && person.avatarHash
    ? `/api/accounts/users/${encodeURIComponent(person.id)}/avatar?rev=${encodeURIComponent(person.avatarHash)}`
    : undefined;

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
  /** The person writes here: values and names of properties are buttons, and the tags end with one that starts another tag. */
  addsTags?: boolean;
};

const authorOf = (change: LastChange) => (change.by && change.by.kind !== "system" ? change.by : null);

/** Who changed the note last and when, in the words of the line; as a property, whose name says the rest, without them. */
const changeText = (change: LastChange, options: Pick<HeadOptions, "now" | "timeZone" | "locale">, named = false): string => {
  if (!change.at) return "";
  const t = notebookWorkspaceMessages.resolve([options.locale]).t;
  // `now` only decides whether the year is told.
  const when = dayAndTime(change.at, { base: options.now, timeZone: options.timeZone, locale: options.locale });
  const by = authorOf(change);
  if (named) return by ? `${by.displayName} · ${when}` : when;
  return by ? t.titleMeta({ name: by.displayName, when }) : t.titleMetaAt({ when });
};

const changeHtml = (change: LastChange, options: HeadOptions, named = false): string => {
  if (!change.at) return "";
  const by = authorOf(change);
  const src = by?.kind === "user" ? avatarOf(by) : undefined;
  return partHtml("change", by ? faceHtml({ name: by.displayName, src }) : icon("ti ti-history"), changeText(change, options, named));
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

export const KIND_ICONS: Record<ValueKind, string> = {
  text: "align-left",
  number: "hash",
  euro: "currency-euro",
  percent: "percentage",
  date: "calendar",
  checkbox: "checkbox",
  person: "user",
  tags: "tag",
  link: "link",
  created: "clock-plus",
  updated: "clock-edit",
  backlinks: "arrow-back-up",
  links: "arrow-forward-up",
  files: "paperclip",
  tasks: "checklist",
};

/** A property this note shows. */
export type HeadProperty = NotePropertyValue | (NoteProperty & { value: null });

/** Whether the note has anything to say for a fact; one without stays away, like a property without a value. */
const hasFact = (state: Omit<HeadValues, "values" | "added" | "people">, kind: FactKind): boolean =>
  ({
    created: true,
    updated: state.change.at !== null,
    backlinks: state.backlinksTotal > 0,
    links: state.outgoing.length > 0,
    files: state.files > 0,
    tasks: state.tasks.total > 0,
  })[kind];

type HeadValues = Pick<
  NoteHeadState,
  "properties" | "values" | "added" | "people" | "change" | "backlinksTotal" | "outgoing" | "files" | "tasks"
>;

/** What the facts of a note are told from. */
export type FactState = Pick<
  NoteHeadState,
  "createdAt" | "change" | "backlinks" | "backlinksTotal" | "outgoing" | "files" | "fileNames" | "tasks" | "people" | "properties"
>;

/** What an account or a note in a property is called today. */
export const memberNames =
  (state: Pick<NoteHeadState, "people" | "outgoing">, locale: string) =>
  (member: string): string | undefined => {
    const account = member.startsWith("user:") ? accountOf(member) : null;
    if (account) {
      const person = state.people[account];
      if (person) return personName(person, Object.values(state.people));
      return person === null
        ? propertyMessages.resolve([locale]).t.deletedAccount
        : notePropertyMessages.resolve([locale]).t.unknownAccount;
    }
    const note = parseNoteLink(member)?.noteId;
    const linked = note && state.outgoing.find(({ noteId }) => noteId === note);
    return linked ? linked.title || notebookWorkspaceMessages.resolve([locale]).t.untitled : undefined;
  };

/** The rows of the note, in the order of the notebook: what has a value in it, and what this person added. */
export const headProperties = (state: HeadValues, locale: string): HeadProperty[] => {
  const values = new Map(
    propertyValues(state.values, state.properties, locale, memberNames(state, locale)).map((property) => [property.key, property]),
  );
  return state.properties.flatMap((property) => {
    const empty: HeadProperty[] = state.added.has(property.key) ? [{ ...property, value: null }] : [];
    if (isFactKind(property.kind)) return hasFact(state, property.kind) ? [{ ...property, value: null }] : empty;
    return values.get(property.key) ?? empty;
  });
};

const boxHtml = (on: boolean) => `<i class="nb-prop-box ti ${on ? "ti-check" : ""}"${on ? ' data-on=""' : ""} aria-hidden="true"></i>`;

/** More notes than these stand behind a button that opens all of them. */
const LINKS_SHOWN = 6;

const signHtml = (symbol: string | null | undefined): string => {
  const sign = parseNoteIcon(symbol);
  return sign?.kind === "emoji"
    ? `<span class="k2b-reference__icon nb-emoji" aria-hidden="true">${highlight.escape(sign.emoji)}</span>`
    : `<i class="k2b-reference__icon ti ti-${highlight.escape(sign?.name ?? "file-text")}" aria-hidden="true"></i>`;
};

/** A note as the text draws a link to it, with its sign. */
const noteHtml = (note: { href: string; title: string; icon?: string | null }, locale: string) =>
  `<span data-nb-key="${highlight.escape(note.href)}"><a class="k2b-reference" data-reference="note" href="${highlight.escape(note.href)}" aria-label="${highlight.escape(`${markdownReferenceTypeLabel("note", locale)}: ${note.title}`)}">${signHtml(note.icon)}${highlight.escape(note.title)}</a></span>`;

const memberHtml = ({ member, text }: PropertyMember, kind: ValueKind, state: NoteHeadState, options: HeadOptions): string => {
  const words = highlight.escape(text);
  const key = highlight.escape(member ?? text);
  if (member === null) return `<span class="nb-prop-text" data-nb-key="${key}">${words}</span>`;
  if (kind === "person") {
    const person = state.people[accountOf(member) ?? ""];
    const face = person
      ? faceHtml({ name: person.name, src: avatarOf(person) })
      : `<span class="nb-title-face nb-face-unknown" aria-hidden="true">${icon("ti ti-user-question")}</span>`;
    return `<span class="nb-person" data-nb-key="${key}"${person ? ` title="${highlight.escape(person.account)}"` : ""}>${face}<span class="nb-person-name">${words}</span></span>`;
  }
  if (kind === "tags")
    return `<span data-nb-key="${key}">${tagLabelHtml(member, "a", ` href="${highlight.escape(buildTagPageUrl(options.notebookId, member, options.presentationMode))}"`)}</span>`;
  const note = parseNoteLink(member);
  if (!note)
    return `<span data-nb-key="${key}"><a class="k2b-text-link" href="${highlight.escape(member)}" title="${highlight.escape(member)}" target="_blank" rel="noopener noreferrer">${words}${icon("k2b-text-link__external ti ti-arrow-up-right")}</a></span>`;
  const linked = state.outgoing.find(({ noteId }) => noteId === note.noteId);
  const href = buildNoteUrl(linked?.notebookId ?? options.notebookId, note.noteId, options.presentationMode);
  return noteHtml({ href: `${href}${anchorHash(note.anchor)}`, title: text, icon: linked?.icon }, options.locale);
};

const linksHtml = (links: readonly Backlink[], total: number, options: HeadOptions): string => {
  const shown = links.slice(0, total > LINKS_SHOWN + 1 ? LINKS_SHOWN : total).map((link) =>
    noteHtml(
      {
        href: buildNoteUrl(link.notebookId, link.noteId, options.presentationMode),
        title: link.title || notebookWorkspaceMessages.resolve([options.locale]).t.untitled,
        icon: link.icon,
      },
      options.locale,
    ),
  );
  const more = total - shown.length;
  return (
    shown.join("") + (more > 0 ? partHtml("links", "", notePropertyMessages.resolve([options.locale]).t.moreNotes({ count: more })) : "")
  );
};

type FactOptions = Pick<HeadOptions, "now" | "timeZone" | "locale">;

const titles = (links: readonly Backlink[], total: number, locale: string): string => {
  const shown = links.map(({ title }) => title || notebookWorkspaceMessages.resolve([locale]).t.untitled);
  const more = total - links.length;
  return [...shown, ...(more > 0 ? [notePropertyMessages.resolve([locale]).t.moreNotes({ count: more })] : [])].join(", ");
};

/** A fact in words, for the page, print and PDF. */
const factText = (kind: FactKind, state: FactState, options: FactOptions): string => {
  const t = notebookWorkspaceMessages.resolve([options.locale]).t;
  if (kind === "created") return dates.formatDate(state.createdAt, { locale: options.locale, timeZone: options.timeZone });
  if (kind === "updated") return changeText(state.change, options, true);
  if (kind === "backlinks") return titles(state.backlinks, state.backlinksTotal, options.locale);
  if (kind === "links") return titles(state.outgoing, state.outgoing.length, options.locale);
  if (kind === "files") return state.fileNames.length === 0 ? t.fileCount({ count: state.files }) : state.fileNames.join(", ");
  return notePropertyMessages.resolve([options.locale]).t.doneOf(state.tasks);
};

/** What the text of a note does not say about its properties: the names in them, and what the note knows about itself. */
export type PrintedValues = { nameOf: (member: string) => string | undefined; facts: ReadonlyMap<string, string> };
export const printedValues = (state: FactState, options: FactOptions): PrintedValues => ({
  nameOf: memberNames(state, options.locale),
  facts: new Map(
    state.properties.flatMap(({ key, kind }) => (isFactKind(kind) && hasFact(state, kind) ? [[key, factText(kind, state, options)]] : [])),
  ),
});

/** What the note knows about itself, with the same buttons and links as the line under the title. */
const factHtml = (kind: FactKind, state: NoteHeadState, options: HeadOptions): string => {
  if (!hasFact(state, kind))
    return `<span class="nb-prop-empty">${highlight.escape(notePropertyMessages.resolve([options.locale]).t.none)}</span>`;
  if (kind === "created") return `<span class="nb-prop-text">${highlight.escape(factText(kind, state, options))}</span>`;
  if (kind === "updated") return changeHtml(state.change, options, true);
  if (kind === "backlinks") return linksHtml(state.backlinks, state.backlinksTotal, options);
  if (kind === "links") return linksHtml(state.outgoing, state.outgoing.length, options);
  if (kind === "files")
    return partHtml(
      "files",
      icon(
        state.fileNames.length === 1 ? (fileIcons.getFileIcon({ name: state.fileNames[0]!, type: "file" }) ?? "ti ti-file") : "ti ti-files",
      ),
      state.fileNames.length <= 3
        ? factText(kind, state, options)
        : `${state.fileNames.slice(0, 3).join(", ")} +${state.fileNames.length - 3}`,
    );
  const share = Math.round((state.tasks.done / state.tasks.total) * 100);
  return partHtml(
    "tasks",
    `<span class="nb-prop-bar" aria-hidden="true"><span style="width:${share}%"></span></span>`,
    factText(kind, state, options),
  );
};

const propertyHtml = (property: HeadProperty, state: NoteHeadState, options: HeadOptions): string => {
  const { t } = notePropertyMessages.resolve([options.locale]);
  const { key, name, kind } = property;
  const fact = isFactKind(kind);
  const members = property.value === null ? undefined : property.members;
  const unfit = property.value !== null && property.unfit;
  const box = kind === "checkbox" && !unfit;
  const on = property.value === true;
  const shown = fact
    ? factHtml(kind, state, options)
    : members
      ? members.map((member) => memberHtml(member, kind, state, options)).join('<span class="nb-sr">, </span>')
      : property.value === null
        ? box
          ? boxHtml(false)
          : `<span class="nb-prop-empty">${highlight.escape(t.empty)}</span>`
        : box
          ? `${boxHtml(on)}${options.addsTags ? "" : `<span class="nb-sr">${highlight.escape(property.text)}</span>`}`
          : `<span class="nb-prop-text">${highlight.escape(property.text)}</span>`;
  const reason = unfit ? t.unfit({ kind: propertyMessages.resolve([options.locale]).t[kind] }) : "";
  const sign = unfit ? `${icon("ti ti-alert-triangle")}<span class="nb-sr"> · ${highlight.escape(reason)}</span>` : "";
  const label = `${icon(`ti ti-${KIND_ICONS[kind]}`)}<span>${highlight.escape(name)}</span>`;
  const head = `<div class="nb-prop" role="group" data-nb-key="p:${key}" data-kind="${kind}"${fact ? ' data-fact=""' : ""}${unfit ? ' data-unfit=""' : ""} aria-label="${highlight.escape(name)}"${unfit ? ` title="${highlight.escape(reason)}"` : ""}>`;
  const plain = `<span class="nb-prop-value">${shown}${sign}</span>`;
  if (!options.addsTags) return `${head}<span class="nb-prop-name" aria-hidden="true">${label}</span>${plain}</div>`;
  const settings = `${head}<button type="button" class="nb-prop-name" data-nb-property="${key}" aria-label="${highlight.escape(t.settings({ name }))}">${label}</button>`;
  if (fact) return `${settings}${plain}</div>`;
  const value = box
    ? `role="checkbox" aria-checked="${on}" aria-label="${highlight.escape(name)}"`
    : `aria-label="${highlight.escape(`${t.changeValue({ name })}: ${property.value === null ? t.empty : property.text}${reason && ` · ${reason}`}`)}"`;
  // Links stand beside the button that changes them, which fills the place behind them: none lies in another.
  if (isMemberKind(kind) && kind !== "person")
    return `${settings}<button type="button" class="nb-prop-value nb-prop-behind" data-nb-value="${key}" ${value}></button><span class="nb-prop-value nb-prop-links">${shown}${sign}</span></div>`;
  // The letter in a face belongs to no name, so the button is named by what it shows and not by a second text.
  if (members)
    return `${settings}<button type="button" class="nb-prop-value" data-nb-value="${key}"><span class="nb-sr">${highlight.escape(t.changeValue({ name }))}: </span>${shown}${sign}</button></div>`;
  return `${settings}<button type="button" class="nb-prop-value" data-nb-value="${key}" ${value}>${shown}${sign}</button></div>`;
};

/** The note's properties and its tags, left of the contents. A note without any has no row. */
const propertiesHtml = (state: NoteHeadState, options: HeadOptions): string => {
  const rows = headProperties(state, options.locale).map((property) => propertyHtml(property, state, options));
  // A tag that stands in a property is not told twice.
  const own = new Set(propertyTags(state.values, state.properties));
  const tags = tagsHtml(
    state.tags.filter((tag) => !own.has(tag)),
    options,
  );
  if (rows.length === 0 && !tags) return "";
  const add = options.addsTags
    ? `<button type="button" class="nb-prop-add" data-nb-add-property="">${icon("ti ti-plus")}${highlight.escape(notePropertyMessages.resolve([options.locale]).t.property)}</button>`
    : "";
  return `<div class="nb-props">${rows.join("")}${tags}${add}</div>`;
};

/** A note without any tag has no row: "+" in the bar starts the first. */
const tagsHtml = (tags: readonly string[], options: HeadOptions): string => {
  if (tags.length === 0) return "";
  const t = notebookWorkspaceMessages.resolve([options.locale]).t;
  const chips = tags.map(
    (tag) =>
      `<span data-nb-key="${highlight.escape(tag)}">${tagLabelHtml(tag, "a", ` href="${highlight.escape(buildTagPageUrl(options.notebookId, tag, options.presentationMode))}"`)}</span>`,
  );
  const add = options.addsTags
    ? `<button type="button" class="nb-tag nb-tag-add" data-nb-add-tag="">${icon("ti ti-plus")}${highlight.escape(t.inlineTag)}</button>`
    : "";
  return `<div class="nb-prop" role="group" data-nb-key="tags" aria-label="${highlight.escape(t.tags)}"><span class="nb-prop-name" aria-hidden="true">${icon("ti ti-tag")}${highlight.escape(t.tags)}</span><span class="nb-prop-value">${chips.join("")}${add}</span></div>`;
};

/**
 * What stands under a note's title: the line of who changed it last, its links, files and tasks, and below it the
 * properties and tags with the contents to their right. One string for the server's preview, the editor and Book, so the three draw the same thing and nothing
 * moves when the browser takes over. Every name and word in it is escaped here.
 */
export const noteHeadHtml = (state: NoteHeadState, options: HeadOptions): string => {
  const t = notebookWorkspaceMessages.resolve([options.locale]).t;
  // What stands as a property is missing in the line.
  const facts = new Set(state.properties.map(({ kind }) => kind));
  const links = (facts.has("backlinks") ? 0 : state.backlinksTotal) + (facts.has("links") ? 0 : state.outgoing.length);
  const parts = [
    facts.has("updated") ? "" : changeHtml(state.change, options),
    links > 0 ? partHtml("links", icon("ti ti-link"), t.linkCount({ count: links })) : "",
    state.files > 0 && !facts.has("files") ? partHtml("files", icon("ti ti-paperclip"), t.fileCount({ count: state.files })) : "",
    state.tasks.total > 0 && !facts.has("tasks") ? partHtml("tasks", icon("ti ti-checklist"), t.tasksDone(state.tasks)) : "",
  ].join("");
  return `<div class="nb-head"><div class="nb-title-meta" role="group" aria-label="${highlight.escape(t.aboutNote)}">${parts}</div><div class="nb-head-row">${propertiesHtml(state, options)}${contentsHtml(state, options.locale)}</div></div>`;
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
