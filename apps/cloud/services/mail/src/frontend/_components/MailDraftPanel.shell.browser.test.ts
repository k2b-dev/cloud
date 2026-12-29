import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { compileCapabilityManifest as compileCapabilities } from "@k2b/cloud/capabilities/testing";
import { defineCapabilities } from "@k2b/cloud/contracts/capabilities";
import { appAccentStyle, appV2InkStyle } from "@k2b/cloud/ssr/app-appearance";
import { ok } from "@k2b/stdlib";
import type { Browser } from "playwright";
import { z } from "zod";
import { launchBrowser, launchHookMs, pageErrors } from "../../../../../../../packages/ui/test/browser";
import type { ChatWorkspaceSnapshot, SaveChatWorkspaceInput } from "../../../../assistant/src/chat-workspace";
import {
  FIXTURE_MESSAGES,
  FIXTURE_NOW,
  FIXTURE_OPEN_ID,
  fixtureConversations,
  fixtureProjects,
} from "../../../../assistant/src/frontend/v2/assistant-v2.fixture";
import { draftEditableContentInputSchema, type MailDraft } from "../../contracts";

// #4809 as a person meets it: Gustav's page inside Cloud's shell (rail, bar, chat), the chat's result opened in the
// workspace beside it, and in that tab Mail's own draft page. The person edits the draft, sends it and sees Undo. The
// Assistant side is the v2 page harness with the props its server renders; the frame is Mail's composer harness with
// the Mail API answers of MailDraftPanel.browser.test.ts. Set ASSISTANT_SCREENSHOT_DIR=<dir> to keep the pictures.

// Sibling budget (MailDraftPanel.browser.test.ts: ten WebKit runs, max 9.353 s plus one 5 s action). Measured here
// with Undo: Chromium 4.16/4.12 s, WebKit 8.50/9.15 s (1440/390).
// The flow loads the whole composer twice, on the first open and on Undo: two loads of 6 s and 15 s for the rest.
const roundtripTimeout = 30_000;
const shots = process.env.ASSISTANT_SCREENSHOT_DIR?.trim();
const assistant = resolve(import.meta.dir, "../../../../assistant/src/frontend/v2/AssistantV2.browser-harness.tsx");
const fakeLive = resolve(import.meta.dir, "MailDraftPanel.shell-live.ts");
const ui = resolve(import.meta.dir, "../../../../../../../packages/ui");
const cloud = resolve(import.meta.dir, "../../../../../../../packages/cloud");
const plum = "#8e1b6f";
const chatId = FIXTURE_OPEN_ID;
const title = "Rückfrage zu Rechnung 2026-118";

const initial = (): MailDraft => ({
  id: "Draft1",
  mailboxId: "Box001",
  conversationId: null,
  intent: "new",
  sourceMessageId: null,
  derivedFromMessageId: null,
  derivationKind: null,
  quoteSource: null,
  senderIdentityId: "Send01",
  signatureTemplateId: null,
  to: [{ name: "Carla Berger", address: "c.berger@berger-kuechen.example.org" }],
  cc: [{ name: null, address: "buchhaltung@example.org" }],
  bcc: [],
  subject: title,
  body: "Guten Tag Frau Berger,\n\nvielen Dank für Ihre Rechnung 2026-118. Im Angebot vom 3. November waren 5 Montagestunden und keine Anfahrt vorgesehen. Können Sie uns die Abweichung kurz erläutern?\n\nFreundliche Grüße",
  format: "markdown",
  priority: "normal",
  requestDeliveryReceipt: false,
  requestReadReceipt: false,
  attachments: [
    {
      id: "Att001",
      filename: "Rechnung-2026-118.pdf",
      contentType: "application/pdf",
      byteLength: 188_416,
      contentHash: "b".repeat(64),
      position: 0,
      createdAt: FIXTURE_NOW,
    },
  ],
  suggestion: true,
  suggestedBy: "Gustav",
  createdBy: { kind: "user", userId: "Usr001" },
  lastEditedBy: { kind: "user", userId: "Usr001" },
  lastEditedByDisplayName: "Mira Sander",
  recoveryCopyCount: 0,
  revision: 7,
  state: "draft",
  deliveryClass: "normal",
  createdAt: FIXTURE_NOW,
  updatedAt: FIXTURE_NOW,
});

