import { resolve } from "node:path";
import tailwind from "bun-plugin-tailwind";
import type { Browser, BrowserContextOptions, Locator, Page } from "playwright";
import { z } from "zod";
import type { launchBrowser } from "../../../ui/test/browser";
import { compileCapabilityManifest } from "../capabilities/testing";
import { type CapabilityInvocationResult, type CapabilityQueryDefinition, defineCapabilities } from "../contracts/capabilities";
import {
  FileProviderContextListInputSchema,
  type FileProviderEntry,
  type FileProviderEntryPreview,
  FileProviderListDataSchema,
  FileProviderListInputSchema,
  FileProviderPreviewListDataSchema,
  FileProviderReadInputSchema,
  FileProviderRecentListInputSchema,
  FileProviderTreeListInputSchema,
} from "../contracts/file-provider";

// Made-up applications for the "Add files" window, answered by a real server, and a page with the real `chooseFiles`.
const ui = resolve(import.meta.dir, "../../../ui");
/** The moment the pages live in, so "yesterday" stays yesterday. */
export const NOW = new Date("2027-01-15T10:30:00Z");

const run = (): CapabilityInvocationResult<never> => ({ ok: false, error: { code: "INTERNAL", message: "Not invoked.", status: 500 } });

export type Entry = FileProviderEntry & FileProviderEntryPreview;
type ListInput = {
  parent?: string;
  query?: string;
  cursor?: string;
  recent?: boolean;
  scope?: string;
  context?: { refs: { id: string }[] };
};
export type FakeApp = {
  id: string;
  name: string;
  icon: string;
  /** What of the contract it offers beyond the required part. */
  offers?: readonly ("tree" | "recent" | "context" | "parts")[];
  folders: Record<string, readonly Entry[]>;
  recent?: readonly Entry[];
  /** The entries of the top level for a caller's context. */
  matching?: Record<string, readonly Entry[]>;
  /** Its search over all folders leaves some out and says so. */
  skips?: boolean;
  /** Entries per page. */
  page?: number;
  /** The most bytes of one file. */
  maxBytes?: number;
  /** Fields of its own in every file, from before the contract knew their names. */
  fields?: Record<string, z.ZodType>;
};

export const folder = (id: string, name: string, icon?: string): Entry => ({ kind: "folder", id, name, ...(icon ? { icon } : {}) });
const TYPES: Record<string, string> = {
  pdf: "application/pdf",
  jpg: "image/jpeg",
  png: "image/png",
  txt: "text/plain",
  csv: "text/csv",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  mp4: "video/mp4",
  zip: "application/zip",
};
export const file = (id: string, name: string, extra: Partial<Entry> = {}): Entry => {
  const entry: Entry = { kind: "file", id, name, size: 20, mediaType: TYPES[name.split(".").at(-1) ?? ""] ?? "text/plain" };
  return Object.assign(entry, extra);
};
/** A file with the application's own picture and its short line, last changed `hours` before `NOW`. */
export const shown = (app: string, id: string, name: string, hours: number, detail?: string, extra: Partial<Entry> = {}): Entry =>
  file(id, name, {
    updatedAt: new Date(NOW.getTime() - hours * 3_600_000).toISOString(),
    thumbnailHref: `/api/${app}/picture/${id}?name=${encodeURIComponent(name)}`,
    ...(detail ? { detail } : {}),
    ...extra,
  });

/** The list of an application that describes its files itself, with nothing beyond its own fields. */
const ownListData = (fields: Record<string, z.ZodType>) =>
  z
    .object({
      items: z
        .array(
          z
            .object({
              kind: z.literal("file"),
              id: z.string().min(1).max(2048),
              name: z.string().min(1).max(255),
              size: z.number().int().min(0),
              ...fields,
            })
            .strict(),
        )
        .max(100),
      next: z.string().min(1).max(16_384).nullable(),
      writable: z.boolean(),
    })
    .strict();

