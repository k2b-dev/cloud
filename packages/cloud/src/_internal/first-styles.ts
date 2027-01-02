import { deflateRawSync } from "node:zlib";
import { inflate } from "./inflate";
import { stylesheetLinks } from "./page-stylesheets";

/**
 * The first visit of a browser does not wait for the complete stylesheets (#7409). The server takes the finished page,
 * collects the rules of the icons, the app's own sheet and Core's shared sheet that can match anything in it, and sends
 * them inside the page. After that the browser loads the complete sheets, which replace them in one step, before
 * a script draws anything new.
 *
 * A rule is left out only when the page holds none of the classes that it needs. Which classes a rule needs is read from
 * the finished sheets when they are built (`scripts/first-styles.ts`), so nobody keeps a list. Everything else stays:
 * rules for tags, attributes, ids and states, variables, layers, media and container queries, in their order. When the
 * server cannot be sure, it sends the complete sheets first, as on every later visit.
 */

/** In the top folder of a build, beside `server.js`. */
export const FIRST_STYLES_FILE = "first-styles.json";
/** Where an app reads the catalogs of Core's shared sheets, which Core alone builds. */
export const FIRST_STYLES_PATH = "/_internal/first-styles";
/** Names the release whose complete shared sheets this browser holds. Such a browser gets every page as before. */
export const STYLES_COOKIE = "cloud.styles";

/** One stylesheet, cut into its rules. Numbers are flat to keep 30,000 rules small in memory and quick to read. */
export type FirstStylesSheet = {
  /** The text of all rules and of the heads of their groups, such as `@media print`. */
  text: string;
  classes: string[];
  /** Three numbers for each group: the group around it (or -1), and where its head starts and ends in `text`. */
  groups: number[];
  /** Six numbers for each rule: its group (or -1), its start and end in `text`, and three places in `lists` (or 0). */
  rules: number[];
  /**
   * What the places name. Needs: how many ways there are, then for each its length and its classes. Signs: how many, then
   * the characters that the rule draws. Ranges: how many, then the first and the last character of each.
   */
  lists: number[];
};
export type FirstStylesCatalog = { release: string; sheets: Record<string, FirstStylesSheet> };

const RULE = 6;
const GROUP = 3;

export type PreparedSheet = FirstStylesSheet & { ids: Map<string, number>; always: number[]; byClass: number[][] };

/** Sorts the rules by one class of each way, so a page looks only at the rules of its own classes. */
export const prepareSheet = (sheet: FirstStylesSheet): PreparedSheet => {
  const { lists, rules } = sheet;
  const uses = new Uint32Array(sheet.classes.length);
  const eachWay = (rule: number, visit: (from: number, length: number) => void) => {
    let at = rules[rule * RULE + 3]!;
    if (!at) return;
    for (let left = lists[at++]!; left > 0; left--) {
      const length = lists[at++]!;
      visit(at, length);
      at += length;
    }
  };
  const count = rules.length / RULE;
  for (let rule = 0; rule < count; rule++)
    eachWay(rule, (from, length) => {
      for (let at = from; at < from + length; at++) uses[lists[at]!]!++;
    });
  const byClass: number[][] = sheet.classes.map(() => []);
  const always: number[] = [];
  for (let rule = 0; rule < count; rule++) {
    if (!rules[rule * RULE + 3]) always.push(rule);
    eachWay(rule, (from, length) => {
      let rarest = lists[from]!;
      for (let at = from + 1; at < from + length; at++) if (uses[lists[at]!]! < uses[rarest]!) rarest = lists[at]!;
      byClass[rarest]!.push(rule);
    });
  }
  return { ...sheet, ids: new Map(sheet.classes.map((name, id) => [name, id])), always, byClass };
};

const CLASS_VALUE = /class\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;
const SCRIPT = /<script(\s[^>]*)?>([\s\S]*?)<\/script/gi;
const ENTITY = /&(?:amp|lt|gt|quot|apos|#39|#34|#x27|#x22);/gi;
const ENTITIES: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&apos;": "'",
  "&#39;": "'",
  "&#34;": '"',
  "&#x27;": "'",
  "&#x22;": '"',
};

/**
 * Every class that the page can hold before its islands start, or `undefined` when the page writes one in a way that is
 * not read here. It rather finds too many: text that looks like an attribute counts, and so does every word of an inline
 * script, because such a script may set a class at once.
 */
