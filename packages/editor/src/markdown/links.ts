import { syntaxTree } from "@codemirror/language";
import type { EditorState, Extension, Range } from "@codemirror/state";
import { RangeSet } from "@codemirror/state";
import { Decoration, EditorView, type WidgetType } from "@codemirror/view";
import {
  type MarkdownReference,
  markdownLinkReference,
  markdownReferenceIcon,
  markdownReferenceType,
  markdownReferenceTypeLabel,
} from "@k2b/ui";
import type { SyntaxNode } from "@lezer/common";
import { type CursorZoneState, cursorZoneStateField, revealedSelection, selectionIntersectsRange } from "./_lib/cursor-zone-field";
import { escapeHtml } from "./_lib/escape-html";
import { type DrawnPart, HtmlWidget } from "./_lib/html-widget";
import { makeOpener } from "./_lib/link-opener";
import { namesOwnContent, targetOf } from "./_lib/link-target";
import { drawnImage } from "./images";
import { parseNoteLink } from "./lib/heading-anchors";
import { extractAttachmentId, isSafeMarkdownUrl, type MarkdownUrlOptions } from "./urls";

type LinkData = {
  label: string;
  url: string;
  /** Resolved final href: a note's path for `note://`, the attachment's content URL for `attach://`, otherwise the URL. */
  resolvedUrl: string;
  /** What the link names inside Cloud, classified as Book does; `null` for a web or mail link. */
  reference: MarkdownReference | null;
  /** Set if the link is an `attach://<shortId>` reference to a non-image blob. */
  attachmentId: string | null;
  options: MarkdownUrlOptions;
};

export class LinkWidget extends HtmlWidget {
  constructor(private linkData: LinkData) {
    super();
  }

  override html() {
    const { attachmentId, label, reference, resolvedUrl, url } = this.linkData;
    if (reference) {
      // A reference renders as the shared calm pill of rendered Markdown: icon
      // and text, no brackets, and a name that starts with its type.
      // The pill is drawn by `.k2b-reference`, so hover only darkens its fill.
      const type = markdownReferenceType(reference, label);
      const target = parseNoteLink(url)
        ? ` data-note-href="${escapeHtml(resolvedUrl)}"`
        : ` title="${escapeHtml(attachmentId ? label : url)}"${attachmentId ? ` data-attachment="${escapeHtml(attachmentId)}"` : ""}`;
      return `<span class="k2b-reference" data-reference="${type}"${target} aria-label="${escapeHtml(`${markdownReferenceTypeLabel(type, this.linkData.options.locale)}: ${label}`)}"><i class="k2b-reference__icon ti ${escapeHtml(markdownReferenceIcon(type, label))}" aria-hidden="true"></i>${escapeHtml(label)}</span>`;
    }
    // Web and mail links read like rendered ones: prose text with a thin
    // accent underline. CodeMirror handles caret placement and selection on
    // web link text; the ↗ opens it. Mail link text opens the link.
    const mail = /^(?:mailto|tel):/i.test(url);
    const title = ` title="${escapeHtml(url)}"`;
    const text = `<span class="cm-link-label k2b-text-link"${mail ? title : ""}>${escapeHtml(label)}</span>`;
    const arrow = `<i class="cm-link-icon k2b-text-link__external ti ti-arrow-up-right"${title} aria-label="${escapeHtml(label)}"></i>`;
    return `<span class="cm-link-widget">${text}${mail ? "" : arrow}</span>`;
  }

  override drawn(_state: EditorState, from: number): DrawnPart[] {
    return [{ kind: "link", url: this.linkData.url, from }];
  }

  override connect(element: HTMLElement, view: EditorView) {
    const { label, options, reference, resolvedUrl, url } = this.linkData;
    if (reference) {
      // The whole pill acts while the editor keeps its cursor: an attachment opens its preview (or asks to download),
      // anything else navigates as Book does. `note://<shortId>` is internal and not navigable; `resolvedUrl` carries
      // the full path. The shared helper uses client-side editor navigation
      // when mounted and falls back to document navigation otherwise.
      makeOpener(element, view, () => {
        if (options.openLink) options.openLink(resolvedUrl, url, label);
        else window.location.assign(resolvedUrl);
      });
      return;
    }
    const opener = element.querySelector<HTMLElement>(".cm-link-icon") ?? element.querySelector<HTMLElement>(".cm-link-label");
    if (opener) makeOpener(opener, view, () => window.open(resolvedUrl, "_blank", "noopener,noreferrer"));
  }

  override eq(other: WidgetType) {
    // Everything else derives from the label and the URL.
    return other instanceof LinkWidget && other.linkData.label === this.linkData.label && other.linkData.url === this.linkData.url;
  }

  override ignoreEvent(event: Event) {
    // Pills, mail labels and the ↗ open on click and keep the editor's
    // cursor; a press on them still starts a drag selection. A web link's
    // text passes its events to CodeMirror, which then positions the cursor
    // for editing.
    return event.type !== "mousedown" && event.target instanceof Element && event.target.closest(".cm-link-open") !== null;
  }
}

/** The link a node of the tree draws; `null` where the text stays as it is written. */
export const drawnLink = (state: EditorState, node: SyntaxNode, options: MarkdownUrlOptions): LinkWidget | null => {
  const target = targetOf(node, (from, to) => state.sliceDoc(from, to), syntaxTree(state));
  if (!target) return null;
  const { label, url } = target;
  // Only a reference shows more than its name, so only one without a name still shows something. An address in angle
  // brackets is its own name.
  if ((!label.trim() || node.name === "Autolink") && !namesOwnContent(url)) return null;
  const attachmentId = extractAttachmentId(url);
  // Internal `note://<shortId>` links, also to a heading, render as pills rather than external links.
  const note = parseNoteLink(url);
  const resolvedUrl = options.resolveUrl?.("link", url) ?? url;
  if (!isSafeMarkdownUrl(resolvedUrl)) return null;
  // The editor has no attachment metadata, so a file's type comes from its link text.
  const reference: MarkdownReference | null = attachmentId
    ? { kind: "file" }
    : note
      ? { kind: note.anchor ? "heading" : "note" }
      : markdownLinkReference(resolvedUrl);
  return new LinkWidget({ label, url, resolvedUrl, reference, attachmentId, options });
};

const findLinks = (state: EditorState, options: MarkdownUrlOptions): CursorZoneState => {
  const decorations: Range<Decoration>[] = [];
  const ranges: { from: number; to: number }[] = [];
  const cursor = revealedSelection(state)?.main;

  syntaxTree(state).iterate({
    enter: ({ name, from, to, node }) => {
      if (name !== "Link" && name !== "Autolink") return;
      ranges.push({ from, to });
      if (selectionIntersectsRange(cursor, from, to)) return;

      const widget = drawnLink(state, node, options);
      // A picture in the name of a link stands with the link below it (`imageExtension`).
      if (widget && !drawnImage(state, node.getChild("Image"), options)) decorations.push(Decoration.replace({ widget }).range(from, to));
    },
  });

  return {
    decorations: decorations.length > 0 ? RangeSet.of(decorations, true) : Decoration.none,
    ranges,
  };
};

export const linksExtension = (options: MarkdownUrlOptions = {}): Extension => {
  const stateField = cursorZoneStateField((state) => findLinks(state, options));

  const theme = EditorView.theme({
    ".cm-link-open": {
      cursor: "pointer",
    },
  });

  return [stateField, theme];
};
