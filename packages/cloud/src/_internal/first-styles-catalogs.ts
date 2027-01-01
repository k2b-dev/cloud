import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Context } from "hono";
import { getCookie } from "hono/cookie";
import { logger } from "../services/logging";
import {
  FIRST_STYLES_FILE,
  FIRST_STYLES_PATH,
  type FirstStylesCatalog,
  firstVisitParts,
  type PreparedSheet,
  prepareSheet,
  STYLES_COOKIE,
} from "./first-styles";
import { registeredCoreRelease, registeredCoreUrl } from "./runtime-watcher";

const log = logger("first-styles");
/** Core can be older than this app, or still restart; its pages then wait for the complete styles, so this is no hurry. */
const ASK_AGAIN_MS = 60_000;
const TIMEOUT_MS = 20_000;

export const firstStylesFile = (): string => join(dirname(Bun.main), FIRST_STYLES_FILE);

type Sheets = ReadonlyMap<string, PreparedSheet>;
const prepare = ({ sheets }: FirstStylesCatalog): Sheets =>
  new Map(Object.entries(sheets).map(([address, sheet]) => [address, prepareSheet(sheet)]));

const read = async (body: () => Promise<unknown>): Promise<FirstStylesCatalog> => {
  const value = await body();
  if (typeof value !== "object" || value === null || !("release" in value) || !("sheets" in value))
    throw new Error("The catalog of the first styles cannot be read");
  return value as FirstStylesCatalog;
};

let own: Sheets | undefined;
let shared: { release: string; sheets: Sheets } | undefined;
let asked: { release: string; at: number } | undefined;

/** Reads the catalog of this app's own stylesheet, which its build wrote beside the server. */
export const loadOwnFirstStyles = async (file = firstStylesFile()): Promise<void> => {
  try {
    own = prepare(await read(async () => JSON.parse(await readFile(file, "utf8"))));
  } catch (error) {
    log.warn("First visits wait for the complete styles: the build has no catalog of them", { error });
  }
};

/** The catalog of exactly the Core release whose sheets a page links. Without it, this asks Core for the next pages. */
const sharedFirstStyles = (release: string): Sheets | undefined => {
  if (shared?.release === release) return shared.sheets;
  const core = registeredCoreUrl();
  if (core && !(asked?.release === release && Date.now() - asked.at < ASK_AGAIN_MS)) {
    asked = { release, at: Date.now() };
    void (async () => {
      try {
        const response = await fetch(new URL(FIRST_STYLES_PATH, core), { signal: AbortSignal.timeout(TIMEOUT_MS), redirect: "error" });
        // A Core from before this existed has none.
        if (response.status === 404) return;
        if (!response.ok) throw new Error(`status ${response.status}`);
        const catalog = await read(() => response.json());
        // During an update, the process that answers can be of another release than the one in the registry.
        if (catalog.release === release) shared = { release, sheets: prepare(catalog) };
      } catch (error) {
        log.warn("First visits wait for the complete styles: Core's catalog of them cannot be read", { error });
      }
    })();
  }
  return undefined;
};

/** Asks Core early, so that the first page already finds the catalog. */
export const loadSharedFirstStyles = (version: (release: string | undefined) => string | undefined): void => {
  const release = version(registeredCoreRelease());
  if (release) sharedFirstStyles(release);
};

/**
 * A browser that opens a page as its document. What a script fetches, such as the next page of a swap, always gets the
 * page with its complete styles, and so does a browser that does not say what it asks for.
 */
export const firstVisitOf = (c: Context): { held: string | undefined } | undefined =>
  c.req.method === "GET" && c.req.header("Sec-Fetch-Dest") === "document" ? { held: getCookie(c, STYLES_COOKIE) } : undefined;

/** The small styles and the scripts of a first visit, or `undefined` for a page that gets its complete styles first. */
export const firstStyles = (input: {
  visit: { held: string | undefined } | undefined;
  release: string | undefined;
  /** The sheets of the page in their order, with and without the version in the address. */
  links: readonly { path: string; href: string }[];
  /** The whole page without its stylesheets, asked for only when it is needed. */
  html: () => string;
  scripts: string;
}) => {
  const { visit, release } = input;
  if (!visit || !release || visit.held === release) return undefined;
  const core = sharedFirstStyles(release);
  const sheets = input.links.map(({ path }) => core?.get(path) ?? own?.get(path));
  if (!core || !sheets.every((sheet) => sheet !== undefined)) return undefined;
  return firstVisitParts({
    html: input.html(),
    scripts: input.scripts,
    sheets,
    addresses: input.links.map(({ href }) => href),
    release,
  });
};