// What `present` stored: the reference and the provider's label, as the chat and its context box draw them.
const presented = {
  type: "mail.draft",
  id: "Draft1",
  title,
  preview: "An Carla Berger · 1 Anhang",
  revision: "7",
  href: "/app/mail/Box001/compose/Draft1",
  frameHref: "/app/mail/Box001/compose/Draft1/panel",
};
const turn = FIXTURE_MESSAGES[3]!;
const step = (seq: number, message: unknown) => ({
  ...turn,
  id: `m${seq}`,
  shortId: `m${seq}`,
  seq,
  message: message as (typeof FIXTURE_MESSAGES)[number]["message"],
  stopReason: null,
  loopDoneReason: null,
});
const messages = [
  ...FIXTURE_MESSAGES.slice(0, 3),
  step(4, {
    role: "assistant",
    content: [
      { type: "text", text: "Ich lege die Rückfrage als Entwurf in Mail an." },
      { type: "tool_call", id: "present-1", name: "present", args: { ref: { type: "mail.draft", id: "Draft1" } } },
    ],
  }),
  step(5, { role: "tool_result", callId: "present-1", name: "present", result: { resource: presented } }),
  {
    ...step(6, { role: "assistant", content: [{ type: "text", text: "Der Entwurf liegt rechts. Prüfe ihn und sende ihn von dort." }] }),
    stopReason: "stop",
    loopDoneReason: "stop",
  },
].map((entry) => ({ ...entry, conversationId: chatId }));
const tabKey = JSON.stringify(["resource", chatId, "mail.draft", "Draft1"]);
const tabs = (): ChatWorkspaceSnapshot => ({
  revision: 1,
  state: { tabs: [{ id: "res-1", key: tabKey, title }], layout: null, front: "res-1" },
});
const context = {
  chatId,
  viewerUserId: "user-mira",
  now: FIXTURE_NOW,
  timeZone: "Europe/Berlin",
  results: [
    {
      key: "resource:mail.draft:Draft1",
      kind: "resource" as const,
      title,
      description: "Mail-Entwurf an Carla Berger",
      icon: "mail",
      deliveredAt: FIXTURE_NOW,
      turnId: "turn4",
      callId: "present-1",
      messageSeq: 5,
      resource: { type: "mail.draft", id: "Draft1" },
    },
  ],
  resultsTruncated: false,
  files: [],
  fileCount: 0,
  working: { groups: [], groupCount: 0, looseFiles: [], count: 0, bytes: 0 },
  storage: { usedBytes: 0, maxBytes: 104_857_600 },
  sources: [],
  sourceCount: 0,
  sourceCursor: null,
  skills: [],
  memories: [],
  runCount: 0,
  runs: [],
};
// One model the person may use, so the composer below the chat is ready as on a configured Cloud.
const models = [
  {
    id: "standard",
    label: "Standard",
    description: "Für den Alltag",
    icon: { kind: "mark", text: "AI", color: "0" },
    classes: ["balanced"],
  },
];
const props = () => {
  const conversations = fixtureConversations("usual");
  const open = conversations.find((conversation) => conversation.id === chatId)!;
  return {
    embedded: false,
    userId: "user-mira",
    cloudUrl: "",
    status: {
      ok: true,
      enabled: true,
      status: "ok",
      selection: null,
      effectiveDefault: { class: "balanced" },
      classes: [{ class: "balanced", variantId: "standard" }],
      visionModelConfigured: false,
      error: null,
      options: models,
    },
    models,
    timeZone: "Europe/Berlin",
    renderedAt: FIXTURE_NOW,
    initialLiveCursor: "s6t.cloud-live-core.0",
    initialConversations: conversations,
    initialCounts: { unread: 0, needsAttention: 0, places: { total: 0, unread: 0, needsAttention: 0 }, hasArchived: false },
    initialDoneCount: conversations.filter((conversation) => conversation.isDone).length,
    initialPlaceChats: { total: 0, items: [] },
    initialQuestions: { items: [], count: 0 },
    initialConversationId: chatId,
    initialArtifactPath: null,
    initialWorkspaceHref: `/app/assistant?conversation=${chatId}`,
    initialDetail: { conversation: open, messages, hasMoreMessages: false, activeTurn: null, timeline: [] },
    initialContext: context,
    initialTabs: { chatId, snapshot: stored },
    projects: fixtureProjects("usual"),
    initialProject: null,
    initialProjectChats: null,
    initialProjectContext: null,
    approvals: { page: { items: [], nextCursor: null, count: 0, elsewhere: 0 }, open: false },
    code: { has: true, open: false },
    initialCodeBlock: null,
  };
};
const app = {
  appId: "mail",
  appName: "Mail",
  appIcon: "ti ti-mail",
  appDescription: "Mail provider",
  manifest: compileCapabilities(
    "mail",
    defineCapabilities({
      protocolVersion: 2,
      types: { draft: { title: "Draft", description: "Mail draft", reader: "draft.read" } },
      queries: {
        "draft.read": {
          title: "Read draft",
          description: "Read current draft",
          input: z.object({ id: z.string().describe("Draft ID") }).strict(),
          data: z.unknown(),
          openWorld: false,
          run: async () => ok({ data: {} }),
        },
      },
      actions: {},
    }),
  ),
};