const manifestOf = (app: FakeApp) => {
  const offers = new Set(app.offers);
  let input = FileProviderListInputSchema;
  if (offers.has("context")) input = input.extend({ context: FileProviderContextListInputSchema.shape.context });
  if (offers.has("tree")) input = input.extend({ scope: FileProviderTreeListInputSchema.shape.scope });
  if (offers.has("recent")) input = input.extend({ recent: FileProviderRecentListInputSchema.shape.recent });
  const list: CapabilityQueryDefinition = {
    title: "List",
    description: "List one folder.",
    input,
    data: app.fields ? ownListData(app.fields) : offers.has("parts") ? FileProviderPreviewListDataSchema : FileProviderListDataSchema,
    openWorld: false,
    run,
  };
  const read: CapabilityQueryDefinition = {
    title: "Read",
    description: "Read one file.",
    input: FileProviderReadInputSchema,
    data: z.object({}).strict(),
    openWorld: false,
    stream: { direction: "read", maxBytes: app.maxBytes ?? 50_000_000, read: async () => new Response("") },
    run,
  };
  return compileCapabilityManifest(
    app.id,
    defineCapabilities({
      protocolVersion: 2,
      queries: { "folder.list": list, "file.read": read },
      fileProvider: { list: "folder.list", read: "file.read" },
    }),
  );
};

/** A calm drawn picture per file: a page with lines for documents, two fields of colour for pictures. */
const picture = (name: string) => {
  const hue = [...name].reduce((sum, letter) => sum + letter.charCodeAt(0) * 7, 0) % 360;
  const photo = /\.(?:jpg|png|mp4)$/.test(name);
  const body = photo
    ? `<rect width="160" height="120" fill="hsl(${hue} 32% 78%)"/><path d="M0 120V84l42-30 30 22 34-34 54 40v38z" fill="hsl(${hue} 28% 48%)"/><circle cx="126" cy="28" r="11" fill="hsl(${hue} 60% 92%)"/>`
    : `<rect width="120" height="160" fill="#fff"/><rect x="14" y="16" width="56" height="8" fill="hsl(${hue} 50% 45%)"/>${[38, 50, 62, 82, 94, 106, 126].map((y, row) => `<rect x="14" y="${y}" width="${row % 3 === 2 ? 60 : 92}" height="4" fill="#d4d7dc"/>`).join("")}`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${photo ? "160 120" : "120 160"}">${body}</svg>`;
};
const png = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII="), (char) =>
  char.charCodeAt(0),
);

const jpeg = new Uint8Array(20).fill(1).map((byte, index) => [0xff, 0xd8, 0xff, 0xe0][index] ?? byte);

type Rail = { shortcuts?: string[] };
export type Scene = {
  apps: readonly FakeApp[];
  /** The query of the page: the options of `chooseFiles`. */
  query?: string;
  /** The signed-in person; `null` is a visitor. */
  userId?: string | null;
  /** A page without the data of the shell, such as one of the phone app: it names nobody. */
  nameless?: boolean;
  rail?: Rail;
  dark?: boolean;
  phone?: boolean;
  size?: { width: number; height: number };
  /** Continue with this browser's storage. */
  context?: BrowserContextOptions["storageState"];
};
type Chosen = { name: string; type: string; size: number; text: string }[];

