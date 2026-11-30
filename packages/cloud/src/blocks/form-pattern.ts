/** Form patterns are a bounded grammar, compiled to a Thompson NFA. No input goes through a backtracking engine. */
type CharacterTest = (point: string) => boolean;
type Node =
  | { kind: "character"; test: CharacterTest }
  | { kind: "sequence"; nodes: Node[] }
  | { kind: "alternation"; nodes: Node[] }
  | { kind: "repeat"; node: Node; min: number; max: number | null };
type ClassPart = { literal: string } | { test: CharacterTest };
type State = { epsilon: number[]; edges: { test: CharacterTest; to: number }[] };
type Fragment = { start: number; end: number };

export type FormPattern = {
  readonly stateCount: number;
  /** Whole-value, case-sensitive matching by Unicode code point, for at most 200 UTF-16 code units. */
  readonly test: (value: string) => boolean;
};
/** 200 value code units × 1,000 states per view bounds matching to 200,000 state steps. */
export const FORM_PATTERN_LIMITS = Object.freeze({ source: 200, states: 400, viewStates: 1_000, value: 200, cache: 256 });
const patterns = new Map<string, FormPattern>();

export function compileFormPattern(source: string): FormPattern {
  const cached = patterns.get(source);
  if (cached) return cached;
  const pattern = Object.freeze(buildFormPattern(source));
  if (patterns.size >= FORM_PATTERN_LIMITS.cache) {
    const oldest = patterns.keys().next().value;
    if (oldest !== undefined) patterns.delete(oldest);
  }
  patterns.set(source, pattern);
  return pattern;
}

const digit = (point: string) => point >= "0" && point <= "9";
const word = (point: string) => digit(point) || (point >= "a" && point <= "z") || (point >= "A" && point <= "Z") || point === "_";
// ECMAScript WhiteSpace and LineTerminator, including BOM but excluding U+0085 and U+180E.
const whitespace = (point: string) =>
  "\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff".includes(
    point,
  );
const literalTest =
  (literal: string): CharacterTest =>
  (point) =>
    point === literal;
const partTest = (part: ClassPart): CharacterTest => ("literal" in part ? literalTest(part.literal) : part.test);

