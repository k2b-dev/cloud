/**
 * Filegate's name search, ported for S3 storage so a search finds, ranks and highlights the same entries on both
 * backends. Each function follows its Go original in Filegate's `domain` package (match.go, search_highlights.go,
 * search_relevance.go, search_filters.go); the tests carry over Filegate's own cases.
 */

const TOKEN_LIMIT = 8;
const QUERY_BYTES = 8 << 10;
const TYPO_RUNES = 32;

const EXACT = 1;
const TYPO = 2;
const LOOSE = 3;
const EQUAL = 0;
const PREFIX = 1;
const WORD = 2;
const SUBSTRING = 3;

export type MatchRange = [number, number];
export type TokenMatch = { tier: number; exactRank: number; distance: number; span: number; wordStart: boolean; accentFolded: boolean };
export type NameMatch = { tier: number; parentOnly: number; tokens: TokenMatch[]; subjects: [number, number][] };

const miss = (): TokenMatch => ({ tier: 0, exactRank: 0, distance: 0, span: 0, wordStart: false, accentFolded: false });
const hit = (fields: Partial<TokenMatch> & { tier: number }): TokenMatch => ({ ...miss(), ...fields });
const same = (a: TokenMatch, b: TokenMatch) =>
  a.tier === b.tier &&
  a.exactRank === b.exactRank &&
  a.distance === b.distance &&
  a.span === b.span &&
  a.wordStart === b.wordStart &&
  a.accentFolded === b.accentFolded;

const WHITE_SPACE = /^\p{White_Space}$/u;
const MARK = /^\p{M}$/u;
const ASCII = /^[\x00-\x7f]*$/;
const nameBoundary = (rune: string) => rune === "-" || rune === "_" || rune === "." || rune === " " || WHITE_SPACE.test(rune);
/**
 * Go's full case folding; JavaScript has none, and upper- then lower-casing folds the same expansions (ß, ﬃ). Lower-casing
 * picks the final sigma by context, folding picks σ always.
 */
const fold = (text: string) => text.toUpperCase().toLowerCase().replace(/ς/g, "σ");
const runeCount = (text: string) => {
  let count = 0;
  for (const _ of text) count++;
  return count;
};
/** The code point before a UTF-16 offset. */
const runeBefore = (text: string, index: number) => {
  const unit = text.charCodeAt(index - 1);
  return unit >= 0xdc00 && unit <= 0xdfff && index >= 2 ? text.slice(index - 2, index) : text.slice(index - 1, index);
};

/** Byte order of UTF-8, which Go's string comparison and Postgres' C collation use; UTF-16 order differs above U+D7FF. */
export function compareBytes(a: string, b: string): number {
  const length = Math.min(a.length, b.length);
  for (let i = 0; i < length; i++) {
    let x = a.charCodeAt(i);
    let y = b.charCodeAt(i);
    if (x === y) continue;
    if (x >= 0xd800 && y >= 0xd800) {
      x = x >= 0xe000 ? x - 0x800 : x + 0x2000;
      y = y >= 0xe000 ? y - 0x800 : y + 0x2000;
    }
    return x < y ? -1 : 1;
  }
  return a.length === b.length ? 0 : a.length < b.length ? -1 : 1;
}

/** One rune bit in two 32-bit halves of Filegate's 64-bit presence mask. */
type Mask = [number, number];
const addRune = (mask: Mask, rune: string) => {
  const bit = rune.codePointAt(0)! % 64;
  if (bit < 32) mask[0] |= 1 << bit;
  else mask[1] |= 1 << (bit - 32);
};
const hasRune = (mask: Mask, rune: string) => {
  const bit = rune.codePointAt(0)! % 64;
  return bit < 32 ? (mask[0] & (1 << bit)) !== 0 : (mask[1] & (1 << (bit - 32))) !== 0;
};
const bitCount = (value: number) => {
  let count = 0;
  for (let rest = value >>> 0; rest; rest &= rest - 1) count++;
  return count;
};

type Forms = {
  plain: string;
  compact: string;
  folded: string;
  foldedCompact: string;
  compactStarts: boolean[];
  foldedCompactStarts: boolean[];
};
type Token = {
  text: string;
  compact: string;
  folded: string;
  foldedCompact: string;
  /** Runes and presence masks of the four forms, in the order above. */
  runes: string[][];
  masks: Mask[];
  minFuzzyRunes: number;
};