/** One server and one browser for the scenes of a test file. */
export const createStage = async (launch: typeof launchBrowser) => {
  const [build, styles, icons] = await Promise.all([
    buildHarness(),
    Bun.build({ entrypoints: [resolve(import.meta.dir, "../styles/global.css")], plugins: [tailwind] }),
    Bun.file(resolve(ui, "dist/tabler.css")).text(),
  ]);
  if (!styles.success) throw new AggregateError(styles.logs, "Could not compile the global stylesheet.");
  const css = (await styles.outputs[0]!.text()) + icons.replaceAll("url(./", "url(/ui/");
  // What the page itself loads; the other parts belong to the window.
  const pageCode = new Set(["choose-files.browser-harness.js"]);
  for (const part of pageCode)
    for (const [, next = ""] of (build.get(part) ?? "").matchAll(/(?:from|import)\s*"\.\/([\w.-]+)"/g)) pageCode.add(next);
  let scene: Scene = { apps: [] };
  let sessionUser: string | null = "person-1";
  const stage = {
    /** Held or refused answers, by application, or by application and folder as `app/folder`; `app/more` is a further page. */
    gates: new Map<string, Promise<unknown>>(),
    errors: new Map<string, number>(),
    /** Status of the catalog. */
    catalog: 200,
    catalogGate: undefined as Promise<unknown> | undefined,
    readGate: undefined as Promise<unknown> | undefined,
    pictureGate: undefined as Promise<unknown> | undefined,
    /** Holds the code of the window. */
    codeGate: undefined as Promise<unknown> | undefined,
    brokenPictures: new Set<string>(),
    contents: new Map<string, string | Uint8Array<ArrayBuffer>>(),
    lists: [] as { app: string; input: ListInput; aborted: boolean }[],
    /** Files whose size and type were asked for, before their bytes. */
    announced: [] as string[],
    reads: [] as string[],
    /** Files whose bytes the window stopped waiting for. */
    ended: [] as string[],
    pictures: [] as string[],
    peakReads: 0,
    catalogs: 0,
    /** How often the server was asked whose session it is. */
    asked: 0,
    /** The applications a person may use; everybody else may use all of them. */
    allowed: new Map<string, readonly string[]>(),
    signIn: (userId: string | null) => {
      sessionUser = userId;
    },
    reset() {
      stage.gates.clear();
      stage.errors.clear();
      stage.brokenPictures.clear();
      stage.contents.clear();
      stage.allowed.clear();
      Object.assign(stage, { catalog: 200, catalogGate: undefined, readGate: undefined, pictureGate: undefined, codeGate: undefined });
      Object.assign(stage, { lists: [], announced: [], reads: [], pictures: [], peakReads: 0, catalogs: 0, asked: 0, ended: [] });
      sessionUser = "person-1";
    },
  };
  const json = (body: unknown, status = 200) => Response.json(body, { status });
  const find = (app: FakeApp, id: string) =>
    [...Object.values(app.folders), app.recent ?? [], ...Object.values(app.matching ?? {})].flat().find((entry) => entry.id === id);

  const list = (app: FakeApp, input: ListInput) => {
    const size = app.page ?? 100;
    const from = Number(input.cursor ?? 0);
    const refs = input.context?.refs ?? [];
    let items = app.folders[input.parent ?? ""] ?? [];
    if (input.recent) items = app.recent ?? [];
    else if (!input.parent && refs.length && app.matching)
      items = [...refs.flatMap((ref) => app.matching?.[ref.id] ?? []), ...items.filter((entry) => entry.kind === "folder")];
    if (input.query) {
      const words = input.query.toLowerCase().split(/\s+/);
      const all = input.scope === "tree" ? Object.values(app.folders).flat() : items;
      items = all.filter((entry) => words.every((word) => entry.name.toLowerCase().includes(word)));
    }
    return json({
      data: {
        writable: false,
        items: items.slice(from, from + size),
        next: from + size < items.length ? String(from + size) : null,
        ...(app.skips && input.scope === "tree" ? { incomplete: true } : {}),
      },
    });
  };
  let openReads = 0;
  const answer = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    if (url.pathname === "/api/me") {
      stage.asked++;
      await stage.gates.get("me");
      const status = stage.errors.get("me");
      if (status) return json({ code: "INTERNAL" }, status);
      return sessionUser ? json({ id: sessionUser }) : json({ code: "UNAUTHORIZED" }, 401);
    }
    if (url.pathname === "/api/capabilities/v1/catalog") {
      stage.catalogs++;
      const allowed = stage.allowed.get(sessionUser ?? "");
      await stage.catalogGate;
      if (stage.catalog !== 200) return json({ code: "UNAVAILABLE", message: "No catalog" }, stage.catalog);
      const offered = scene.apps.filter((app) => allowed?.includes(app.id) ?? true);
      const apps = offered.map((app) => ({
        appId: app.id,
        appName: app.name,
        appIcon: app.icon,
        appDescription: app.name,
        manifest: manifestOf(app),
      }));
      return json({ protocolVersion: 2, apps, page: { hasMore: false } });
    }
    const pictured = /^\/api\/([\w-]+)\/picture\/(.+)$/.exec(url.pathname);
    if (pictured) {
      const id = pictured[2] ?? "";
      stage.pictures.push(id);
      await stage.pictureGate;
      if (stage.brokenPictures.has(id)) return new Response("broken", { status: 404 });
      return new Response(picture(url.searchParams.get("name") ?? id), { headers: { "content-type": "image/svg+xml" } });
    }
    const [, appId = "", operation] = /^\/api\/capabilities\/v1\/queries\/([\w-]+)\/([\w.]+)$/.exec(url.pathname) ?? [];
    const app = scene.apps.find((entry) => entry.id === appId);
    if (app && operation === "folder.list") {
      const { input } = (await request.json()) as { input: ListInput };
      const call = { app: appId, input, aborted: false };
      stage.lists.push(call);
      request.signal.addEventListener("abort", () => {
        call.aborted = true;
      });
      const part = input.cursor ? "more" : input.recent ? "recent" : input.query ? "search" : (input.parent ?? "");
      await (stage.gates.get(`${appId}/${part}`) ?? stage.gates.get(appId));
      const status = stage.errors.get(`${appId}/${part}`) ?? stage.errors.get(appId);
      if (status)
        return json({ code: { 403: "FORBIDDEN", 404: "NOT_FOUND", 500: "INTERNAL" }[status] ?? "APP_UNAVAILABLE", message: "No" }, status);
      return list(app, input);
    }
    if (app && operation === "file.read") {
      const { input } = (await request.json()) as { input: { id: string } };
      stage.announced.push(`${appId}:${input.id}`);
      await stage.gates.get(`announce/${appId}:${input.id}`);
      const entry = find(app, input.id);
      const body = contentOf(appId, input.id);
      return json({
        data: {},
        stream: {
          id: `${appId}:${input.id}`,
          direction: "read",
          mediaType: (entry?.kind === "file" && entry.mediaType) || "text/plain",
          size: body.length,
          expiresAt: "2099-01-01T00:00:00Z",
        },
      });
    }
    if (url.pathname === "/api/capabilities/v1/streams/read") {
      const id = request.headers.get("x-cloud-stream-id") ?? "";
      stage.reads.push(id);
      request.signal.addEventListener("abort", () => stage.ended.push(id));
      openReads++;
      stage.peakReads = Math.max(stage.peakReads, openReads);
      await (stage.gates.get(`read/${id}`) ?? stage.readGate);
      openReads--;
      if (stage.errors.has(`read/${id}`)) return new Response("no", { status: 500 });
      const [readApp = "", ...rest] = id.split(":");
      return new Response(contentOf(readApp, rest.join(":")));
    }
    return new Response(null, { status: 404 });
  };
  const contentOf = (appId: string, id: string): string | Uint8Array<ArrayBuffer> => {
    const own = stage.contents.get(`${appId}:${id}`);
    if (own !== undefined) return own;
    const app = scene.apps.find((entry) => entry.id === appId);
    const entry = app && find(app, id);
    const type = entry?.kind === "file" ? entry.mediaType : undefined;
    if (type === "image/png") return png;
    if (type === "image/jpeg") return jpeg;
    if (type === "application/pdf") return `%PDF-1.7 ${appId} ${id}`.padEnd(20, ".").slice(0, 20);
    return `${appId} ${id}`.padEnd(20, ".").slice(0, 20);
  };
  const shell = () => {
    const { userId = "person-1", nameless, rail, apps } = scene;
    if (nameless) return "";
    const links = apps.map((app) => ({
      id: app.id,
      label: app.name,
      iconClass: app.icon,
      href: `/app/${app.id}`,
      match: `/app/${app.id}`,
      defaultVisible: true,
    }));
    const shortcuts = (rail?.shortcuts ?? []).map((appId) => ({ kind: "app", id: `shortcut-${appId}`, appId }));
    const data = {
      apps: links,
      legalLinks: [],
      theme: "light",
      searchLinks: {},
      ...(userId ? { profile: { userId, name: "Person" }, rail: { visibility: {}, shortcuts } } : {}),
    };
    return `<script id="cloud-shell-data" type="application/json">${JSON.stringify(data).replace(/</g, "\\u003c")}</script>`;
  };
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    idleTimeout: 60,
    fetch: async (request) => {
      const url = new URL(request.url);
      if (url.pathname.startsWith("/api/")) return answer(request);
      if (url.pathname.startsWith("/ui/")) return new Response(Bun.file(resolve(ui, "dist", url.pathname.slice(4))));
      if (url.pathname === "/style.css") return new Response(css, { headers: { "content-type": "text/css" } });
      const asset = /^\/(?:js\/)?pdf-viewer-(engine|worker)(?:-[a-zA-Z0-9]+)?\.js$/.exec(url.pathname);
      if (asset) return new Response(Bun.file(resolve(ui, `dist/browser/content/pdf-viewer-${asset[1]}.js`)), { headers: script });
      const code = url.pathname.startsWith("/js/") ? build.get(url.pathname.slice(4)) : undefined;
      if (code !== undefined) {
        if (!pageCode.has(url.pathname.slice(4))) await stage.codeGate;
        return new Response(code, { headers: script });
      }
      if (url.pathname !== "/") return new Response(null, { status: 404 });
      const lang = url.searchParams.get("lang") ?? "en";
      return new Response(
        `<!doctype html><html lang="${lang}" class="${scene.dark ? "dark" : "light"}"><head>` +
          `<meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/style.css"></head>` +
          `<body class="k2b-ui k2-ui">${shell()}<script type="module" src="/js/choose-files.browser-harness.js"></script></body></html>`,
        { headers: { "content-type": "text/html; charset=utf-8" } },
      );
    },
  });
  const browser: Browser = await launch({ serveShellCatalog: true });

  /** A fresh page for the scene. */
  const open = async (next: Scene) => {
    scene = next;
    const phone = next.phone ?? false;
    const context = await browser.newContext({
      viewport: next.size ?? (phone ? { width: 390, height: 844 } : { width: 1440, height: 900 }),
      isMobile: phone,
      hasTouch: phone,
      reducedMotion: "reduce",
      timezoneId: "Europe/Berlin",
      storageState: next.context,
    });
    context.setDefaultTimeout(8_000);
    await context.addInitScript(pinPageClock, NOW.getTime());
    await context.addInitScript(countQuestions);
    const page = await context.newPage();
    page.on("filechooser", () => undefined);
    await page.goto(`http://127.0.0.1:${server.port}/${next.query ?? ""}`);
    return { page, context };
  };
  return {
    stage,
    open,
    origin: () => `http://127.0.0.1:${server.port}`,
    close: async () => {
      await browser.close();
      server.stop(true);
    },
  };
};
const script = { "content-type": "application/javascript" };

