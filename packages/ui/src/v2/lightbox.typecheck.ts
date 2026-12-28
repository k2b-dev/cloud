import type { lightboxRenderers } from "../index";
import type { Lightbox, LightboxAction, LightboxFact, LightboxItem, LightboxProps } from "./index";

declare const actions: LightboxAction[];
declare const renderers: typeof lightboxRenderers;
const items: LightboxItem[] = [{ name: "Report.pdf", src: "/report.pdf", actions }];
const overlay = { items, index: 0, onIndexChange: (_index: number) => {}, onClose: () => {} };

export const full: Parameters<typeof Lightbox>[0] = { ...overlay, renderers: null };
export const inline: LightboxProps = { items, embedded: true, renderers: null, initialFit: "page" };
export const details: LightboxProps = {
  items,
  embedded: true,
  compact: true,
  onOpen: () => {},
  onPageChange: (_page: number) => {},
  renderers,
};
/** Two states of one draft: the identity of the file, not a flag. */
export const draft: LightboxItem[] = [1, 2].map((state) => ({ name: "Draft.pdf", src: `/draft.pdf?state=${state}`, stateOf: "draft:42" }));
// @ts-expect-error A flag would also hold for another file, so the property takes an identity.
export const flagged: LightboxItem = { name: "Draft.pdf", src: "/draft.pdf", stateOf: true };
/** A fact is text, a view of its own, or not known yet; the viewer draws no line for the last. */
const facts: LightboxFact[] = [
  { label: "Changed", value: "12 January 2027", icon: "ti ti-calendar" },
  { label: "Changed by", value: () => null },
  { label: "Folder", value: undefined },
  { label: "Changed on Friday, 09:12", value: "18 December 2026", place: "heading" },
  { label: "Folder", value: "Projects", icon: "ti ti-folder", place: "foot" },
];
// @ts-expect-error A fact stands first, at the lower edge, or in a row without `place`.
export const misplaced: LightboxFact = { label: "Folder", place: "head" };
export const described: LightboxItem = { name: "Report.pdf", src: "/report.pdf", facts };
// @ts-expect-error A fact needs the label that says what its value means.
export const unnamed: LightboxFact = { value: "12 January 2027" };
export const text: LightboxProps = { ...overlay, renderers };

// @ts-expect-error The package root only provides the text renderer.
export type RootViewer = typeof import("../index").Lightbox;
// @ts-expect-error The item type belongs to the v2 viewer.
export type RootItem = import("../index").LightboxItem;
// @ts-expect-error The per-file actions belong to the v2 viewer.
export type RootAction = import("../index").LightboxAction;
// @ts-expect-error There is only one contract for opening or embedding a file.
export type RootProps = import("../index").LightboxProps;
// @ts-expect-error Callers must choose the text renderer or explicitly pass null.
export const missingRenderer: LightboxProps = overlay;
// @ts-expect-error An overlay needs a controlled position and a close action.
export const missingControls: LightboxProps = { items, renderers: null };
// @ts-expect-error Over the page the head holds the way back, so it cannot be left out.
export const headless: LightboxProps = { ...overlay, compact: true, renderers: null };
// @ts-expect-error An embedded viewer restores its size when closed.
export const conflictingModes: LightboxProps = { ...overlay, embedded: true, renderers: null };
