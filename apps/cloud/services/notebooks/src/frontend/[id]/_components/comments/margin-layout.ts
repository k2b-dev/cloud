/**
 * Where a note's comments stand. A comment stands as a card beside its passage where at least 200 px are free there and
 * nothing that is wider than the text is on the card's height. Everywhere else a face stands at the edge, and a click
 * opens the same card. Each card is decided for itself. Nothing here moves the text.
 */

/** The room between the text and its cards; a face at the edge of the text fits into it. */
const CARD_SPACE = 28;
/** The room right of the cards: the lines of the contents stand there (note-head.port.css). */
const EDGE = 44;
const CARD_MIN = 200;
const CARD_MAX = 300;
export const CARD_GAP = 10;
export const FACE = 26;
/** A face beside a table on a phone: the note's margin there is 20 px. */
export const FACE_SMALL = 18;

/** The room right of the text: whether a card stands there, where it begins and how wide it is. */
export const cardRoom = (host: number, textEnd: number): { beside: boolean; width: number; left: number } => {
  const free = host - textEnd - CARD_SPACE - EDGE;
  return free >= CARD_MIN
    ? { beside: true, width: Math.min(CARD_MAX, Math.floor(free)), left: Math.round(textEnd + CARD_SPACE) }
    : { beside: false, width: Math.min(CARD_MAX, host - 2 * 16), left: 0 };
};

export type Band = { top: number; bottom: number };
type CardPlace = { top: number; beside: boolean };
/** `beside` the text, or `open` over it. A card without a form waits behind its face. */
export type CardForm = { form: "beside" | "open"; top: number; left: number };

const meets = (bands: readonly Band[], top: number, height: number) => bands.some((band) => band.top < top + height && band.bottom > top);

/**
 * Places the cards, which come in the order of their passages. Each wants the height of its passage and moves down until
 * it meets no card before it. A card that meets something wide there becomes a face and takes no room. One that `waits`
 * stays behind its face: what is wide beside it is not drawn at the moment.
 *
 * `pinned` is the card that a person opened from its passage: it stands exactly there, and the cards before it move up.
 * Without enough room above, all of them come down in order, as without a pinned card.
 */
export const placeCards = (
  cards: readonly { want: number; height: number; waits?: boolean }[],
  { wide, pinned = -1, minTop = 0 }: { wide: readonly Band[]; pinned?: number; minTop?: number },
): CardPlace[] => {
  const wants = cards.map((card) => Math.max(minTop, card.want));
  const fits = (index: number, top: number) => !cards[index]!.waits && !meets(wide, top, cards[index]!.height);
  const placed: CardPlace[] = wants.map((top) => ({ top, beside: false }));
  const down = (from: number, start: number) => {
    let next = start;
    for (let index = from; index < cards.length; index++) {
      const top = Math.max(wants[index]!, next);
      if (!fits(index, top)) continue;
      placed[index] = { top, beside: true };
      next = top + cards[index]!.height + CARD_GAP;
    }
  };
  const open = cards[pinned];
  if (!open || !fits(pinned, wants[pinned]!)) {
    down(0, minTop);
    return placed;
  }
  let above = wants[pinned]!;
  for (let index = pinned - 1; index >= 0; index--) {
    const top = Math.min(wants[index]!, above - cards[index]!.height - CARD_GAP);
    if (top < minTop) {
      for (let back = index + 1; back < pinned; back++) placed[back] = { top: wants[back]!, beside: false };
      down(0, minTop);
      return placed;
    }
    if (!fits(index, top)) continue;
    placed[index] = { top, beside: true };
    above = top;
  }
  placed[pinned] = { top: wants[pinned]!, beside: true };
  down(pinned + 1, wants[pinned]! + open.height + CARD_GAP);
  return placed;
};

/** Faces that would cover each other share one. */
export const groupFaces = <T extends { top: number }>(faces: readonly T[]): T[][] => {
  const groups: T[][] = [];
  for (const face of [...faces].sort((a, b) => a.top - b.top)) {
    const last = groups.at(-1);
    if (last && face.top - last[0]!.top < FACE + 2) last.push(face);
    else groups.push([face]);
  }
  return groups;
};