export function typoBudget(length: number): number {
  if (length > TYPO_RUNES || length < 4) return 0;
  return length >= 8 ? 2 : 1;
}

function better(a: TokenMatch, b: TokenMatch): TokenMatch {
  if (b.tier === 0) return a;
  if (a.tier === 0) return b;
  if (a.tier !== b.tier) return b.tier < a.tier ? b : a;
  if (a.tier === EXACT && a.exactRank !== b.exactRank) return b.exactRank < a.exactRank ? b : a;
  if (a.tier === TYPO && a.distance !== b.distance) return b.distance < a.distance ? b : a;
  if (a.tier === LOOSE) {
    if (a.wordStart !== b.wordStart) return b.wordStart ? b : a;
    if (a.span !== b.span) return b.span < a.span ? b : a;
  }
  return a.accentFolded && !b.accentFolded ? b : a;
}

function exactToken(name: string, token: string, starts: boolean[] | null): TokenMatch {
  if (!token) return miss();
  if (name === token) return hit({ tier: EXACT, exactRank: EQUAL, wordStart: true });
  if (name.startsWith(token)) return hit({ tier: EXACT, exactRank: PREFIX, wordStart: true });
  let best = miss();
  for (let offset = 0, cursorUnit = 0, cursorRune = 0; offset < name.length; ) {
    const index = name.indexOf(token, offset);
    if (index < 0) break;
    let wordStart = nameBoundary(runeBefore(name, index));
    if (starts) {
      cursorRune += runeCount(name.slice(cursorUnit, index));
      cursorUnit = index;
      wordStart = starts[cursorRune] ?? false;
    }
    if (wordStart) return hit({ tier: EXACT, exactRank: WORD, wordStart: true });
    best = hit({ tier: EXACT, exactRank: SUBSTRING });
    offset = index + 1;
  }
  return best;
}

const runeStart = (name: string[], starts: boolean[] | null, start: number) =>
  starts ? (starts[start] ?? false) : start === 0 || nameBoundary(name[start - 1]!);

/** Optimal string alignment distance from the token to any prefix of the name, from rune offsets on. */
export function osaPrefix(name: string[], i: number, token: string[], j: number, budget: number): number {
  while (i < name.length && j < token.length && name[i] === token[j]) {
    i++;
    j++;
  }
  const names = name.length - i;
  const tokens = token.length - j;
  if (tokens === 0) return 0;
  if (names === 0) return tokens;
  if (budget <= 0 || tokens > names + budget) return budget + 1;
  let best = budget + 1;
  if (names > 1 && tokens > 1 && name[i] === token[j + 1] && name[i + 1] === token[j]) {
    best = 1 + osaPrefix(name, i + 2, token, j + 2, budget - 1);
    if (best === 1) return best;
  }
  best = Math.min(best, 1 + osaPrefix(name, i, token, j + 1, budget - 1)); // Delete a query rune.
  if (best === 1) return best;
  best = Math.min(best, 1 + osaPrefix(name, i + 1, token, j, budget - 1)); // Insert a name rune.
  if (best === 1) return best;
  return Math.min(best, 1 + osaPrefix(name, i + 1, token, j + 1, budget - 1));
}

function osaPrefixEnd(name: string[], i: number, token: string[], j: number, budget: number): number {
  let consumed = 0;
  while (i < name.length && j < token.length && name[i] === token[j]) {
    i++;
    j++;
    consumed++;
  }
  if (j === token.length || i === name.length) return consumed;
  const distance = osaPrefix(name, i, token, j, budget);
  if (
    name.length - i > 1 &&
    token.length - j > 1 &&
    name[i] === token[j + 1] &&
    name[i + 1] === token[j] &&
    1 + osaPrefix(name, i + 2, token, j + 2, budget - 1) === distance
  )
    return consumed + 2 + osaPrefixEnd(name, i + 2, token, j + 2, budget - 1);
  if (1 + osaPrefix(name, i, token, j + 1, budget - 1) === distance) return consumed + osaPrefixEnd(name, i, token, j + 1, budget - 1);
  if (1 + osaPrefix(name, i + 1, token, j, budget - 1) === distance) return consumed + 1 + osaPrefixEnd(name, i + 1, token, j, budget - 1);
  return consumed + 1 + osaPrefixEnd(name, i + 1, token, j + 1, budget - 1);
}

