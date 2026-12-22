/** Lowercase without diacritics, so "gross" finds "Groß" and "uber" finds "Über". */
const fold = (text: string) =>
  text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/ß/g, "ss")
    .toLowerCase();
const words = (text: string) =>
  fold(text)
    .split(/[^\p{L}\p{N}$€%]+/u)
    .filter(Boolean);

/**
 * Every query word has to appear in the icon's names or keywords: as the start
 * of a word, or anywhere in one once it has three letters, so German compounds
 * such as "Kreditkarte" match "karte". A loose subsequence match let "gro" find
 * "warninG eRrOr", so it is not used. Ranked by where the query hits: the label
 * start, a label word, a keyword, then anywhere.
 */
export const searchIconOptions = <T extends { label: string; keywords?: readonly string[] }>(
  source: readonly T[],
  query: string,
  limit: number,
): T[] => {
  const tokens = words(query);
  if (tokens.length === 0) return [...source];
  const ranked: { option: T; rank: number }[] = [];
  for (const option of source) {
    const labelWords = words(String(option.label));
    const keywordWords = (option.keywords ?? []).flatMap(words);
    const all = [...labelWords, ...keywordWords];
    let rank = 0;
    for (const token of tokens) {
      const tokenRank = labelWords.some((word) => word.startsWith(token))
        ? 1
        : keywordWords.some((word) => word.startsWith(token))
          ? 2
          : token.length >= 3 && all.some((word) => word.includes(token))
            ? 3
            : undefined;
      if (tokenRank === undefined) {
        rank = -1;
        break;
      }
      rank = Math.max(rank, tokenRank);
    }
    if (rank < 0) continue;
    if (rank === 1 && labelWords[0]?.startsWith(tokens[0]!)) rank = 0;
    ranked.push({ option, rank });
  }
  return ranked
    .sort((left, right) => left.rank - right.rank || String(left.option.label).localeCompare(String(right.option.label)))
    .slice(0, limit)
    .map((entry) => entry.option);
};