/** Counts how often the page asks at this moment whose session it is, until it has taken in the answer. */
const countQuestions = () => {
  const real = window.fetch;
  let out = 0;
  Reflect.set(window, "questions", () => out);
  const count = async (...args: Parameters<typeof fetch>): Promise<Response> => {
    const [input] = args;
    const url = input instanceof Request ? input.url : String(input);
    if (!url.endsWith("/api/me")) return real(...args);
    out++;
    try {
      const response = await real(...args);
      const body: unknown = await response.json();
      return Object.assign(new Response(null, { status: response.status }), { json: async () => body });
    } finally {
      // After everything that the answer sets off at once, such as the next question.
      setTimeout(() => out--);
    }
  };
  window.fetch = Object.assign(count, real);
};
/**
 * Someone else signs in, once the folder that was asked for shows and every question whose session it is has its answer.
 * Otherwise the window may close because of an earlier step, while the test still aims at something in it.
 */
export const switchPerson = async (stage: Stage["stage"], page: Page, userId: string | null) => {
  await page.waitForFunction(
    () => !document.querySelector(".fw-scroll[aria-busy]") && (Reflect.get(window, "questions") as () => number)() === 0,
  );
  stage.signIn(userId);
};

/** Pins only `Date` and lets it flow from there; timers, frames and `performance` stay the browser's own. */
const pinPageClock = (at: number) => {
  const RealDate = Date;
  const offset = at - RealDate.now(); // real clock: the page's distance to the pinned instant
  class PinnedDate extends RealDate {
    constructor(...args: ConstructorParameters<DateConstructor> | []) {
      if (args.length === 0)
        super(RealDate.now() + offset); // real clock: flows from the pinned instant
      else super(...(args as ConstructorParameters<DateConstructor>));
    }
    static override now() {
      return RealDate.now() + offset; // real clock: flows from the pinned instant
    }
  }
  globalThis.Date = PinnedDate as DateConstructor;
};
export type Stage = Awaited<ReturnType<typeof createStage>>;