export function typoToken(name: string[], token: string[], budget: number, minimumDistance: number, starts: boolean[] | null): TokenMatch {
  let best = miss();
  for (let start = 0; start < name.length; start++) {
    if (name.length - start < token.length - budget) break;
    const distance = osaPrefix(name, start, token, 0, budget);
    if (distance <= budget) {
      best = better(best, hit({ tier: TYPO, distance, wordStart: runeStart(name, starts, start) }));
      if (distance === minimumDistance) break;
    }
  }
  return best;
}

function looseToken(name: string[], token: string[], starts: boolean[] | null): TokenMatch {
  if (token.length < 2 || token.length > name.length) return miss();
  let best = miss();
  for (let start = 0; start < name.length; start++) {
    if (name[start] !== token[0]) continue;
    let j = 1;
    for (let end = start + 1; end < name.length && end - start < 3 * token.length; end++) {
      if (name[end] !== token[j]) continue;
      j++;
      if (j === token.length) {
        best = better(best, hit({ tier: LOOSE, wordStart: runeStart(name, starts, start), span: end - start + 1 }));
        break;
      }
    }
  }
  return best;
}

function fuzzyToken(text: string, token: string[], mask: Mask, starts: boolean[] | null): TokenMatch {
  const name = Array.from(text);
  const present: Mask = [0, 0];
  for (const rune of name) addRune(present, rune);
  const budget = typoBudget(token.length);
  if (token.length > name.length + budget) return miss();
  // Missing runes bound the edits from below; hash collisions only admit extra work.
  if (bitCount(mask[0] & ~present[0]) + bitCount(mask[1] & ~present[1]) > budget) return miss();
  let missing = 0;
  for (const rune of token) {
    if (!hasRune(present, rune)) missing++;
    if (missing > budget) return miss();
  }
  if (budget > 0) {
    const score = typoToken(name, token, budget, 1, starts);
    if (score.tier !== 0) return score;
  }
  if (missing !== 0) return miss();
  return looseToken(name, token, starts);
}

/** A compiled query: Filegate's `nameQuery`. Path searches match below `base` and split words at `/` too. */
export class NameQuery {
  readonly tokens: Token[] = [];
  readonly #pathSearch: boolean;

  constructor(
    query: string,
    readonly options: { pathSearch: boolean; fuzzy: boolean; base: string },
  ) {
    this.#pathSearch = options.pathSearch;
    if (Buffer.byteLength(query) > QUERY_BYTES) throw new RangeError(`A query has at most ${QUERY_BYTES} bytes.`);
    for (const field of query.split(/\p{White_Space}+/u)) {
      if (!field) continue;
      if (this.tokens.length === TOKEN_LIMIT) throw new RangeError(`A query has at most ${TOKEN_LIMIT} words.`);
      const forms = this.#normalize(field);
      const texts = [forms.plain, forms.compact, forms.folded, forms.foldedCompact];
      const runes = texts.map((text) => Array.from(text));
      const masks = runes.map((form) => {
        const mask: Mask = [0, 0];
        for (const rune of form) addRune(mask, rune);
        return mask;
      });
      this.tokens.push({
        text: forms.plain,
        compact: forms.compact,
        folded: forms.folded,
        foldedCompact: forms.foldedCompact,
        runes,
        masks,
        minFuzzyRunes: Math.min(runes[0]!.length, ...runes.map((form) => form.length - typoBudget(form.length))),
      });
    }
  }

  #boundary(rune: string) {
    return nameBoundary(rune) || (this.#pathSearch && rune === "/");
  }

