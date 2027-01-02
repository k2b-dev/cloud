import { describe, expect, test } from "bun:test";
import { CARD_GAP, cardRoom, FACE, groupFaces, placeCards } from "./margin-layout";

/** The same numbers in every run. */
const numbers = (seed: number) => () => {
  seed = (seed * 1_664_525 + 1_013_904_223) % 4_294_967_296;
  return seed / 4_294_967_296;
};

describe("the room beside the text", () => {
  test("a card needs 200 px beside the text, and grows to 300 px", () => {
    const text = 868;
    const edges = 28 + 44;
    expect(cardRoom(text + edges + 199, text)).toMatchObject({ beside: false });
    expect(cardRoom(text + edges + 200, text)).toEqual({ beside: true, width: 200, left: text + 28 });
    expect(cardRoom(text + edges + 250, text)).toMatchObject({ beside: true, width: 250 });
    expect(cardRoom(text + edges + 900, text)).toMatchObject({ beside: true, width: 300 });
  });

  test("a card that opens over the text stays inside a narrow page", () => {
    expect(cardRoom(300, 280)).toMatchObject({ beside: false, width: 268 });
  });
});

describe("the places of the cards", () => {
  test("cards of one line stand below each other, each from its passage on", () => {
    expect(
      placeCards(
        [
          { want: 100, height: 80 },
          { want: 100, height: 60 },
          { want: 400, height: 60 },
        ],
        { wide: [] },
      ),
    ).toEqual([
      { top: 100, beside: true },
      { top: 180 + CARD_GAP, beside: true },
      { top: 400, beside: true },
    ]);
  });

  test("a card that meets something wide is a face and leaves its room to the next one", () => {
    const cards = [
      { want: 100, height: 80 },
      { want: 110, height: 200 },
      { want: 120, height: 40 },
    ];
    expect(placeCards(cards, { wide: [{ top: 300, bottom: 500 }] })).toEqual([
      { top: 100, beside: true },
      { top: 110, beside: false },
      { top: 180 + CARD_GAP, beside: true },
    ]);
  });

  test("a card opened from its passage stands there, and the cards before it move up", () => {
    const cards = [
      { want: 300, height: 80 },
      { want: 300, height: 80 },
      { want: 320, height: 80 },
    ];
    expect(placeCards(cards, { wide: [], pinned: 1 }).map(({ top }) => top)).toEqual([300 - CARD_GAP - 80, 300, 380 + CARD_GAP]);
    // no room above: all stand in order, as before
    const high = cards.map((card) => ({ ...card, want: 40 }));
    expect(placeCards(high, { wide: [], pinned: 1 })).toEqual(placeCards(high, { wide: [] }));
  });

  test("a card that waits stays behind its face, and the next one takes the room", () => {
    const cards = [
      { want: 0, height: 50, waits: true },
      { want: 0, height: 50 },
    ];
    expect(placeCards(cards, { wide: [] }).map(({ beside }) => beside)).toEqual([false, true]);
  });

  test("in any mix, no card covers another one or something wide, none stands above its room, and the order stays", () => {
    const next = numbers(6947);
    for (let round = 0; round < 3000; round++) {
      const cards = Array.from({ length: 1 + Math.floor(next() * 14) }, () => ({
        want: Math.floor(next() * 1500) - 20,
        height: 40 + Math.floor(next() ** 3 * 900),
      })).sort((a, b) => a.want - b.want);
      const wide = Array.from({ length: Math.floor(next() * 4) }, () => {
        const top = Math.floor(next() * 1500);
        return { top, bottom: top + 20 + Math.floor(next() * 400) };
      });
      const minTop = next() < 0.3 ? 32 : 0;
      const pinned = next() < 0.5 ? Math.floor(next() * cards.length) : -1;
      const placed = placeCards(cards, { wide, pinned, minTop });
      let end = minTop;
      for (const [index, { top, beside }] of placed.entries()) {
        if (!beside) continue;
        const bottom = top + cards[index]!.height;
        expect(top).toBeGreaterThanOrEqual(end);
        expect(wide.some((band) => band.top < bottom && band.bottom > top)).toBe(false);
        end = bottom + CARD_GAP;
      }
    }
  });
});

test("faces that would cover each other share one", () => {
  const groups = groupFaces([{ top: 200 }, { top: 100 }, { top: 100 + FACE }, { top: 104 }]);
  expect(groups.map((group) => group.map(({ top }) => top))).toEqual([[100, 104, 100 + FACE], [200]]);
});