const buildHarness = async (): Promise<Map<string, string>> => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  // Split like a page: the window's code is a part of its own, loaded on the first choice.
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "choose-files.browser-harness.tsx")],
    target: "browser",
    format: "esm",
    splitting: true,
    minify: true,
    conditions: ["browser"],
    plugins: [
      {
        name: "solid-choose-files-test",
        setup(builder) {
          builder.onLoad({ filter: /\.tsx$/ }, async ({ path }) => {
            const result = await transformAsync(await Bun.file(path).text(), {
              filename: path,
              babelrc: false,
              configFile: false,
              presets: [typescript, [solid, { generate: "dom", hydratable: false }]],
            });
            return { contents: result.code, loader: "js" };
          });
        },
      },
    ],
  });
  if (!build.success) throw new AggregateError(build.logs, "The harness of the file window could not be built");
  return new Map(
    await Promise.all(build.outputs.map(async (part): Promise<[string, string]> => [part.path.replace(/^\.?\//, ""), await part.text()])),
  );
};

export const chosen = (page: Page) => page.evaluate(() => Reflect.get(window, "chosen") as Chosen[]);
/** The names of the first answer, once it is there. */
export const answered = async (page: Page, count = 1) => {
  await page.waitForFunction((count) => (Reflect.get(window, "chosen") as unknown[]).length >= count, count);
  return (await chosen(page)).at(-1)!.map((entry) => entry.name);
};

/** Drops or pastes files over an element of the window, as a browser does. */
export const bring = (page: Page, how: "drop" | "paste", selector: string, files: { name: string; type: string; size: number }[]) =>
  page.evaluate(
    ({ how, selector, files }) => {
      const data = new DataTransfer();
      for (const { name, type, size } of files) data.items.add(new File(["a".repeat(size)], name, { type }));
      const target = document.querySelector(selector)!;
      if (how === "paste") {
        const event = new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data });
        // WebKit leaves out the files of a made event.
        if (!event.clipboardData?.files.length) Object.defineProperty(event, "clipboardData", { value: data });
        target.dispatchEvent(event);
        return;
      }
      for (const type of ["dragenter", "dragover", "drop"])
        target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, composed: true, dataTransfer: data }));
    },
    { how, selector, files },
  );