  /** The text a candidate path is matched by: its name, or its path below the base. */
  subject(path: string): string {
    if (!this.#pathSearch) return path.slice(path.lastIndexOf("/") + 1);
    return this.options.base ? path.slice(this.options.base.length + 1) : path;
  }

  #normalize(name: string): Forms {
    let plain = "";
    let compact = "";
    const compactStarts: boolean[] = [];
    let wordStart = true;
    if (ASCII.test(name)) {
      for (const rune of name.toLowerCase()) {
        if (this.#boundary(rune)) {
          plain += " ";
          wordStart = true;
        } else {
          plain += rune;
          compact += rune;
          compactStarts.push(wordStart);
          wordStart = false;
        }
      }
      return { plain, compact, folded: plain, foldedCompact: compact, compactStarts, foldedCompactStarts: compactStarts };
    }
    for (const rune of fold(name.normalize("NFC")).normalize("NFC")) {
      if (this.#boundary(rune)) {
        plain += " ";
        wordStart = true;
      } else {
        plain += rune;
        compact += rune;
        compactStarts.push(wordStart);
        wordStart = false;
      }
    }
    let folded = "";
    let foldedCompact = "";
    const foldedCompactStarts: boolean[] = [];
    wordStart = true;
    for (const rune of plain.normalize("NFD")) {
      if (MARK.test(rune)) continue;
      folded += rune;
      if (rune !== " ") {
        foldedCompact += rune;
        foldedCompactStarts.push(wordStart);
        wordStart = false;
      } else wordStart = true;
    }
    return { plain, compact, folded, foldedCompact, compactStarts, foldedCompactStarts };
  }

