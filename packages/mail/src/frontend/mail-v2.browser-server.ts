import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { appAccentStyle } from "@k2b/cloud/ssr/app-appearance";
import { createConfig } from "@k2b/ssr";
// the head script Cloud's page runs before its first paint (define-app.ts)
import { foldScript, popupPropertiesScript } from "@k2b/ui/v2";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../../ui/test/ssr-test-plugin";

/**
 * Serves Mail's mailbox on the v2 with the mockup's data (mail-v2.browser-fixture.tsx): server render, the real
 * island bundle, and the few Mail APIs the open page calls. The frame is the one the v2 mockup and the Fibel screen
 * tests measure in: a 56 px rail and an 8 px card inset from 768 px, the phone bar of 52 px below.
 */
const cache = resolve(import.meta.dir, "../../node_modules/.cache");
mkdirSync(cache, { recursive: true });
const root = mkdtempSync(join(cache, "mail-v2-browser-"));
registerSsrTestPlugin({ dev: false, verbose: false, rootDir: root, componentRoots: [import.meta.dir] });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));

/**
 * The island chunks this server sends, built by itself into a directory of its own. In one test process the first
 * SSR plugin that loads an island compiles it (a render test's or another harness's), so the plugin above may never
 * build into `root`; island ids follow the file's path, so these chunks match the server's markup either way.
 */
const islands = new Map<IslandBuild, Promise<string>>();
type IslandBuild = "development" | "production";
const buildIslands = (mode: IslandBuild) => {
  const built =
    islands.get(mode) ??
    (async () => {
      const entry = join(root, `islands-${mode}-entry.ts`);
      const build = await Bun.build({
        entrypoints: [entry],
        files: { [entry]: "export {};" },
        outdir: join(root, `islands-${mode}`),
        // Solid's development build warns about a computation without an owner (the launcher's guard, #5338); the
        // production build is the minified one a person's browser loads (the boot budget's).
        plugins: [createConfig({ dev: mode === "development", verbose: false, rootDir: root, componentRoots: [import.meta.dir] }).plugin()],
      });
      if (!build.success) throw new AggregateError(build.logs, "Mail v2 islands failed");
      return join(root, `islands-${mode}`, "_ssr");
    })();
  islands.set(mode, built);
  return built;
};

const { default: Fixture, mailV2Data, mailV2ReceivedPerDay, MAIL_V2_SIGNATURE } = await import("./mail-v2.browser-fixture");
// Cloud's app bar for the images (`?rail=1`), loaded after the SSR plugin like the fixture
const { default: LayoutRail } = await import("@k2b/cloud/ssr/LayoutRail");
const { ShellDataProvider } = await import("@k2b/cloud/ssr/shell-data");
const { default: LayoutHeader } = await import("@k2b/cloud/ssr/LayoutHeader");
const ui = resolve(import.meta.dir, "../../../ui/dist");
const tailwind = (await import(Bun.resolveSync("bun-plugin-tailwind", resolve(import.meta.dir, "../../../cloud")))).default;

export const MAIL_V2_PATH = "/app/mail/Box001";

const frame = `html,body{margin:0;height:100%}
.v2-shell{position:fixed;inset:8px 8px 8px 56px;display:flex}
.v2-rail{position:fixed;inset:0 auto 0 0;width:56px;display:flex}.v2-rail>aside{height:100%}.v2-rail>header{display:none}
@media (max-width:767px){.v2-rail{inset:0 0 auto 0;width:auto;height:52px}.v2-rail>header{display:flex;flex:1}body:has([data-k2-part="Back"]) .v2-rail{display:none}}
.v2-shell>main{display:flex;flex:1;min-width:0;min-height:0;flex-direction:column}
@media (max-width:767px){.v2-shell{inset:52px 0 0 0}}
/* as Cloud's shell on the phone (cloud/styles/global.css): an open detail's way back takes the phone bar's row */
@media (max-width:767px){.v2-shell:has([data-k2-part="Back"]){inset:0}}
solid-island,solid-client{display:contents}`;