/** Waits for something the server saw, or for a state only repeated work reaches. */
export const poll = async (holds: () => boolean | undefined | Promise<boolean | undefined>) => {
  const end = performance.now() + 10_000;
  while (!(await holds())) {
    if (performance.now() > end) throw new Error(`Not within 10 s: ${holds}`);
    await Bun.sleep(20);
  }
};

// ── What a person does and sees ──

/**
 * Waits until something has stood in one place longer than the window still arranges late answers. The window drops a
 * press on what has just moved, so a click after a fixed time would depend on how fast the applications answer.
 */
export const aimed = async (target: Locator): Promise<Locator> => {
  // An answer can redraw the element between finding it and scrolling to it; the next look finds the new one.
  await poll(() =>
    target.scrollIntoViewIfNeeded().then(
      () => true,
      (error: unknown) => {
        if (error instanceof Error && error.message.includes("not attached")) return false;
        throw error;
      },
    ),
  );
  await poll(() =>
    target.evaluate(
      (element) =>
        new Promise<boolean>((done) => {
          const spot = () => {
            const { left, top, width } = element.getBoundingClientRect();
            return `${left} ${top} ${width}`;
          };
          const [first, since] = [spot(), performance.now()];
          const look = () => {
            if (!element.isConnected || spot() !== first) return done(false);
            if (performance.now() - since > 420) return done(true);
            requestAnimationFrame(look);
          };
          look();
        }),
    ),
  );
  return target;
};