  #exactToken(forms: Forms, token: Token): TokenMatch {
    let best = better(exactToken(forms.plain, token.text, null), exactToken(forms.compact, token.compact, forms.compactStarts));
    if (forms.plain !== forms.folded || token.text !== token.folded) {
      const folded = better(
        exactToken(forms.folded, token.folded, null),
        exactToken(forms.foldedCompact, token.foldedCompact, forms.foldedCompactStarts),
      );
      folded.accentFolded = true;
      best = better(best, folded);
    }
    return best;
  }

  #matchToken(forms: Forms, token: Token): TokenMatch {
    let best = this.#exactToken(forms, token);
    if (best.tier !== 0 || !this.options.fuzzy) return best;
    best = fuzzyToken(forms.plain, token.runes[0]!, token.masks[0]!, null);
    // A distance-one typo without accent folding cannot be improved by another form.
    if ((best.tier !== TYPO || best.distance > 1) && (forms.compact.length !== forms.plain.length || token.compact !== token.text))
      best = better(best, fuzzyToken(forms.compact, token.runes[1]!, token.masks[1]!, forms.compactStarts));
    const accent = forms.plain !== forms.folded || token.text !== token.folded;
    if (accent && (best.tier !== TYPO || best.distance > 1)) {
      let folded = fuzzyToken(forms.folded, token.runes[2]!, token.masks[2]!, null);
      if (
        (folded.tier !== TYPO || folded.distance > 1) &&
        (forms.foldedCompact.length !== forms.folded.length || token.foldedCompact !== token.folded)
      )
        folded = better(folded, fuzzyToken(forms.foldedCompact, token.runes[3]!, token.masks[3]!, forms.foldedCompactStarts));
      folded = { ...folded, accentFolded: true };
      best = better(best, folded);
    }
    return best;
  }

  /** The match of a subject, or null. Path searches score each word in the segment it matches best, the name first. */
  match(name: string): NameMatch | null {
    const score: NameMatch = { tier: EXACT, parentOnly: 0, tokens: [], subjects: [] };
    if (this.tokens.length === 0) return score;
    const forms = this.#normalize(name);
    let needsFuzzy = false;
    let minSegmentRunes = 0;
    for (const [i, token] of this.tokens.entries()) {
      // Exact forms may span separators; fuzzy forms never do.
      score.tokens[i] = this.#pathSearch ? this.#exactToken(forms, token) : this.#matchToken(forms, token);
      score.subjects[i] = [0, 0];
      if (score.tokens[i]!.tier === 0) {
        if (!this.#pathSearch || !this.options.fuzzy) return null;
        if (!needsFuzzy || token.minFuzzyRunes < minSegmentRunes) minSegmentRunes = token.minFuzzyRunes;
        needsFuzzy = true;
      }
    }
    if (this.#pathSearch) {
      let start = 0;
      for (const segment of name.split("/")) {
        const end = start + segment.length;
        const basename = end === name.length;
        // ASCII cannot gain runes when normalized; Unicode can (ß, ﬃ), so its raw length rejects nothing.
        if (!basename && (!needsFuzzy || (segment.length < minSegmentRunes && ASCII.test(segment)))) {
          start = end + 1;
          continue;
        }
        const segmentForms = this.#normalize(segment);
        for (const [i, token] of this.tokens.entries()) {
          const current = score.tokens[i]!;
          if (!basename && (current.tier === EXACT || !this.options.fuzzy)) continue;
          const found = current.tier === EXACT ? this.#exactToken(segmentForms, token) : this.#matchToken(segmentForms, token);
          if (found.tier === 0) continue;
          // Within the selected tier, a hit in the name owns the sub-rank, accent and highlight.
          if ((basename && (current.tier === 0 || found.tier <= current.tier)) || !same(better(current, found), current)) {
            score.tokens[i] = found;
            score.subjects[i] = [start, end];
          }
        }
        start = end + 1;
      }
    }
    for (const [i, found] of score.tokens.entries()) {
      if (found.tier === 0) return null;
      score.tier = Math.max(score.tier, found.tier);
      if (this.#pathSearch && score.subjects[i]![1] !== name.length) score.parentOnly++;
    }
    return score;
  }

  /** Highlighted ranges in runes of the original subject, as Filegate reports them in `Page.matches`. */
  highlights(name: string): MatchRange[] {
    const found = this.match(name);
    if (!found) return [];
    const ranges: MatchRange[] = [];
    let forms: HighlightForm[] = [];
    let previous: [number, number] = [-1, -1];
    let originOffset = 0;
    for (const [i, token] of this.tokens.entries()) {
      let subject = found.subjects[i]!;
      if (subject[1] === 0) subject = [0, name.length];
      if (subject[0] !== previous[0] || subject[1] !== previous[1]) {
        forms = this.#highlightForms(name.slice(subject[0], subject[1]));
        originOffset = runeCount(name.slice(0, subject[0]));
        previous = subject;
      }
      const texts = [token.text, token.compact, token.folded, token.foldedCompact];
      const target = found.tokens[i]!;
      for (const [f, form] of forms.entries()) {
        if (target.accentFolded !== f >= 2) continue;
        const score =
          target.tier === EXACT
            ? exactToken(form.text, texts[f]!, form.starts)
            : fuzzyToken(form.text, token.runes[f]!, token.masks[f]!, form.starts);
        if (!same({ ...score, accentFolded: f >= 2 }, target)) continue;
        for (const j of highlightPositions(form, texts[f]!, target))
          ranges.push([form.origins[j]![0] + originOffset, form.origins[j]![1] + originOffset]);
        break;
      }
    }
    ranges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const merged: MatchRange[] = [];
    for (const range of ranges) {
      const last = merged.at(-1);
      if (last && range[0] <= last[1]) last[1] = Math.max(last[1], range[1]);
      else merged.push([range[0], range[1]]);
    }
    return merged;
  }

  /** The four forms with, per normalized rune, the original runes it came from (normalization merges and expands). */
  #highlightForms(name: string): HighlightForm[] {
    const forms: HighlightForm[] = [
      { text: "", origins: [], starts: null },
      { text: "", origins: [], starts: [] },
      { text: "", origins: [], starts: null },
      { text: "", origins: [], starts: [] },
    ];
    let original = 0;
    let word = true;
    let foldedWord = true;
    for (const segment of normalizationSegments(name)) {
      const count = runeCount(segment);
      const origin: MatchRange = [original, original + count];
      original += count;
      for (let rune of fold(segment.normalize("NFC")).normalize("NFC")) {
        const gap = this.#boundary(rune);
        if (gap) rune = " ";
        forms[0]!.text += rune;
        forms[0]!.origins.push(origin);
        if (!gap) {
          forms[1]!.text += rune;
          forms[1]!.origins.push(origin);
          forms[1]!.starts!.push(word);
        }
        for (const part of rune.normalize("NFD")) {
          if (MARK.test(part)) continue;
          forms[2]!.text += part;
          forms[2]!.origins.push(origin);
          if (!gap) {
            forms[3]!.text += part;
            forms[3]!.origins.push(origin);
            forms[3]!.starts!.push(foldedWord);
          }
          foldedWord = gap;
        }
        word = gap;
      }
    }
    return forms;
  }
}

type HighlightForm = { text: string; origins: MatchRange[]; starts: boolean[] | null };

/**
 * Go's NFC iterator segments: a rune with the marks and Hangul vowel or final jamo that follow it, which NFC may
 * compose with it. Highlights map whole segments back to the original.
 */
function* normalizationSegments(name: string): Generator<string> {
  let segment = "";
  for (const rune of name) {
    const code = rune.codePointAt(0)!;
    const joins = MARK.test(rune) || (code >= 0x1160 && code <= 0x11ff);
    if (segment && !joins) {
      yield segment;
      segment = "";
    }
    segment += rune;
  }
  if (segment) yield segment;
}