export type MailV2Server = {
  url: string;
  /** The immutable browser chunks built by this fixture. */
  islandDirectory: string;
  /** A new, newest mail arrives: open pages hear it over the live socket and load it on top of the list. */
  arrive: () => void;
  /** How many mails arrived so far: they stand on top of every first page from then on. */
  arrivals: () => number;
  stop: () => Promise<void>;
};

/** `now` freezes the demo's clock (the tests); without it the demo's mails are as old as the mockup says, from now. */
export const startMailV2Server = async (
  options: { port?: number; hostname?: string; now?: () => number; islands?: IslandBuild } = {},
): Promise<MailV2Server> => {
  const ssr = await buildIslands(options.islands ?? "development");
  const builds = await Promise.all(
    [resolve(import.meta.dir, "../../../../styles.css"), resolve(import.meta.dir, "../styles/app.css")].map((entry) =>
      Bun.build({ entrypoints: [entry], plugins: [tailwind] }),
    ),
  );
  for (const build of builds) if (!build.success) throw new AggregateError(build.logs, "Mail v2 CSS failed");
  const css = (await Promise.all(builds.flatMap((build) => build.outputs.map((output) => output.text())))).join("\n");
  // Cloud's shell runtime owns history as on a real page (ShellRuntime): back and forward restore each list's place.
  const shellEntry = join(root, "shell.ts");
  const shellBuild = await Bun.build({
    entrypoints: [shellEntry],
    files: { [shellEntry]: 'import { installPageSwap } from "@k2b/ssr/nav"; installPageSwap();' },
    target: "browser",
    format: "iife",
    conditions: ["browser"],
  });
  if (!shellBuild.success) throw new AggregateError(shellBuild.logs, "Mail v2 shell failed");
  const shell = await shellBuild.outputs[0]!.text();
  const now = options.now ?? Date.now;
  const subscriptions = new Set<{ socket: { send(data: string): unknown }; id: string }>();
  let arrived = 0;
  /**
   * The cookie `mailV2Many=<n>` makes every page of this browser the big mailbox of n conversations, as `?many=<n>` does,
   * with the URLs of a real view (a search's `searchFrom` keeps only a view's own parameters).
   */
  const manyOf = (request: Request) => {
    const many = /(?:^|;\s*)mailV2Many=(\d+)/.exec(request.headers.get("cookie") ?? "")?.[1];
    return many === undefined ? undefined : Number(many);
  };
  const data = (target: URL, many?: number) => {
    const shown = mailV2Data(target, now(), many);
    const first = shown.listItems[0];
    // new mail stands on top of the list: on its first page, not on a later one, which starts after the conversation its
    // cursor names
    if (!first || arrived === 0 || target.searchParams.has("cursor")) return shown;
    const fresh = Array.from({ length: arrived }, (_, index) => ({
      ...first,
      id: `DemoNew${index + 1}`,
      conversationId: `DemoNew${index + 1}`,
      participantLabels: ["Spedition Falk"],
      participantSummary: "Spedition Falk",
      subject: `Neue Sendung ${index + 1}`,
      unread: true,
      localTags: [],
      latestMessageAt: new Date(now() - 60_000 + index * 1000).toISOString(),
    }));
    const listItems = [...fresh.reverse(), ...shown.listItems];
    // a big mailbox keeps 50 to a page: new mail pushes page 1's last conversations onto page 2, and page 1 ends earlier
    if ((!many && !target.searchParams.has("many")) || shown.nextListCursor === null) return { ...shown, listItems };
    const page = listItems.slice(0, 50);
    return { ...shown, listItems: page, nextListCursor: page.at(-1)!.id };
  };

  // `?rail=1` (images): Cloud's own app bar in the place the frame keeps for it, as server markup without its runtime
  const rail = () =>
    renderToString(() =>
      createComponent(ShellDataProvider, {
        skipScript: true,
        data: {
          apps: [
            ["home", "Start", "/", "ti ti-home"],
            ["mail", "Mail", "/app/mail", "ti ti-mail"],
            ["spaces", "Kalender", "/app/spaces", "ti ti-calendar"],
            ["files", "Dateien", "/app/files", "ti ti-files"],
            ["grids", "Grids", "/app/grids", "ti ti-table"],
            ["notebooks", "Notebooks", "/app/notebooks", "ti ti-notebook"],
            ["chat", "Chat", "/app/chat", "ti ti-message"],
          ].map(([id, label, href, iconClass]) => ({
            id: id!,
            label: label!,
            href: href!,
            match: href!,
            iconClass: iconClass!,
            defaultVisible: true,
          })),
          rail: { revision: 1, visibility: {}, shortcuts: [], showNames: false },
          profile: { name: "Mira Solberg" },
          theme: "light",
          legalLinks: [],
          searchLinks: {},
        },
        get children() {
          // the app bar on wide screens, the phone bar below 768 px, each in the place the frame keeps for it
          return [
            createComponent(LayoutRail, { currentPath: MAIL_V2_PATH, name: "Cloud" }),
            createComponent(LayoutHeader, { authenticated: true, pageSearch: true, title: "Mail", launchpad: true }),
          ];
        },
      }),
    );
  const page = (url: URL, many?: number) => {
    const locale = url.searchParams.get("locale") === "en" ? "en" : "de";
    const html = renderToString(() =>
      createComponent(Fixture, { source: `${url.pathname}${url.search}`, locale, now: now(), cloudUrl: url.origin, many }),
    );
    // The shell runs once the body is parsed (it appends to it), and before the islands, as the module below waits.
    // The islands load while the fonts load, as on Mail's own page: one after the other cost each test a few hundred
    // ms in WebKit (#5595). The page is ready once both are there and two frames are drawn.
    return `<!doctype html><html lang="${locale}" class="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Mail v2</title><script>${popupPropertiesScript}</script><script>${foldScript}</script><link rel="stylesheet" href="/ui/onest.css"><link rel="stylesheet" href="/ui/tabler.css"><link rel="stylesheet" href="/mail-v2.css"><style>${frame}</style><script defer src="/mail-v2-shell.js"></script></head><body class="k2b-ui app-accent-scope" data-theme="light" style="${appAccentStyle("#0f766e")}">${url.searchParams.has("rail") ? `<div class="v2-rail">${rail()}</div>` : ""}<div class="v2-shell"><main class="k2-ui" data-k2-host-navigation>${html}</main></div><script type="module">
try {
document.documentElement.dataset.mailV2Boot="islands";
await Promise.all([document.fonts.ready,...Array.from(document.querySelectorAll('main solid-island'),e=>import('/_ssr/'+e.dataset.id+'.js'))]);
document.documentElement.dataset.mailV2Boot="frame";
await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
document.documentElement.dataset.mailV2Ready='true';
} catch (error) {
document.documentElement.dataset.mailV2Error='Mail v2 '+document.documentElement.dataset.mailV2Boot+': '+String(error);
throw error;
}
</script></body></html>`;
  };

  const server = Bun.serve({
    hostname: options.hostname ?? "127.0.0.1",
    port: options.port ?? 0,
    async fetch(request, host) {
      const url = new URL(request.url);
      if (url.pathname === "/api/mail/live" && host.upgrade(request, { data: undefined })) return;
      // the operator's logo at the top of the app bar
      if (url.pathname === "/branding/logo")
        return new Response(
          '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20"><rect width="20" height="20" rx="6" fill="#111"/><text x="10" y="14.5" font-family="sans-serif" font-size="12" font-weight="700" fill="#fff" text-anchor="middle">C</text></svg>',
          { headers: { "content-type": "image/svg+xml" } },
        );
      if (url.pathname === "/mail-v2.css") return new Response(css, { headers: { "content-type": "text/css" } });
      if (url.pathname === "/mail-v2-shell.js") return new Response(shell, { headers: { "content-type": "text/javascript" } });
      if (url.pathname.startsWith("/_ssr/") && !url.pathname.includes(".."))
        return new Response(Bun.file(join(ssr, url.pathname.slice("/_ssr/".length))));
      if (url.pathname.startsWith("/ui/")) return new Response(Bun.file(join(ui, url.pathname.slice(4))));
      // Cloud's shared typeface as Core serves it; the message frame (a sandboxed document) loads it across origins.
      if (url.pathname === "/public/fonts.css") return new Response(Bun.file(join(ui, "onest.css")));
      if (url.pathname.startsWith("/public/fonts/") && !url.pathname.includes(".."))
        return new Response(Bun.file(join(ui, "fonts", url.pathname.slice("/public/fonts/".length))), {
          headers: { "Access-Control-Allow-Origin": "*" },
        });
      if (url.pathname.endsWith("/workspace-route") || url.pathname.endsWith("/workspace-list")) {
        const target = new URL(url.searchParams.get("href") ?? MAIL_V2_PATH, server.url);
        // as Mail's API: the year of mail only when the request asks for it
        return Response.json({
          ...data(target, manyOf(request)),
          receivedPerDay: url.searchParams.get("receivedPerDay") === "load" ? data(target, manyOf(request)).receivedPerDay : null,
        });
      }
      if (url.pathname.endsWith("/received-per-day")) return Response.json(mailV2ReceivedPerDay(url, now()));
      // the composer's preview of what it would send (an empty message, as the seed page's composer starts)
      if (url.pathname.endsWith("/compose-preview")) return Response.json({ html: "", text: "", formattingWarnings: [] });
      // The open conversation's part of the page, as Mail's detail route answers it.
      const detail = /\/workspace-detail\/([^/]+)$/.exec(url.pathname);
      if (detail) {
        const target = new URL(MAIL_V2_PATH, server.url);
        target.searchParams.set("conversation", detail[1]!);
        const page = data(target, manyOf(request));
        return Response.json({
          conversationId: detail[1],
          localTags: page.localTags,
          selectedSubject: page.selectedSubject,
          detailMessages: page.detailMessages,
          conversationRowState: page.conversationRowState,
          conversationSummary: page.conversationSummary,
          conversationDrafts: page.conversationDrafts,
          detailError: page.detailError,
          collaborationState: page.collaborationState,
          conversationLocalTags: page.conversationLocalTags,
          comments: page.comments,
          commentsCursor: page.commentsCursor,
          assignableUsers: page.assignableUsers,
          activity: page.activity,
          reminder: page.reminder,
          keep: page.keep,
          collaborationError: page.collaborationError,
          detailErrors: page.detailErrors,
          selectedReference: page.selectedReference,
        });
      }
      if (url.pathname.endsWith("/presence")) return Response.json({ participants: [] });
      // What other apps linked to the conversation: the mockup's offer has one task ("1 verknüpft").
      const context = /\/conversations\/([^/]+)\/context$/.exec(url.pathname);
      if (context)
        return Response.json({
          conversationId: context[1],
          participants: [],
          contacts: { status: "absent", items: [], matchedEmails: [], nextCursor: null },
          spaces: {
            status: "ready",
            truncated: false,
            items:
              context[1] === "Demo01"
                ? [
                    {
                      ref: { app: "spaces", type: "task", id: "DemoTask1" },
                      title: "Angebot 4471 prüfen",
                      icon: "ti ti-checkbox",
                      links: [{ rel: "open", href: "/app/spaces/tasks/DemoTask1" }],
                    },
                  ]
                : [],
          },
        });
      // The reply box writes into a seed the server derives, as the v1 suite's fixture answers it; nothing is stored.
      if (url.pathname.endsWith("/compose-signature-defaults")) return Response.json([]);
      if (url.pathname.endsWith("/compose-templates"))
        return Response.json([
          { id: MAIL_V2_SIGNATURE.id, kind: "signature", scope: "mailbox", name: MAIL_V2_SIGNATURE.name, body: MAIL_V2_SIGNATURE.text },
        ]);
      if (url.pathname.endsWith("/compose-signature") && request.method === "POST")
        return Response.json({ html: null, text: MAIL_V2_SIGNATURE.text, mailHtml: null });
      // the senders of a mailbox, for New message's choice: Kontakt has two, Personal none that is verified, and those of
      // Archiv 2024 do not load
      if (url.pathname.endsWith("/sender-identities")) {
        const owner = url.pathname.split("/").at(-2);
        if (owner === "Box005") return new Response(null, { status: 503 });
        const sender = (id: string, label: string, fromAddress: string, isDefault: boolean) => ({
          id,
          label,
          displayName: "Mira Solberg",
          fromAddress,
          status: "verified",
          statusReason: null,
          isDefault,
        });
        return Response.json(
          owner === "Box001"
            ? [
                // the mailbox's own sender, the same the workspace's data brings (mail-shell fixture), so a draft from
                // New message names it in its window
                sender("00000000-0000-4000-8000-0000000000a1", "Kontakt", "kontakt@solberg-kramer.example", true),
                sender("Send02", "Mira Solberg", "mira@solberg-kramer.example", false),
              ]
            : owner === "Box002"
              ? [sender("Send03", "Rechnungen", "rechnung@solberg-kramer.example", true)]
              : [],
        );
      }
      if (url.pathname.endsWith("/draft-seeds") && request.method === "POST") {
        const body: { origin: { input: Record<string, unknown> } } = await request.json();
        const input = body.origin.input;
        return Response.json({
          id: "00000000-0000-4000-8000-0000000000d1",
          mailboxId: "Box001",
          conversationId: input.conversationId,
          intent: input.intent,
          sourceMessageId: input.sourceMessageId,
          derivedFromMessageId: null,
          derivationKind: null,
          content: {
            senderIdentityId: input.senderIdentityId,
            signatureTemplateId: MAIL_V2_SIGNATURE.id,
            quoteSource: input.quoteSource ?? null,
            // a new message takes the recipients it brings (an email link); a reply answers Holzwerk Brandt
            to:
              Array.isArray(input.to) && input.to.length > 0
                ? input.to
                : [{ name: "Holzwerk Brandt", address: "einkauf@holzwerk-brandt.example" }],
            cc: [],
            bcc: [],
            subject: input.subject,
            body: input.body ?? "",
            format: "markdown",
            priority: "normal",
            requestDeliveryReceipt: false,
            requestReadReceipt: false,
          },
          attachments: [],
          origin: body.origin,
          createdAt: new Date(now()).toISOString(),
        });
      }
      if (url.pathname.endsWith("/actions") && request.method === "POST") return Response.json({ commands: [] });
      if (url.pathname.endsWith("/conversations/completion") && request.method === "POST") {
        const input: { conversationIds: string[]; completion: "done" | "open" } = await request.json();
        return Response.json({
          completion: input.completion,
          results: input.conversationIds.map((conversationId) => ({
            conversationId,
            status: "ok",
            workStatus: input.completion === "done" ? "done" : "needs_action",
            revision: 2,
          })),
        });
      }
      if (url.pathname.endsWith("/preference") && request.method === "PATCH") return Response.json(await request.json());
      if (url.pathname.endsWith("/activity")) return Response.json({ items: [], nextCursor: null });
      if (url.pathname.startsWith("/api/")) return Response.json({ error: "Outside the v2 fixture" }, { status: 404 });
      if (url.pathname.startsWith("/app/mail/Box"))
        return new Response(page(url, manyOf(request)), { headers: { "content-type": "text/html; charset=utf-8" } });
      return new Response("Not found", { status: 404 });
    },
    websocket: {
      message(socket, message) {
        const frame: { t?: string; id?: string } = JSON.parse(String(message));
        if (frame.t !== "sub" || !frame.id) return;
        subscriptions.add({ socket, id: frame.id });
        socket.send(JSON.stringify({ t: "ready", id: frame.id, cursor: "s6t.mail.4" }));
      },
      close(socket) {
        for (const subscription of subscriptions) if (subscription.socket === socket) subscriptions.delete(subscription);
      },
    },
  });
  return {
    url: server.url.href.replace(/\/$/, ""),
    islandDirectory: ssr,
    arrive: () => {
      arrived += 1;
      for (const { socket, id } of subscriptions)
        socket.send(JSON.stringify({ t: "event", id, cursor: `s6t.mail.${4 + arrived}`, data: { conversationId: null } }));
    },
    arrivals: () => arrived,
    stop: () => server.stop(true),
  };
};