const attachOn = async (page: Page) => {
  await page.locator("#attach").click();
  await page.locator('[data-port="file-window"]').waitFor();
};
/** The person at the page: every click counts, and hits something that has stood there long enough to aim at. */
/**
 * Waits for something of the window. On a slow machine an application may answer only after the window has settled. Its
 * files then wait behind "Show 3 newer files", so a person who looks for one of them presses there first.
 */
const comes = (page: Page, target: Locator) =>
  poll(async () => {
    if (await target.isVisible()) return true;
    const newer = page.locator(".fw-newer");
    if (await newer.isVisible()) await (await aimed(newer)).click();
    return false;
  });

export const person = (page: Page) => {
  let clicks = 0;
  const entry = (name: string) => page.locator("[data-aim]", { has: page.getByText(name, { exact: true }) }).first();
  const place = (name: string) => page.locator(".fw-place", { hasText: name }).first();
  /** One click of the person, on something that has stood there long enough to aim at. */
  const click = async (name: string, options: { dblclick?: boolean; where?: "entry" | "place" | "button" } = {}) => {
    const { where = "entry" } = options;
    const target = where === "button" ? page.getByRole("button", { name, exact: true }) : where === "place" ? place(name) : entry(name);
    if (where === "entry") {
      await page.locator(".fw-scroll:not([aria-busy])").waitFor();
      await comes(page, target);
    }
    await aimed(target);
    if (options.dblclick) await target.dblclick();
    else await target.click();
    clicks++;
  };
  return { click, entry, place, clicks: () => clicks, attach: () => attachOn(page) };
};
export const until = (page: Page, name: string) => {
  const target = page.getByText(name, { exact: true }).first();
  return /\.\w{3,4}$/.test(name) ? comes(page, target) : target.waitFor();
};
/** The places of everything a person can aim at, by its key. */
export const spots = (page: Page) =>
  page.evaluate(() => {
    const scrolled = document.querySelector(".fw-scroll")?.scrollTop ?? 0;
    return Object.fromEntries(
      [...document.querySelectorAll("[data-aim], .fw-app, .fw-side-top .fw-place, .fw-foot button")].map((element) => {
        const { left, top, width } = element.getBoundingClientRect();
        const name = element.getAttribute("data-aim") ?? element.getAttribute("aria-label") ?? element.textContent ?? "";
        return [name, [left, top + (element.closest(".fw-scroll") ? scrolled : 0), width].map(Math.round).join(" ")];
      }),
    );
  });
/** What stood there before and stands somewhere else now. */
export const moved = (before: Record<string, string>, after: Record<string, string>) =>
  Object.keys(before).flatMap((key) =>
    after[key] !== undefined && after[key] !== before[key] ? [`${key}: ${before[key]} to ${after[key]}`] : [],
  );