function highlightPositions(form: HighlightForm, token: string, target: TokenMatch): number[] {
  const name = Array.from(form.text);
  const query = Array.from(token);
  const run = (start: number, end: number) => Array.from({ length: end - start }, (_, i) => start + i);
  if (target.tier === EXACT) {
    for (let offset = 0; offset < form.text.length; ) {
      const index = form.text.indexOf(token, offset);
      if (index < 0) break;
      const start = runeCount(form.text.slice(0, index));
      const end = start + query.length;
      const rank = start === 0 ? (end === name.length ? EQUAL : PREFIX) : runeStart(name, form.starts, start) ? WORD : SUBSTRING;
      if (rank === target.exactRank) return run(start, end);
      offset = index + 1;
    }
  } else if (target.tier === TYPO) {
    // The first start at the best distance, as the scorer found it; the consumed prefix follows its edit choices.
    for (let start = 0; start < name.length; start++)
      if (osaPrefix(name, start, query, 0, target.distance) === target.distance)
        return run(start, start + osaPrefixEnd(name, start, query, 0, target.distance));
  } else if (target.tier === LOOSE) {
    for (let start = 0; start < name.length; start++) {
      if (name[start] !== query[0] || runeStart(name, form.starts, start) !== target.wordStart) continue;
      const indices = [start];
      let j = 1;
      for (let end = start + 1; end < name.length && end - start < 3 * query.length; end++) {
        if (name[end] !== query[j]) continue;
        indices.push(end);
        j++;
        if (j === query.length) {
          if (end - start + 1 === target.span) return indices;
          break;
        }
      }
    }
  }
  return [];
}

/**
 * Relevance: worst tier, then fewer words matched only in a parent folder, then the summed sub-ranks of the
 * worst-tier words (loose: non-word starts, then spans), unaccented before accent-folded, shorter names, fewer
 * segments, and the path in byte order.
 */
export type Relevance = {
  tier: number;
  parentOnly: number;
  rank: number;
  span: number;
  accent: boolean;
  nameLength: number;
  segments: number;
};

export function relevance(path: string, found: NameMatch): Relevance {
  const score: Relevance = {
    tier: found.tier,
    parentOnly: found.parentOnly,
    rank: 0,
    span: 0,
    accent: false,
    nameLength: runeCount(path.slice(path.lastIndexOf("/") + 1)),
    segments: path.split("/").length - 1,
  };
  for (const token of found.tokens) {
    score.accent ||= token.accentFolded;
    if (token.tier !== found.tier) continue;
    if (token.tier === EXACT) score.rank += token.exactRank;
    else if (token.tier === TYPO) score.rank += token.distance;
    else if (token.tier === LOOSE) {
      if (!token.wordStart) score.rank++;
      score.span += token.span;
    }
  }
  return score;
}

export function compareRelevance(a: { path: string; score: Relevance }, b: { path: string; score: Relevance }): number {
  return (
    a.score.tier - b.score.tier ||
    a.score.parentOnly - b.score.parentOnly ||
    a.score.rank - b.score.rank ||
    a.score.span - b.score.span ||
    Number(a.score.accent) - Number(b.score.accent) ||
    a.score.nameLength - b.score.nameLength ||
    a.score.segments - b.score.segments ||
    compareBytes(a.path, b.path)
  );
}

export const LOOSE_TIER = LOOSE;

/** Extension filter values: trimmed and case-folded like names, without dots, sorted and unique. */
export function searchExtensions(ext: string | undefined): string[] | null {
  if (ext === undefined || ext === "") return [];
  const values = new Set<string>();
  for (const raw of ext.split(",")) {
    const value = raw.trim();
    if (!value || value.includes(".")) return null;
    values.add(normalizeExtension(value));
  }
  return [...values].sort(compareBytes);
}

const normalizeExtension = (ext: string) => (ASCII.test(ext) ? ext.toLowerCase() : fold(ext.normalize("NFC")).normalize("NFC"));

/** Whether a path's name ends in one of the extensions; a leading or trailing dot is no extension. */
export function hasExtension(path: string, extensions: readonly string[]): boolean {
  if (extensions.length === 0) return true;
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot === name.length - 1) return false;
  return extensions.includes(normalizeExtension(name.slice(dot + 1)));
}
