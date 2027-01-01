/** What a search looks at: an icon of the list, or one an application gives. */
type Searched = { label: string; keywords?: readonly string[] };

const plain = (text: string) =>
  text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/ß/g, "ss");
const UMLAUTS = new Map([
  ["ä", "ae"],
  ["ö", "oe"],
  ["ü", "ue"],
]);

/** The words of a text, each in the two ways a person may write it: "Schlüssel" is "schlussel" and "schluessel". */
const spellings = (text: string): string[][] =>
  text
    .normalize("NFC")
    .toLowerCase()
    .split(/[^\p{L}\p{M}\p{N}$€%]+/u)
    .filter(Boolean)
    .map((word) => [...new Set([plain(word), plain(word.replace(/[äöü]/g, (letter) => UMLAUTS.get(letter)!))])]);

const indexed = new WeakMap<Searched, { label: string[][]; words: string[][] }>();
const indexOf = (option: Searched) => {
  let index = indexed.get(option);
  if (!index) {
    index = { label: spellings(option.label), words: (option.keywords ?? []).flatMap(spellings) };
    indexed.set(option, index);
  }
  return index;
};

type Fits = (word: string, token: string) => boolean;
const equal: Fits = (word, token) => word === token;
const begins: Fits = (word, token) => word.startsWith(token);
// from three letters on, so German compounds such as "Kreditkarte" match "karte" and "ei" does not match half the list
const holds: Fits = (word, token) => token.length >= 3 && word.includes(token);
const some = (word: readonly string[], token: readonly string[], fits: Fits) =>
  word.some((left) => token.some((right) => fits(left, right)));

/** How well one option answers all words of the query, 0 the best; undefined when a word of it is not there. */
const rankOf = (option: Searched, tokens: readonly string[][]) => {
  const { label, words } = indexOf(option);
  const begun =
    tokens.length <= label.length && tokens.every((token, at) => some(label[at]!, token, at < tokens.length - 1 ? equal : begins));
  if (begun) return tokens.length === label.length && some(label.at(-1)!, tokens.at(-1)!, equal) ? 0 : 1;
  let rank = 0;
  for (const token of tokens) {
    const any = (list: readonly string[][], fits: Fits) => list.some((word) => some(word, token, fits));
    const own = any(label, equal)
      ? 2
      : any(label, begins)
        ? 3
        : any(words, equal)
          ? 4
          : any(words, begins)
            ? 5
            : any(label, holds) || any(words, holds)
              ? 6
              : undefined;
    if (own === undefined) return;
    rank = Math.max(rank, own);
  }
  return rank;
};

/**
 * The options that hold every word of the query, in their label or their other words. First those whose label is what was
 * typed, then those whose label begins with it, holds the word, and then the other words in the same order; equal ones in
 * the order of `compare`.
 */
export const searchIcons = <T extends Searched>(
  source: readonly T[],
  query: string,
  compare: (left: string, right: string) => number,
): T[] => {
  const tokens = spellings(query);
  // an emoji or a lone sign is no word, and no icon answers it
  if (!tokens.length) return [];
  return source
    .flatMap((option) => {
      const rank = rankOf(option, tokens);
      return rank === undefined ? [] : [{ option, rank }];
    })
    .sort((left, right) => left.rank - right.rank || compare(left.option.label, right.option.label))
    .map(({ option }) => option);
};

/**
 * The names that hold every word of the query: the name itself first, then those that begin with it, those with a word
 * that begins so, and the rest, each in the order of the alphabet. The names are English, so a word with an umlaut or a
 * sign such as "€" is in none of them.
 */
export const searchIconNames = (names: readonly string[], query: string): string[] => {
  const tokens = spellings(query);
  if (!tokens.length || tokens.some((spelled) => spelled.length > 1)) return [];
  const words = tokens.map(([token]) => token!);
  const phrase = words.join("-");
  const ranked: string[][] = [[], [], [], []];
  for (const name of names) {
    const begun = (word: string) => name.startsWith(word) || name.includes(`-${word}`);
    if (!words.every((word) => begun(word) || (word.length >= 3 && name.includes(word)))) continue;
    ranked[name === phrase ? 0 : name.startsWith(phrase) ? 1 : words.every(begun) ? 2 : 3]!.push(name);
  }
  return ranked.flat();
};