let draft = initial();
let stored = tabs();
const sends: Array<Record<string, unknown>> = [];
// Mail's server clock: the fixture's time, moving on as the test runs (the panel counts Undo from it)
const started = performance.now();
const serverNow = () => Date.parse(FIXTURE_NOW) + Math.round(performance.now() - started);
const unanswered: string[] = [];
let server: ReturnType<typeof Bun.serve>;
let browser: Browser;
let script: string;
let css: string;
let composer: string;
let mailCss: string;

const compileCss = async (entries: string[]) => {
  const tailwind = (await import(Bun.resolveSync("bun-plugin-tailwind", cloud))).default;
  return Promise.all(
    entries.map(async (path) => {
      const output = await Bun.build({ entrypoints: [path], plugins: [tailwind] });
      if (!output.success) throw new AggregateError(output.logs, `Could not compile ${path}.`);
      return output.outputs[0]!.text();
    }),
  );
};
const fonts = ["onest.css", "tabler.css"]
  .map((file) => readFileSync(resolve(ui, "dist", file), "utf8").replace(/url\((["']?)(?:\.\/)?(?!data:|https?:)/g, "url($1/ui/"))
  .join("\n");
const page = (lang: string, body: string, head = "") =>
  new Response(
    `<!doctype html><html lang="${lang}" class="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${head}</head>${body}</html>`,
    { headers: { "content-type": "text/html; charset=utf-8" } },
  );

beforeAll(async () => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  // The live stream never connects in a picture of the page.
  const live = "export const liveConnection = () => ({ subscribe: () => ({ close() {} }) });\n";
  const build = await Bun.build({
    entrypoints: [assistant],
    files: { [fakeLive]: live },
    target: "browser",
    format: "esm",
    conditions: ["browser"],
    plugins: [
      {
        name: "mail-draft-shell",
        setup(builder) {
          builder.onResolve({ filter: /\/browser\/live$/ }, (args) =>
            args.path === "@k2b/cloud/browser/live" || resolve(dirname(args.importer), args.path) === resolve(cloud, "src/browser/live")
              ? { path: fakeLive }
              : undefined,
          );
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
  if (!build.success) throw new AggregateError(build.logs, "Could not bundle the Assistant page.");
  script = await build.outputs.find((output) => output.kind === "entry-point")!.text();
  const child = Bun.spawn(
    [
      "bun",
      resolve(import.meta.dir, "../../../../assistant/src/frontend/workspace-browser-build.ts"),
      "../../../mail/src/frontend/_components/MailDraftPanel.browser-harness.tsx",
    ],
    { stdout: "pipe", stderr: "pipe" },
  );
  composer = await new Response(child.stdout).text();
  if (await child.exited) throw new Error(await new Response(child.stderr).text());
  const v2Css = readFileSync(fileURLToPath(import.meta.resolve("@k2b/ui/v2.css")), "utf8");
  const root = resolve(import.meta.dir, "../../../../../../../packages/cloud/src/styles/global.css");
  css = [
    fonts,
    "@layer properties, theme, base, components, utilities;",
    ...(await compileCss([resolve(import.meta.dir, "../../../../assistant/src/styles/app.css"), root])),
    v2Css,
  ].join("\n");
  mailCss = [
    fonts,
    "@layer properties, theme, base, components, utilities;",
    ...(await compileCss([resolve(import.meta.dir, "../../styles/app.css"), root])),
  ].join("\n");
  if (shots) mkdirSync(shots, { recursive: true });
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      const path = url.pathname;
      const method = request.method;
      if (path === "/app/assistant") {
        const harness = { locale: "de", props: props() };
        const colors = [appAccentStyle(plum), appV2InkStyle(plum)].filter(Boolean).join(";");
        return page(
          "de",
          `<body class="k2b-ui app-accent-scope" data-k2b-primary="ai" style="margin:0;${colors}"><div id="root"></div>` +
            `<script>window.assistantV2Harness = ${JSON.stringify(harness).replace(/</g, "\\u003c")};</script>` +
            `<script type="module" src="/harness.js"></script></body>`,
          '<link rel="stylesheet" href="/harness.css">',
        );
      }
      // Mail's provider page: PanelLayout without a shell, in Mail's declared colour.
      if (path === "/app/mail/Box001/compose/Draft1/panel")
        return page(
          "de",
          `<body class="k2b-ui app-accent-scope" style="--app-accent:#0f766e"><div id="root" class="cloud-panel-page k2-ui" data-ui="v2" data-cloud-panel-page data-panel-provider="mail"></div><script type="module" src="/composer.js"></script></body>`,
          '<meta name="view-transition" content="same-origin"><link rel="stylesheet" href="/mail.css">',
        );
      if (path === "/harness.js") return new Response(script, { headers: { "content-type": "text/javascript" } });
      if (path === "/composer.js") return new Response(composer, { headers: { "content-type": "text/javascript" } });
      if (path === "/harness.css") return new Response(css, { headers: { "content-type": "text/css" } });
      if (path === "/mail.css") return new Response(mailCss, { headers: { "content-type": "text/css" } });
      if (path.startsWith("/ui/")) return new Response(Bun.file(resolve(ui, "dist", path.slice(4))));
      if (path === "/branding/logo")
        return new Response(
          '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="9" fill="#0b0b0c"/><text x="16" y="21" text-anchor="middle" font-family="Onest, system-ui, sans-serif" font-size="14" font-weight="600" fill="#ffffff">C</text></svg>',
          { headers: { "content-type": "image/svg+xml" } },
        );
      // Mail's own API, as in MailDraftPanel.browser.test.ts.
      if (path === "/fixture-draft") return Response.json(draft);
      if (path === "/fixture-delivery") return Response.json({ delivery: null, now: serverNow() });
      if (path === "/api/capabilities/v1/catalog") return Response.json({ protocolVersion: 2, apps: [app], page: { hasMore: false } });
      if (path === "/api/capabilities/v1/queries/mail/draft.read")
        return Response.json({
          data: {},
          refs: [{ type: "mail.draft", id: "Draft1", title: draft.subject, preview: presented.preview, revision: String(draft.revision) }],
          links: [
            { rel: "open", href: presented.href },
            { rel: "frame", href: presented.frameHref },
          ],
        });
      if (path.startsWith("/api/mail/") || path.includes("/drafts/") || path.includes("/scheduled-sends/")) {
        if (path.endsWith("/lease"))
          return Response.json({
            token: "lease",
            holder: { kind: "user", id: "Usr001", displayName: "Mira Sander", avatarHash: null },
            own: true,
            acquiredAt: FIXTURE_NOW,
            expiresAt: "2026-11-26T10:30:00.000Z",
          });
        if (path.endsWith("/compose-preview"))
          return Response.json({ html: `<p>${draft.body}</p>`, text: draft.body, formattingWarnings: [] });
        if (path.endsWith("/recipient-suggestions")) return Response.json({ items: [] });
        if (path.endsWith("/drafts/Draft1")) {
          if (method === "PUT") {
            const input = z.object({ expectedRevision: z.number(), draft: draftEditableContentInputSchema }).parse(await request.json());
            if (input.expectedRevision !== draft.revision)
              return Response.json({ code: "CONFLICT", message: "Draft changed" }, { status: 409 });
            draft = { ...draft, ...input.draft, suggestion: false, suggestedBy: null, revision: draft.revision + 1 };
          }
          return Response.json(draft);
        }
        if (path.endsWith("/safety-review")) return Response.json({ contentHash: "a".repeat(64), warnings: [] });
        if (path.endsWith("/commands")) {
          sends.push((await request.json()) as Record<string, unknown>);
          return Response.json({
            result: { outboxSubmissionId: "Sub001", conversationId: "Con001", undoUntil: new Date(serverNow() + 20_000).toISOString() },
          });
        }
        if (path.endsWith("/scheduled-sends/Sub001/cancel")) return Response.json({ draftId: draft.id });
      }
      // The Assistant's own API, as the page asks it while the chat is open.
      if (path === `/api/assistant/workspace/conversations/${chatId}/tabs`) {
        if (method === "PUT") {
          const input = (await request.json()) as SaveChatWorkspaceInput;
          stored = { state: input.state, revision: input.revision + 1 };
          return Response.json({ conflict: false, revision: stored.revision });
        }
        return Response.json(stored);
      }
      if (path === `/api/assistant/workspace/conversations/${chatId}/context`) return Response.json(context);
      if (/^\/api\/assistant\/workspace\/projects\/\w+\/context$/.test(path))
        return Response.json({ projectId: path.split("/")[5], knowledge: [], files: [], references: [], skills: { items: [] } });
      const chat = `/api/ai/conversations/${chatId}`;
      if (path === chat && method === "GET") {
        const open = fixtureConversations("usual").find((conversation) => conversation.id === chatId)!;
        return Response.json({ conversation: open, messages, hasMoreMessages: false, activeTurn: null, timeline: [] });
      }
      // A quiet stream: it stays open and sends nothing while the picture is taken.
      if (path === `${chat}/stream`) return new Response(new ReadableStream({}), { headers: { "content-type": "text/event-stream" } });
      if (path === `${chat}/viewed`) return Response.json({});
      if (path === `${chat}/queue` || path === `${chat}/timeline`) return Response.json([]);
      if (path === `${chat}/dictations`) return Response.json({ items: [], nextCursor: null });
      const quiet: Record<string, unknown> = {
        "/api/ai/resources/recent": { resources: [] },
        "/api/ai/quotas": { enabled: false, balances: [] },
        "/api/approvals/counts": { total: 0, apps: {} },
        "/api/assistant/workspace/web-reader": { available: false },
        "/api/apps/badges": { total: 0, apps: {} },
      };
      if (path in quiet) return Response.json(quiet[path]);
      unanswered.push(`${method} ${path}`);
      return Response.json({ code: "NOT_FOUND", message: `Unexpected ${method} ${path}` }, { status: 404 });
    },
  });
  browser = await launchBrowser({ serveShellCatalog: true });
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
  server?.stop(true);
});

for (const [width, height] of [
  [1440, 900],
  [390, 844],
] as const)
  test(
    `at ${width}px Gustav's page in the shell opens the presented Mail draft beside the chat, and it sends from there with Undo`,
    async () => {
      draft = initial();
      // Wide screens restore the tab the person left open beside the chat; on the phone the person taps the result.
      stored = width === 1440 ? tabs() : { revision: 0, state: { tabs: [], layout: null, front: null } };
      sends.length = 0;
      unanswered.length = 0;
      const context = await browser.newContext({
        viewport: { width, height },
        deviceScaleFactor: 1,
        isMobile: width < 600,
        hasTouch: width < 600,
        reducedMotion: "reduce",
        colorScheme: "light",
        locale: "de",
        timezoneId: "Europe/Berlin",
      });
      // As in a returning person's browser: without this cookie the composer's page says it is ready and then loads once more.
      await context.addCookies([{ name: "cloud.timezone", value: "Europe/Berlin", url: server.url.origin }]);
      const tab = await context.newPage();
      tab.setDefaultTimeout(5000);
      const errors = pageErrors(tab);
      const shoot = async (name: string) => {
        if (shots) await tab.screenshot({ animations: "disabled", path: `${shots}/shell-${name}-light-${width}.png` });
      };
      try {
        await tab.goto(`${server.url.origin}/app/assistant?conversation=${chatId}`);
        // The shell stands around the page: the rail of apps on wide screens, the phone's bar on a phone.
        expect(await tab.locator("[data-cloud-app-area]").count()).toBe(1);
        // The chat shows the result Gustav delivered, by the provider label `present` saved.
        const card = tab.locator(".assistant-presented-resource").filter({ hasText: title }).first();
        await card.waitFor();
        if (width !== 1440) {
          await shoot("chat");
          await tab.getByRole("button", { name: title }).first().click();
        }
        // Loading and starting the whole composer in its frame has the test's own limit, not the 5 s of a control (#6799).
        await tab.locator('.assistant-resource-tab[data-state="ready"]').waitFor({ timeout: 0 });
        const frame = tab.frameLocator(".assistant-resource-tab iframe");
        const send = frame.getByRole("button", { name: "Senden", exact: true });
        await send.waitFor();
        await frame.locator(".cloud-panel-page .mail-inline-draft[data-suggestion]").waitFor();
        // The frame holds Mail's page alone, never a second shell.
        expect(await frame.locator("[data-cloud-app-area], #cloud-panel").count()).toBe(0);
        // The pane's "…" sits at the end of the tab row: no head row of actions alone, so "Von" starts right under the tabs.
        const strip = await tab
          .locator(".k2b-panes__group")
          .filter({ has: tab.locator(".assistant-resource-tab") })
          .evaluate((group) => {
            const head = group.querySelector(".k2b-panes__head")!.getBoundingClientRect();
            const page = group.querySelector(".assistant-resource-tab iframe")!.getBoundingClientRect();
            return {
              menuInTabRow: group.querySelectorAll(".k2b-panes__head .artifact-pane__more").length,
              paneHeads: group.querySelectorAll(".artifact-pane__head").length,
              underTabs: Math.round(page.top - head.bottom),
            };
          });
        expect(strip).toEqual({ menuInTabRow: 1, paneHeads: 0, underTabs: 0 });
        expect(
          await frame
            .locator(".k2-composer-field")
            .first()
            .evaluate((row) => row.getBoundingClientRect().top),
        ).toBe(0);
        // A long recipient ("Carla Berger <c.berger@…>") ends in "…" inside its row of the frame and keeps its ×.
        const chips = await frame.locator(".mail-compose-frame").evaluate((composer) =>
          [...composer.querySelectorAll(".mail-recipient-pill-shell")].map((chip) => {
            const remove = chip.querySelector(".mail-recipient-remove")!.getBoundingClientRect();
            const row = chip.closest(".k2-composer-field")!.getBoundingClientRect();
            const chain: string[] = [];
            for (let at: Element | null = chip; at && at !== composer; at = at.parentElement)
              chain.push(`${at.className.toString().slice(0, 40)}=${Math.round(at.getBoundingClientRect().right)}`);
            return remove.width > 0 && remove.right <= row.right + 0.5 ? true : chain.join(" | ");
          }),
        );
        expect(chips.length).toBeGreaterThan(0);
        expect(chips.filter((inside) => inside !== true)).toEqual([]);
        // every row label in one type step (size, line, weight, ink), one label per row
        const labels = await frame.locator(".mail-compose-frame").evaluate((composer) =>
          [...composer.querySelectorAll(".k2-composer-field")].map((row) => {
            const label = row.querySelectorAll(".k2-composer-field-label");
            const style = getComputedStyle(label[0]!);
            return {
              count: label.length,
              type: `${style.fontSize} ${style.lineHeight} ${style.fontWeight} ${style.color}`,
            };
          }),
        );
        expect(labels.map((label) => label.count)).toEqual(labels.map(() => 1));
        expect(new Set(labels.map((label) => label.type)).size).toBe(1);
        await shoot("entwurf");
        const saved = tab.waitForResponse((response) => response.url().endsWith("/drafts/Draft1") && response.request().method() === "PUT");
        await frame.getByRole("textbox", { name: "Betreff", exact: true }).fill(`${title}: Montage und Anfahrt`);
        await saved;
        await frame.locator(".mail-inline-draft[data-suggestion]").waitFor({ state: "detached" });
        await shoot("bearbeitet");
        await send.click();
        await frame.getByRole("button", { name: "Rückgängig", exact: true }).waitFor();
        expect(sends).toHaveLength(1);
        expect(sends[0]).toMatchObject({ kind: "send", draftId: "Draft1", expectedDraftRevision: 8 });
        await shoot("gesendet");
        // Undo inside the shell's frame: Mail cancels its scheduled send and the same draft is editable again.
        const cancel = tab.waitForResponse((response) => response.url().endsWith("/scheduled-sends/Sub001/cancel"));
        await frame.getByRole("button", { name: "Rückgängig", exact: true }).click();
        expect((await cancel).ok()).toBe(true);
        // Undo opens the draft's page again in the frame, which loads the whole composer: the test's limit, not 5 s.
        await send.and(frame.locator(":enabled")).waitFor({ timeout: 0 });
        expect(await frame.getByRole("textbox", { name: "Betreff", exact: true }).inputValue()).toBe(`${title}: Montage und Anfahrt`);
        expect(sends).toHaveLength(1);
        expect(errors).toEqual([]);
        expect(unanswered).toEqual([]);
      } catch (error) {
        throw new AggregateError(
          [error, ...errors],
          `${(await tab.locator("body").textContent()) ?? "Assistant page failed"}\n${unanswered.join("\n")}`,
        );
      } finally {
        await context.close();
      }
    },
    roundtripTimeout,
  );