export const pageClasses = (html: string): Set<string> | undefined => {
  const found = new Set<string>();
  const values = new Set<string>();
  for (const [, double, single, bare] of html.matchAll(CLASS_VALUE)) {
    if (bare !== undefined && /^["']/.test(bare)) return undefined;
    values.add(double ?? single ?? bare!);
  }
  for (const value of values) {
    const read = value.includes("&") ? value.replace(ENTITY, (entity) => ENTITIES[entity.toLowerCase()]!) : value;
    // A browser knows two thousand names of signs, also some without the last semicolon.
    if (read !== value ? /&#/.test(read) : /&(?:#|[a-z]+;)/i.test(value)) return undefined;
    for (const name of read.split(/[\t\n\f\r ]+/)) found.add(name);
    if (read !== value) for (const name of value.split(/[\t\n\f\r ]+/)) found.add(name);
  }
  for (const [, attributes = "", text = ""] of html.matchAll(SCRIPT))
    if (!/type\s*=\s*["']?(?:application\/json|module)/i.test(attributes)) for (const word of text.split(/[\s"'`]+/)) found.add(word);
  return found;
};

/** From here on the icons have their characters. A font file with such a range is sent only when the page draws one. */
export const FIRST_SIGN = 0xe000;
const SIGN = /[\uE000-\uFFFF]|[\uD800-\uDBFF][\uDC00-\uDFFF]|&#(?:x([0-9a-f]+)|([0-9]+))/gi;

/** The rules of `sheets`, in their order, that can match a page with these classes. */
export const rulesForPage = (sheets: readonly PreparedSheet[], classes: ReadonlySet<string>, html: string): string => {
  const chosen = sheets.map((sheet) => {
    const { always, byClass, ids, lists, rules } = sheet;
    const held = new Uint8Array(sheet.classes.length);
    const here: number[] = [];
    for (const name of classes) {
      const id = ids.get(name);
      if (id === undefined) continue;
      held[id] = 1;
      here.push(id);
    }
    const keep = new Uint8Array(rules.length / RULE);
    for (const rule of always) keep[rule] = 1;
    for (const id of here)
      for (const rule of byClass[id]!) {
        if (keep[rule]) continue;
        let at = rules[rule * RULE + 3]!;
        for (let ways = lists[at++]!; ways > 0 && !keep[rule]; ways--) {
          const end = at + 1 + lists[at]!;
          for (at++; at < end && held[lists[at]!]; ) at++;
          if (at === end) keep[rule] = 1;
          at = end;
        }
      }
    return { sheet, keep };
  });
  const signs = new Set<number>();
  for (const [sign, hex, decimal] of html.matchAll(SIGN))
    signs.add(hex ? Number.parseInt(hex, 16) : decimal ? Number(decimal) : sign.codePointAt(0)!);
  for (const { sheet, keep } of chosen)
    for (let rule = 0; rule < keep.length; rule++) {
      const at = keep[rule] ? sheet.rules[rule * RULE + 4]! : 0;
      if (at) for (let index = 1; index <= sheet.lists[at]!; index++) signs.add(sheet.lists[at + index]!);
    }
  const drawn = [...signs];
  let css = "";
  for (const { sheet, keep } of chosen) {
    const { groups, lists, rules, text } = sheet;
    let open: number[] = [];
    for (let rule = 0; rule < keep.length; rule++) {
      if (!keep[rule]) continue;
      const ranges = rules[rule * RULE + 5]!;
      if (ranges) {
        let needed = false;
        for (let index = 0; index < lists[ranges]! && !needed; index++) {
          const first = lists[ranges + 1 + index * 2]!;
          const last = lists[ranges + 2 + index * 2]!;
          needed = drawn.some((sign) => sign >= first && sign <= last);
        }
        if (!needed) continue;
      }
      const group = rules[rule * RULE]!;
      if (group !== (open[open.length - 1] ?? -1)) {
        const path: number[] = [];
        for (let at = group; at >= 0; at = groups[at * GROUP]!) path.unshift(at);
        let same = 0;
        while (same < open.length && open[same] === path[same]) same++;
        css += "}".repeat(open.length - same);
        for (const at of path.slice(same)) css += `${text.slice(groups[at * GROUP + 1]!, groups[at * GROUP + 2]!)}{`;
        open = path;
      }
      css += text.slice(rules[rule * RULE + 1]!, rules[rule * RULE + 2]!);
    }
    css += "}".repeat(open.length);
  }
  return css;
};

// The functions below run in the browser. They travel as text, so each uses only its arguments and the browser.

/**
 * Puts the small styles where its own script stands, and shows nothing until `reveal`. If that fails, the browser waits
 * for the complete ones, as without this.
 *
 * A browser shows the start of a page while the rest still arrives. Then a rule that looks at a later part, such as a
 * title row that goes when a workspace follows, would move what the person already reads. The complete sheets used to
 * take longer than the page, so nobody saw it. After `limit` milliseconds the page shows what is there all the same.
 */
const unpack = (packed: string, size: number, complete: string, limit: number, unzip: typeof inflate) => {
  try {
    const style = document.createElement("style");
    style.setAttribute("data-cloud-first-styles", "");
    style.textContent = new TextDecoder("utf-8", { fatal: true }).decode(
      unzip(
        Uint8Array.from(atob(packed), (sign) => sign.charCodeAt(0)),
        size,
      ),
    );
    const hold = document.createElement("style");
    hold.setAttribute("data-cloud-hold", "");
    // Every element, because one that is visible on its own would show in a hidden page.
    hold.textContent = "body,body *{visibility:hidden!important}";
    document.currentScript!.replaceWith(style, hold);
    setTimeout(() => {
      if (!hold.isConnected || !document.body) return hold.remove();
      // WebKit draws an unfinished page once it has laid out enough text, and counts no text that was hidden then.
      hold.textContent = "body{display:none}";
      document.body.getBoundingClientRect();
      hold.remove();
    }, limit - performance.now());
  } catch {
    document.write(complete);
  }
};

/** Stands behind the last visible part of the page. A field cannot take the focus while the page is hidden. */
const reveal = () => {
  document.currentScript!.remove();
  const hold = document.querySelector("style[data-cloud-hold]");
  if (!hold) return;
  hold.remove();
  if (document.activeElement === document.body) document.querySelector<HTMLElement>("[autofocus]")?.focus();
};

/**
 * Loads the complete sheets and then the scripts. Once every sheet has arrived, their links go before the small styles.
 * There they change nothing, whatever the order in which the browser reads them: the small styles hold every rule that
 * matches this page, and they still come last. When the last sheet counts, the small styles go, and only then the scripts
 * start. A sheet that fails is asked for again, for as long as it takes: until then the page stays as it is, readable,
 * with working links and forms.
 */
const complete = (addresses: string[], cookie: string, mark: string) => {
  document.currentScript!.remove();
  // The data of the islands goes back to its place, so the page is the same as on every later visit.
  const comments = document.createTreeWalker(document, NodeFilter.SHOW_COMMENT);
  while (comments.nextNode()) {
    const comment = comments.currentNode as Comment;
    const data = comment.data.startsWith(mark) && document.getElementById(comment.data);
    if (!data) continue;
    comment.data = data.textContent!;
    data.remove();
  }
  const small = document.querySelector("style[data-cloud-first-styles]");
  const starter = document.querySelector<HTMLScriptElement>('script[type="text/plain"][data-ssr-assets]')!;
  const start = () => {
    const script = document.createElement("script");
    for (const { name, value } of starter.attributes) script.setAttribute(name, value);
    script.type = "module";
    script.textContent = starter.textContent;
    starter.replaceWith(script);
  };
  if (!small) return start();
  const link = (rel: string, href: string) => {
    const element = document.createElement("link");
    element.rel = rel;
    element.href = href;
    return element;
  };
  // No link to a sheet before it has arrived: WebKit may hold back the first picture for one.
  const arrive = (href: string) =>
    new Promise<HTMLLinkElement>((resolve) => {
      const preload = link("preload", href);
      preload.as = "style";
      preload.onload = preload.onerror = () => resolve(preload);
      document.head.append(preload);
    });
  const apply = (href: string, place: Comment) =>
    new Promise<CSSStyleSheet>((resolve) => {
      let wait = 1000;
      const ask = () => {
        const sheet = link("stylesheet", href);
        sheet.onload = () => {
          // It counts only together with the others, so the browser works through the page once and not for each sheet.
          sheet.sheet!.disabled = true;
          resolve(sheet.sheet!);
        };
        sheet.onerror = () => {
          const again = () => {
            clearTimeout(timer);
            removeEventListener("online", again);
            sheet.remove();
            ask();
          };
          const timer = setTimeout(again, wait);
          wait = Math.min(wait * 2, 30_000);
          addEventListener("online", again);
        };
        place.before(sheet);
      };
      ask();
    });
  // A browser makes its font faces anew when a sheet with faces comes or goes, and for a moment the page would have no
  // icons, or its text another font. Faces that a script added stay, so the files that are here already stand in.
  const keepFonts = async () => {
    const here = new Set(performance.getEntriesByType("resource").map(({ name }) => name));
    const faces: Promise<FontFace | undefined>[] = [];
    for (const sheet of document.styleSheets) {
      let rules: CSSRuleList;
      try {
        rules = sheet.cssRules;
      } catch {
        continue; // A sheet of another origin cannot be read.
      }
      for (const rule of rules) {
        if (!(rule instanceof CSSFontFaceRule)) continue;
        const value = (name: string, otherwise = "normal") => rule.style.getPropertyValue(name) || otherwise;
        const path = /url\(["']?([^"')]+)/.exec(value("src"))?.[1];
        if (!path || rule.style.getPropertyValue("size-adjust")) continue;
        const { href } = new URL(path, sheet.href ?? document.baseURI);
        if (!here.has(href)) continue;
        const face = new FontFace(value("font-family").replace(/^["']|["']$/g, ""), `url("${href}")`, {
          weight: value("font-weight"),
          style: value("font-style"),
          stretch: value("font-stretch"),
          unicodeRange: value("unicode-range", "U+0-10FFFF"),
        });
        faces.push(face.load().catch(() => undefined));
      }
    }
    for (const face of await Promise.all(faces)) if (face) document.fonts.add(face);
  };
  const loadScripts = () => {
    const files = new Set(starter.dataset.ssrPreload?.split(" "));
    for (const island of document.querySelectorAll<HTMLElement>("solid-island,solid-client")) files.add(`${island.dataset.id}.js`);
    for (const file of files) document.head.append(link("modulepreload", `${starter.dataset.ssrAssets}/${file}`));
  };
  void (async () => {
    const preloads = await Promise.all(addresses.map(arrive));
    // Side by side, the many scripts would take the line from the sheets. One after the other, the browser can work
    // through the sheets while the scripts arrive, and the page reacts sooner.
    loadScripts();
    await keepFonts();
    const places = addresses.map(() => document.createComment(""));
    small.before(...places);
    const sheets = await Promise.all(addresses.map((href, index) => apply(href, places[index]!)));
    for (const sheet of sheets) sheet.disabled = false;
    for (const node of [...places, ...preloads, small]) node.remove();
    document.cookie = cookie + (location.protocol === "https:" ? "; Secure" : "");
    start();
  })();
};

/** How long a page may stay hidden while it arrives. Without this change, a phone waited longer for the complete styles. */
const LONGEST_HOLD_MS = 3000;

const LOADER = '<script type="module" data-ssr-assets=';
/** The data of an island, when it is long enough to be worth its way. It holds no `<` or `>`, so nothing in it can end a script. */
const ISLAND_DATA = /<!--(ssr-props:[^<>]{1000,})-->/g;
/** Text that stays inside an inline script whatever it says. */
const literal = (value: unknown) => JSON.stringify(value).replaceAll("<", "\\u003c");

/** Makes the document of a page from what stands in its head for the styles, its content, and its scripts. */
export type PageOf = (styles: string, content: string, scripts: string) => string;

/**
 * The document of a page for a first visit, or `undefined` when the page gets its complete styles first. `fonts` is the
 * link that stays before the small styles; `addresses` are those of the sheets that `sheets` describe, in the same order.
 */
export const firstVisitPage = (input: {
  page: PageOf;
  content: string;
  scripts: string;
  fonts: string;
  sheets: readonly PreparedSheet[];
  addresses: readonly string[];
  release: string;
}): string | undefined => {
  if (!input.scripts.includes(LOADER)) return undefined;
  // The data of the islands is often longer than all that a person sees, and only the scripts need it. It follows after
  // the visible part. Nobody can write a comment that takes the place of this data, because its name is new each time.
  const mark = `cloud-data-${crypto.randomUUID()}-`;
  let data = "";
  let count = 0;
  const content = input.content.replace(ISLAND_DATA, (_, props: string) => {
    const id = `${mark}${count++}`;
    data += `<script type="text/plain" id="${id}">${props}</script>`;
    return `<!--${id}-->`;
  });
  // Nothing of the shorter data, which stands in comments without `<` and `>`, is drawn either.
  const html = input.page("", content, input.scripts).replace(/<!--[^<>]*-->/g, "");
  const classes = pageClasses(html);
  if (!classes) return undefined;
  const css = rulesForPage(input.sheets, classes, html);
  // Packed on its own, also in a page that is not compressed because it holds messages of other people.
  const packed = deflateRawSync(css).toString("base64");
  const links = stylesheetLinks(input.addresses.map((href) => ({ href })));
  const cookie = `${STYLES_COOKIE}=${encodeURIComponent(input.release)}; Path=/; Max-Age=31536000; SameSite=Lax`;
  const loader = input.scripts.replace(LOADER, LOADER.replace("module", "text/plain"));
  return input.page(
    `${input.fonts}
    <script>(${unpack})(${literal(packed)},${Buffer.byteLength(css)},${literal(links)},${LONGEST_HOLD_MS},${inflate})</script><noscript>${links}</noscript>`,
    `${content}<script>(${reveal})()</script>`,
    `${data}${loader}<script>(${complete})(${literal(input.addresses)},${literal(cookie)},${literal(mark)})</script>`,
  );
};
