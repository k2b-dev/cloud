import { highlight } from "@k2b/stdlib";
import type { NoteLook } from "../../../../lib/note-appearance";
import { noteLookMessages } from "./messages";

/** What a button of the note's look does. Each stands once in the page: as an offer behind the title, or as what it changes. */
export const NOTE_LOOK_BUTTON = "data-nb-look";
export type NoteOffer = "symbol" | "cover" | "property";

/**
 * The offers behind the title of a note: a symbol, a cover and the first property, each as long as the note has none.
 * They are a part of the title's line and take no room in it (note-look.port.css), so a title breaks as it does for a
 * person who may only read. The server's first view and the editor draw this same string (`titleLineExtension`).
 */
export const titleOffersHtml = (input: { look: NoteLook; property: boolean; open: NoteOffer | null; locale: string }): string => {
  const { t } = noteLookMessages.resolve([input.locale]);
  const offer = (name: NoteOffer, icon: string, label: string) => {
    const text = highlight.escape(label);
    return `<button type="button" class="nb-offer" ${NOTE_LOOK_BUTTON}="${name}" data-nb-key="${name}" aria-label="${text}" title="${text}" aria-haspopup="dialog" aria-expanded="${input.open === name}"><i class="ti ti-${icon}" aria-hidden="true"></i></button>`;
  };
  return `<span class="nb-offers" contenteditable="false"><span>${input.look.icon ? "" : offer("symbol", "mood-smile", t.addSymbol)}${
    input.look.cover ? "" : offer("cover", "photo", t.addCover)
  }${input.property ? offer("property", "list-details", t.addProperty) : ""}</span></span>`;
};