/** Throws a human-readable schema reason for unsupported syntax or an excessive compilation budget. */
function buildFormPattern(source: string): FormPattern {
  if (source.length > FORM_PATTERN_LIMITS.source) throw new Error("Pattern must contain at most 200 characters");
  const points = Array.from(source);
  let position = 0;
  const fail = (reason: string): never => {
    throw new Error(reason);
  };
  const slashError = "Escape a literal / as \\/; pattern delimiters and flags are not supported";
  const escape = (inClass: boolean): ClassPart => {
    const point = points[position++];
    switch (point) {
      case "d":
        return { test: digit };
      case "D":
        return { test: (value) => !digit(value) };
      case "w":
        return { test: word };
      case "W":
        return { test: (value) => !word(value) };
      case "s":
        return { test: whitespace };
      case "S":
        return { test: (value) => !whitespace(value) };
      case undefined:
        return fail("Unfinished escape");
      case "k":
        return fail("Backreferences are not supported");
      case "p":
      case "P":
        return fail("Unicode property escapes are not supported");
      case "b":
      case "B":
        return fail("Word boundary escapes are not supported");
      default:
        if (digit(point)) return fail("Backreferences and numeric escapes are not supported");
        if ("^$\\.*+?()[]{}|/".includes(point) || (inClass && point === "-")) return { literal: point };
        return fail("Unsupported escape");
    }
  };
  const characterClass = (): Node => {
    const negate = points[position] === "^";
    if (negate) position++;
    const tests: CharacterTest[] = [];
    const part = (): ClassPart => {
      const point = points[position++];
      if (point === undefined) return fail("Unclosed character class");
      if (point === "/") return fail(slashError);
      return point === "\\" ? escape(true) : { literal: point };
    };
    while (position < points.length && points[position] !== "]") {
      const left = part();
      if (points[position] === "-" && points[position + 1] !== "]" && points[position + 1] !== undefined) {
        position++;
        const right = part();
        if (!("literal" in left) || !("literal" in right)) return fail("Character range endpoints must be literals");
        const min = left.literal.codePointAt(0)!;
        const max = right.literal.codePointAt(0)!;
        if (min > max) return fail("Character range is reversed");
        tests.push((point) => {
          const code = point.codePointAt(0)!;
          return code >= min && code <= max;
        });
      } else tests.push(partTest(left));
    }
    if (points[position++] !== "]") return fail("Unclosed character class");
    return { kind: "character", test: (point) => tests.some((test) => test(point)) !== negate };
  };
  const count = (): number => {
    const start = position;
    while (position < points.length && digit(points[position]!)) position++;
    if (position === start) return fail("Expected a repetition count");
    const value = Number(points.slice(start, position).join(""));
    if (value > 100) return fail("Pattern too complex: repetition counts must be at most 100");
    return value;
  };
  const atom = (): Node => {
    const point = points[position++];
    if (point === undefined) return fail("Expected a pattern atom");
    if (point === "(") {
      if (points[position] === "?") {
        if (points[position + 1] !== ":") return fail("Lookaround, named groups and flags are not supported");
        position += 2;
      }
      const node = expression();
      if (points[position++] !== ")") return fail("Unclosed group");
      return node;
    }
    if (point === "[") return characterClass();
    if (point === "/") return fail(slashError);
    if (point === "\\") return { kind: "character", test: partTest(escape(false)) };
    if (point === ".") return { kind: "character", test: (value) => !"\n\r\u2028\u2029".includes(value) };
    if (point === "^" || point === "$") return fail("The pattern always matches the whole value; anchors are not supported");
    if ("*+?{}]".includes(point)) return fail("Unexpected metacharacter");
    return { kind: "character", test: literalTest(point) };
  };
  const repeated = (): Node => {
    const node = atom();
    const next = points[position];
    let min: number, max: number | null;
    if (next === "*" || next === "+" || next === "?") {
      position++;
      min = next === "+" ? 1 : 0;
      max = next === "?" ? 1 : null;
    } else if (next === "{") {
      position++;
      min = count();
      max = min;
      if (points[position] === ",") {
        position++;
        max = points[position] === "}" ? null : count();
      }
      if (points[position++] !== "}") return fail("Unclosed repetition");
      if (max !== null && max < min) return fail("Repetition range is reversed");
    } else return node;
    if ("?+*{".includes(points[position] ?? "\0")) return fail("Lazy, possessive and repeated quantifiers are not supported");
    return { kind: "repeat", node, min, max };
  };
  const sequence = (): Node => {
    const nodes: Node[] = [];
    while (position < points.length && points[position] !== ")" && points[position] !== "|") nodes.push(repeated());
    return nodes.length === 1 ? nodes[0]! : { kind: "sequence", nodes };
  };
  const expression = (): Node => {
    const nodes = [sequence()];
    while (points[position] === "|") {
      position++;
      nodes.push(sequence());
    }
    return nodes.length === 1 ? nodes[0]! : { kind: "alternation", nodes };
  };
  const tree = expression();
  if (position !== points.length) return fail("Unexpected closing group");

  const states: State[] = [];
  const state = (): number => {
    if (states.length >= FORM_PATTERN_LIMITS.states) return fail("Pattern too complex: at most 400 states are allowed");
    states.push({ epsilon: [], edges: [] });
    return states.length - 1;
  };
  const connect = (from: number, ...to: number[]) => {
    states[from]!.epsilon.push(...to);
  };
  const build = (node: Node): Fragment => {
    const start = state();
    if (node.kind === "character") {
      const end = state();
      states[start]!.edges.push({ test: node.test, to: end });
      return { start, end };
    }
    if (node.kind === "sequence") {
      let end = start;
      for (const child of node.nodes) {
        const fragment = build(child);
        connect(end, fragment.start);
        end = fragment.end;
      }
      return { start, end };
    }
    const end = state();
    if (node.kind === "alternation") {
      for (const child of node.nodes) {
        const fragment = build(child);
        connect(start, fragment.start);
        connect(fragment.end, end);
      }
      return { start, end };
    }
    let cursor = start;
    for (let i = 0; i < node.min; i++) {
      const fragment = build(node.node);
      connect(cursor, fragment.start);
      cursor = fragment.end;
    }
    if (node.max === null) {
      const fragment = build(node.node);
      connect(cursor, fragment.start, end);
      connect(fragment.end, cursor);
    } else {
      for (let i = node.min; i < node.max; i++) {
        const fragment = build(node.node);
        connect(cursor, fragment.start, end);
        cursor = fragment.end;
      }
      connect(cursor, end);
    }
    return { start, end };
  };
  const fragment = build(tree);
  return {
    stateCount: states.length,
    test(value) {
      if (value.length > FORM_PATTERN_LIMITS.value) return false;
      let active = [fragment.start],
        next: number[] = [];
      let seen = new Uint8Array(states.length),
        nextSeen = new Uint8Array(states.length);
      seen[fragment.start] = 1;
      // Mark before enqueueing. The lists double as reusable epsilon worklists, visiting each state once per position.
      const add = (list: number[], marks: Uint8Array, index: number) => {
        if (marks[index]) return;
        marks[index] = 1;
        list.push(index);
      };
      for (const point of value) {
        next.length = 0;
        nextSeen.fill(0);
        for (let i = 0; i < active.length; i++) {
          const current = states[active[i]!]!;
          for (const to of current.epsilon) add(active, seen, to);
          for (const edge of current.edges) if (edge.test(point)) add(next, nextSeen, edge.to);
        }
        if (!next.length) return false;
        [active, next] = [next, active];
        [seen, nextSeen] = [nextSeen, seen];
      }
      for (let i = 0; i < active.length; i++) for (const to of states[active[i]!]!.epsilon) add(active, seen, to);
      return seen[fragment.end] === 1;
    },
  };
}

export function formPatternError(source: string): string | undefined {
  try {
    compileFormPattern(source);
  } catch (error) {
    return error instanceof Error ? error.message : "Invalid form pattern";
  }
}
