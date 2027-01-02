import { afterAll, beforeAll, expect, test } from "bun:test";
import { compileCapabilityManifest as compileCapabilities } from "@k2b/cloud/capabilities/testing";
import { defineCapabilities } from "@k2b/cloud/contracts/capabilities";
import { dates, ok } from "@k2b/stdlib";
import type { Browser, Page } from "playwright";
import { z } from "zod";
import { launchBrowser, pageErrors } from "../../../../../../../packages/ui/test/browser";
import type { ChatWorkspaceSnapshot, SaveChatWorkspaceInput } from "../../../../assistant/src/chat-workspace";
import { draftEditableContentInputSchema, type MailDraft } from "../../contracts";
import type { MailDraftPanelDelivery } from "./MailDraftPanel.island";

// The round trip loads the whole composer four times: the first open, the reload after an edit, the reload in the Undo
// window, and Retry's reopening of the draft. Four loads of 6 s and 24 s for the rest of the flow need more than 48 s.
// Each control keeps its 5 s.
const roundtripTimeout = 60_000;
const now = "2026-10-11T10:00:00.000Z";
// Pin only Date: autosave, leases, request deadlines and animation frames retain their real timers.
const pinDate = (page: Page) =>
  page.addInitScript((at) => {
    const RealDate = Date;
    globalThis.Date = new Proxy(RealDate, {
      construct: (target, args) => Reflect.construct(target, args.length ? args : [at]),
      apply: () => new RealDate(at).toString(),
      get: (target, key, receiver) => (key === "now" ? () => at : Reflect.get(target, key, receiver)),
    });
  }, Date.parse(now));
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
  to: [{ name: null, address: "recipient@example.test" }],
  cc: [{ name: null, address: "copy@example.test" }],
  bcc: [{ name: null, address: "hidden@example.test" }],
  subject: "Offer from Assistant",
  body: "Hello from a real draft",
  format: "markdown",
  priority: "normal",
  requestDeliveryReceipt: false,
  requestReadReceipt: false,
  attachments: [
    {
      id: "Att001",
      filename: "proof.txt",
      contentType: "text/plain",
      byteLength: 3,
      contentHash: "b".repeat(64),
      position: 0,
      createdAt: now,
    },
  ],
  suggestion: true,
  suggestedBy: "Gustav",
  createdBy: { kind: "user", userId: "Usr001" },
  lastEditedBy: { kind: "user", userId: "Usr001" },
  lastEditedByDisplayName: "Ada",
  recoveryCopyCount: 0,
  revision: 7,
  state: "draft",
  deliveryClass: "normal",
  createdAt: now,
  updatedAt: now,
});
let draft = initial();
const reviewRequests: unknown[] = [];
const sends: Array<Record<string, unknown>> = [];
let cancelled = false;
let cancelRequests = 0;
let cancelStarted = Promise.withResolvers<void>();
/** The next undo fails this many times before Mail reopens the draft. */
let failCancel = 0;
/** Holds Undo's answer until the test lets it go. */
let cancelAnswer: Promise<void> | null = null;
/** The draft's send as the server keeps it: the panel page brings it along when it loads. */
let delivery: MailDraftPanelDelivery | null = null;
/** A moment relative to the pinned time. */
const at = (milliseconds: number) => new Date(Date.parse(now) + milliseconds).toISOString();
let failReview = false;
let stored: ChatWorkspaceSnapshot = { revision: 0, state: { tabs: [], layout: null, front: null } };
let server: ReturnType<typeof Bun.serve>;
let browser: Browser;
const build = async (entry: string) => {
  const child = Bun.spawn(
    ["bun", new URL("../../../../assistant/src/frontend/workspace-browser-build.ts", import.meta.url).pathname, entry],
    { stdout: "pipe", stderr: "pipe" },
  );
  const code = await new Response(child.stdout).text();
  if (await child.exited) throw new Error(await new Response(child.stderr).text());
  return code;
};
const app = {
  appId: "mail",
  appName: "Mail",
  appIcon: "ti ti-mail",
  appDescription: "Mail provider",
  manifest: compileCapabilities(
    "mail",
    defineCapabilities({
      protocolVersion: 3,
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
beforeAll(async () => {
  const assistant = await build("../chat-code/resources.browser-harness.tsx");
  const composer = await build("../../../mail/src/frontend/_components/MailDraftPanel.browser-harness.tsx");
  const tailwind = (
    await import(Bun.resolveSync("bun-plugin-tailwind", new URL("../../../../../../../packages/cloud/", import.meta.url).pathname))
  ).default;
  const stylesheets = [
    "../../styles/app.css",
    "../../../../assistant/src/styles/app.css",
    "../../../../../../../packages/cloud/src/styles/global.css",
  ];
  const styles = await Promise.all(
    stylesheets.map(async (entry) => {
      const build = await Bun.build({ entrypoints: [new URL(entry, import.meta.url).pathname], plugins: [tailwind] });
      if (!build.success) throw new AggregateError(build.logs, `Styles failed: ${entry}`);
      return build.outputs[0]!.text();
    }),
  );
  const uiDist = new URL("../../../../../../../packages/ui/dist/", import.meta.url);
  const fonts = await Promise.all(
    ["onest.css", "tabler.css"].map(async (name) => (await Bun.file(new URL(name, uiDist)).text()).replaceAll("url(./", "url(/ui/")),
  );
  const css = [...fonts, "@layer properties, theme, base, components, utilities;", ...styles].join("\n");
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      const path = url.pathname;
      if (path === "/bundle.js") return new Response(assistant, { headers: { "content-type": "text/javascript" } });
      if (path === "/composer.js") return new Response(composer, { headers: { "content-type": "text/javascript" } });
      if (path === "/app.css") return new Response(css, { headers: { "content-type": "text/css" } });
      if (path.startsWith("/ui/")) return new Response(Bun.file(new URL(path.slice(4), uiDist)));
      if (path === "/workspace") {
        if (request.method === "PUT") {
          const input = (await request.json()) as SaveChatWorkspaceInput;
          stored = { state: input.state, revision: input.revision + 1 };
          return Response.json({ conflict: false, revision: stored.revision });
        }
        return Response.json(stored);
      }
      if (path === "/fixture-draft") return Response.json(draft);
      // The server's clock is the pinned time; a browser's clock may differ from it.
      if (path === "/fixture-delivery") return Response.json({ delivery, now: Date.parse(now) });
      if (path === "/api/capabilities/v1/catalog") return Response.json({ protocolVersion: 3, apps: [app], page: { hasMore: false } });
      if (path === "/api/capabilities/v1/queries/mail/draft.read")
        return Response.json({
          data: {},
          refs: [{ type: "mail.draft", id: "Draft1", title: draft.subject, preview: "Provider draft", revision: String(draft.revision) }],
          links: [
            { rel: "open", href: "/app/mail/Box001/compose/Draft1" },
            { rel: "frame", href: "/app/mail/Box001/compose/Draft1/panel" },
          ],
        });
      if (path.endsWith("/lease"))
        return Response.json({
          token: "lease",
          holder: { kind: "user", id: "Usr001", displayName: "Ada", avatarHash: null },
          own: true,
          acquiredAt: now,
          expiresAt: "2026-10-11T11:00:00.000Z",
        });
      if (path.endsWith("/compose-preview"))
        return Response.json({ html: "<p>Hello from a real draft</p>", text: draft.body, formattingWarnings: [] });
      if (path.endsWith("/recipient-suggestions")) return Response.json({ items: [] });
      if (path.endsWith("/drafts/Draft1")) {
        if (request.method === "PUT") {
          const input = z.object({ expectedRevision: z.number(), draft: draftEditableContentInputSchema }).parse(await request.json());
          if (input.expectedRevision !== draft.revision)
            return Response.json({ code: "CONFLICT", message: "Draft changed" }, { status: 409 });
          // Match the real REST update: a human edit adopts a suggested draft.
          draft = { ...draft, ...input.draft, suggestion: false, suggestedBy: null, revision: draft.revision + 1 };
        }
        return Response.json(draft);
      }
      if (path.endsWith("/safety-review")) {
        reviewRequests.push(await request.json());
        if (failReview) return Response.json({ code: "UNAVAILABLE", message: "Review temporarily unavailable" }, { status: 503 });
        return Response.json({ contentHash: "a".repeat(64), warnings: [] });
      }
      if (path.endsWith("/commands")) {
        sends.push((await request.json()) as Record<string, unknown>);
        // As Mail's send: the Undo window ends 20 s after the server queued it, by the server's clock.
        delivery = { submissionId: "Sub001", scheduledAt: null, undoUntil: at(20_000), waiting: true };
        return Response.json({ result: { outboxSubmissionId: "Sub001", conversationId: "Con001", undoUntil: delivery.undoUntil } });
      }
      if (path.endsWith("/scheduled-sends/Sub001/cancel")) {
        cancelRequests += 1;
        cancelStarted.resolve();
        await cancelAnswer;
        if (failCancel > 0) {
          failCancel -= 1;
          return Response.json({ code: "UNAVAILABLE", message: "Mail is busy right now." }, { status: 503 });
        }
        cancelled = true;
        delivery = null;
        draft = { ...draft, state: "draft" };
        return Response.json({ draftId: draft.id });
      }
      if (path.startsWith("/api/"))
        return Response.json({ code: "NOT_FOUND", message: `Unexpected ${request.method} ${path}` }, { status: 404 });
      const isComposer = path.endsWith("/panel");
      return new Response(
        `<!doctype html><html lang="en" class="light"><meta charset="utf-8"><meta name="view-transition" content="same-origin"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/app.css"><body class="k2b-ui app-accent-scope" style="--app-accent:#0f766e"><div id="root" ${isComposer ? 'class="cloud-panel-page k2-ui" data-ui="v2" data-cloud-panel-page data-panel-provider="mail"' : 'style="position:fixed;inset:0;display:flex;flex-direction:column"'}></div><script type="module" src="/${isComposer ? "composer" : "bundle"}.js"></script>`,
        { headers: { "content-type": "text/html" } },
      );
    },
  });
  browser = await launchBrowser({ serveShellCatalog: true });
}, 120_000);
afterAll(async () => {
  await browser?.close();
  server?.stop(true);
});

// The resource tab shows the composer's frame once the composer says that it is ready. Loading and starting the whole
// composer has the test's own limit, not the 5 s of a control (#6799).
const composerReady = (page: Page) => page.locator('.assistant-resource-tab[data-state="ready"]').waitFor({ timeout: 0 });

// Gustav opens a provider document first. Wait for that handoff separately from mounting the editor inside it.
const openDraft = async (page: Page) => {
  await pinDate(page);
  // As in a returning person's browser: without this cookie the composer's page says it is ready and then loads once more.
  const timeZone = await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
  await page.context().addCookies([{ name: "cloud.timezone", value: timeZone, url: server.url.href }]);
  await page.goto(`${server.url.href}?resource=mail.draft&resourceId=Draft1`);
  await page.getByRole("button", { name: draft.subject }).click();
  await composerReady(page);
  const frame = page.frameLocator(".assistant-resource-tab iframe");
  await frame.locator('[data-cloud-panel-page][data-panel-provider="mail"]').waitFor({ state: "attached" });
  return frame;
};

// The toolbar wraps on phones so that all four formatting actions stay directly accessible.
for (const width of [1440, 390, 320])
  test(
    `at ${width}px an Assistant result opens Mail's own draft, reviews its revision/hash and sends through the existing command with Undo`,
    async () => {
      draft = initial();
      reviewRequests.length = 0;
      sends.length = 0;
      cancelled = false;
      cancelRequests = 0;
      cancelAnswer = null;
      delivery = null;
      failCancel = 0;
      failReview = false;
      stored = { revision: 0, state: { tabs: [], layout: null, front: null } };
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      page.setDefaultTimeout(5000);
      const errors = pageErrors(page);
      try {
        const frame = await openDraft(page);
        await frame.getByRole("button", { name: "Send", exact: true }).waitFor();
        // Send can appear before the reactive suggestion attribute is committed.
        // Measure the suggestion layout itself, rather than a different control’s readiness.
        await frame.locator(".cloud-panel-page .mail-inline-draft[data-suggestion]").waitFor();
        const subjectEdge = await frame
          .getByRole("textbox", { name: "Subject", exact: true })
          .evaluate((field) => field.getBoundingClientRect().left);
        expect(subjectEdge).toBeGreaterThanOrEqual(16);
        const fill = await frame.getByRole("button", { name: "Send", exact: true }).evaluate((button) => {
          const canvas = document.createElement("canvas");
          canvas.width = canvas.height = 1;
          const context = canvas.getContext("2d")!;
          const pixel = (color: string) => {
            context.clearRect(0, 0, 1, 1);
            context.fillStyle = color;
            context.fillRect(0, 0, 1, 1);
            return Array.from(context.getImageData(0, 0, 1, 1).data);
          };
          const luminance = (rgb: number[]) =>
            rgb
              .slice(0, 3)
              .map((channel) => {
                const s = channel / 255;
                return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
              })
              .reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index]!, 0);
          const style = getComputedStyle(button);
          const background = pixel(style.backgroundColor);
          const foreground = pixel(style.color);
          const a = luminance(background);
          const b = luminance(foreground);
          return { alpha: background[3], contrast: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) };
        });
        expect(fill.alpha).toBe(255);
        expect(fill.contrast).toBeGreaterThanOrEqual(4.5);
        expect(await frame.locator("#cloud-panel, #cloud-canvas").count()).toBe(0);
        expect(await frame.locator("body").textContent()).toContain("proof.txt");
        // The draft stands in the compose mockup's frame ("Neue Nachricht"), as a new message's window draws it: rows
        // From, To, Cc, Bcc and Subject on one label column, the text, and the bar on the panel's bottom edge. The panel's
        // text edge is 16 px at every width; the composer takes it from the panel.
        await frame.getByRole("textbox", { name: "Message body", exact: true }).waitFor();
        const framed = await frame.locator(".mail-inline-draft").evaluate((composer) => {
          const rows = [...composer.querySelectorAll(".k2-composer-field")];
          const foot = composer.querySelector(".k2-composer-foot")!;
          const visible = (element: Element) => element.getClientRects().length > 0;
          const tools = [...foot.querySelectorAll(".k2-composer-tools button")].filter(visible);
          const send = [...foot.querySelectorAll("button")].find((button) => button.textContent?.trim() === "Send")!;
          const options = () => foot.querySelector<HTMLButtonElement>('button[aria-label="More send options"]')!;
          return {
            labels: rows.map((row) => row.querySelector(".k2-composer-field-label")!.textContent),
            // every label in one type step: size, line, weight and ink; one label per row, drawn once
            labelType: [
              ...new Set(
                rows.map((row) => {
                  const label = row.querySelector(".k2-composer-field-label")!;
                  const style = getComputedStyle(label);
                  return `${style.fontSize} ${style.lineHeight} ${style.fontWeight} ${style.color} ${style.fontSynthesis} ${style.webkitTextStrokeWidth} ${style.textShadow}`;
                }),
              ),
            ],
            labelsPerRow: rows.map((row) => row.querySelectorAll(".k2-composer-field-label").length),
            left: [
              ...rows.map((row) => row.querySelector(".k2-composer-field-label")!),
              composer.querySelector('[role="textbox"][aria-label="Message body"]')!,
              ...composer.querySelectorAll('.mail-compose-content [role="listitem"]'),
            ].map((element) => element.getBoundingClientRect().left),
            footBottom: window.innerHeight - foot.getBoundingClientRect().bottom,
            footHeight: Math.round(foot.getBoundingClientRect().height),
            sendRoomBelow: foot.getBoundingClientRect().bottom - send.getBoundingClientRect().bottom,
            sendRight: window.innerWidth - send.getBoundingClientRect().right,
            tools: tools.map((button) => button.getAttribute("aria-label") ?? button.textContent?.trim()),
            // Ordinary saves stay silent. A visible status must fit alongside the tools and Send.
            saved: foot.querySelector('.mail-compose-window-status[data-mail-save-status="saved"]')?.textContent?.trim(),
            inBar: (() => {
              const bar = foot.getBoundingClientRect();
              const status = foot.querySelector(".mail-compose-window-status")!;
              const parts = [...tools, ...(status.hasChildNodes() ? [status] : []), send, options()].map((part) =>
                part.getBoundingClientRect(),
              );
              const inside = parts.every(
                (part) =>
                  part.width > 0 &&
                  part.left >= bar.left - 0.5 &&
                  part.right <= bar.right + 0.5 &&
                  part.top >= bar.top - 0.5 &&
                  part.bottom <= bar.bottom + 0.5,
              );
              const overlaps = parts.some((part, index) =>
                parts
                  .slice(index + 1)
                  .some(
                    (other) =>
                      part.left < other.right - 0.5 &&
                      other.left < part.right - 0.5 &&
                      part.top < other.bottom - 0.5 &&
                      other.top < part.bottom - 0.5,
                  ),
              );
              return {
                inside,
                overlaps,
                sendWidth: Math.round(send.getBoundingClientRect().width),
                sendScroll: send.scrollWidth - send.clientWidth,
              };
            })(),
            sideways: document.documentElement.scrollWidth - window.innerWidth,
            // Send later waits in Send's menu: the chevron beside Send, no button of its own in the bar
            later: {
              width: Math.round(options().getBoundingClientRect().width),
              name: options().getAttribute("aria-label"),
              button: [...foot.querySelectorAll("button")].some((each) => each.textContent?.includes("Send later")),
            },
            // a long recipient ends in "…" inside its row, its × still there
            chipsInside: [...composer.querySelectorAll(".mail-recipient-pill-shell")].map((chip) => {
              const remove = chip.querySelector(".mail-recipient-remove")!.getBoundingClientRect();
              const row = chip.closest(".k2-composer-field")!.getBoundingClientRect();
              const chain: string[] = [];
              for (let at: Element | null = chip; at && at !== composer; at = at.parentElement)
                chain.push(`${at.className.toString().slice(0, 40)}=${Math.round(at.getBoundingClientRect().right)}`);
              return remove.width > 0 && remove.right <= row.right + 0.5 ? true : chain.join(" | ");
            }),
            // who suggested it stays on one line
            suggestedByLines: (() => {
              const range = document.createRange();
              range.selectNodeContents(composer.querySelector("[data-mail-reply-suggestion] strong")!.firstChild!);
              return new Set([...range.getClientRects()].map((line) => Math.round(line.top))).size;
            })(),
          };
        });
        expect(framed.chipsInside.filter((inside) => inside !== true)).toEqual([]);
        // one Send with its chevron at every width; Send later is in the chevron's menu (cloud-dev/mail-v3-study v3, V8)
        expect(framed.later).toEqual({ width: expect.any(Number), name: "More send options", button: false });
        expect(framed.later.width).toBeLessThanOrEqual(32);
        expect(framed.suggestedByLines).toBe(1);
        expect(framed.labels).toEqual(["From", "To", "Cc", "Bcc", "Subject"]);
        expect(framed.labelType).toHaveLength(1);
        expect(framed.labelsPerRow).toEqual([1, 1, 1, 1, 1]);
        // the five labels, the text and the attachment on the 16 px edge
        expect(framed.left).toHaveLength(7);
        for (const edge of framed.left) expect(edge).toBeCloseTo(16, 0);
        expect(Math.abs(framed.footBottom)).toBeLessThan(1);
        expect(framed.sendRight).toBeGreaterThanOrEqual(0);
        expect(framed.tools).toEqual([
          "Bold",
          "Italic",
          "Bulleted list",
          "Insert link",
          "Attach files",
          expect.stringContaining("ignature"),
          "Discard draft",
          "More",
        ]);
        expect(framed.saved).toBe("");
        expect(framed.inBar).toEqual({ inside: true, overlaps: false, sendWidth: expect.any(Number), sendScroll: 0 });
        expect(framed.inBar.sendWidth).toBeGreaterThan(60);
        // Keep room for the focus ring and limit the toolbar to two rows on a phone.
        expect(framed.sendRoomBelow).toBeGreaterThanOrEqual(4);
        expect(framed.footHeight).toBe(width === 1440 ? 52 : 88);
        expect(framed.sideways).toBe(0);
        // The phone heading for the conversation history below a reply has no entries under a standalone draft.
        expect(await frame.locator(".mail-inline-draft").evaluate((composer) => getComputedStyle(composer, "::after").content)).toBe(
          "none",
        );
        // Gustav's suggestion says so above the text, as in a window
        expect(await frame.locator("[data-mail-reply-suggestion]").count()).toBe(1);
        if (process.env.ASSISTANT_SCREENSHOT_DIR)
          await page.screenshot({ animations: "disabled", path: `${process.env.ASSISTANT_SCREENSHOT_DIR}/mail-draft-light-${width}.png` });
        const saved = page.waitForResponse(
          (response) => response.url().endsWith("/drafts/Draft1") && response.request().method() === "PUT",
        );
        await frame.getByRole("textbox", { name: "Subject", exact: true }).fill("Reviewed offer");
        await saved;
        // The browser drops its copy of the input after the answer, and the composer says "saved" only after that.
        // A reload before it would restore the copy, and the notice about it would lie over Send.
        await frame.locator('.mail-compose-window-status[data-mail-save-status="saved"]').waitFor({ state: "attached" });
        await page.reload();
        await composerReady(page);
        await frame.getByRole("button", { name: "Send", exact: true }).waitFor();
        expect(await frame.getByRole("textbox", { name: "Subject", exact: true }).inputValue()).toBe("Reviewed offer");
        expect(await frame.locator(".mail-inline-draft[data-suggestion]").count()).toBe(0);
        const review = page.waitForResponse((response) => response.url().endsWith("/safety-review"));
        await frame.getByRole("button", { name: "Send", exact: true }).click();
        await review;
        await frame.getByRole("button", { name: "Undo", exact: true }).waitFor();
        expect(reviewRequests).toEqual([{ expectedRevision: 8 }]);
        expect(sends).toHaveLength(1);
        expect(sends[0]).toMatchObject({
          kind: "send",
          draftId: "Draft1",
          expectedDraftRevision: 8,
          expectedContentHash: "a".repeat(64),
          senderIdentityId: "Send01",
        });
        expect(draft).toMatchObject({
          cc: [{ address: "copy@example.test", name: null }],
          bcc: [{ address: "hidden@example.test", name: null }],
          attachments: [{ id: "Att001" }],
        });
        // The panel's states are UI v2: the sent state is v2's Empty, in the middle of the whole frame, and it is the one
        // confirmation: the seconds left, Undo and the way to the current draft, with no toast over it that repeats its
        // words. A failed Undo is a v2 Notice whose Retry reopens the same draft; never v1's Placeholder or NoticeCard.
        const sent = frame.locator('[data-k2-part="Empty"][data-fill]');
        await sent.getByText(/^The message goes out in \d+ s\.$/).waitFor();
        expect(await sent.getByRole("heading").count()).toBe(0);
        expect(await sent.getByRole("link", { name: "Show the current draft", exact: true }).getAttribute("href")).toBe("/app/mail/Box001");
        expect(await sent.getByRole("button", { name: "Undo", exact: true }).count()).toBe(1);
        expect(await frame.getByText("Sending", { exact: true }).count()).toBe(0);
        expect(await frame.locator(".k2b-placeholder, .k2b-notice-card").count()).toBe(0);
        const place = await sent.evaluate((state) => {
          const sign = state.querySelector('[data-k2-part="Illustration"][data-name="inbox"]')!.getBoundingClientRect();
          const box = state.getBoundingClientRect();
          return { across: sign.left + sign.width / 2 - window.innerWidth / 2, top: box.top, bottom: window.innerHeight - box.bottom };
        });
        expect(Math.abs(place.across)).toBeLessThan(1);
        expect(place.top).toBeLessThan(1);
        expect(Math.abs(place.bottom)).toBeLessThan(1);
        // A reload in the Undo window returns to the same state: the page brings the server's deadline along.
        await page.reload();
        await composerReady(page);
        await sent.getByText("The message goes out in 20 s.", { exact: true }).waitFor();
        expect(await sent.getByRole("button", { name: "Undo", exact: true }).count()).toBe(1);
        expect(await frame.getByRole("button", { name: "Send", exact: true }).count()).toBe(0);
        if (process.env.ASSISTANT_SCREENSHOT_DIR)
          await page.screenshot({
            animations: "disabled",
            path: `${process.env.ASSISTANT_SCREENSHOT_DIR}/mail-draft-sent-light-${width}.png`,
          });
        failCancel = 1;
        await frame.getByRole("button", { name: "Undo", exact: true }).click();
        const failed = frame.locator('[data-k2-part="Notice"]');
        await failed.getByText("Mail is busy right now.", { exact: true }).waitFor();
        expect(cancelled).toBe(false);
        if (process.env.ASSISTANT_SCREENSHOT_DIR)
          await page.screenshot({
            animations: "disabled",
            path: `${process.env.ASSISTANT_SCREENSHOT_DIR}/mail-draft-reopen-failed-light-${width}.png`,
          });
        await failed.getByRole("button", { name: "Retry", exact: true }).click();
        // Undo opens the draft's page again in the frame, which loads the whole composer: the test's limit, not 5 s.
        await frame.getByRole("button", { name: "Send", exact: true }).waitFor({ timeout: 0 });
        await frame.getByRole("textbox", { name: "Message body", exact: true }).waitFor();
        expect(cancelled).toBe(true);
        expect(sends).toHaveLength(1);
        if (process.env.ASSISTANT_SCREENSHOT_DIR) {
          await frame.getByRole("button", { name: "Send", exact: true }).and(frame.locator(":enabled")).waitFor();
          await page.screenshot({
            animations: "disabled",
            path: `${process.env.ASSISTANT_SCREENSHOT_DIR}/mail-draft-undo-light-${width}.png`,
          });
        }
        expect(errors).toEqual([]);
      } catch (error) {
        throw new AggregateError([error, ...errors], (await page.locator("body").textContent()) ?? "Mail provider failed");
      } finally {
        await page.close();
      }
    },
    roundtripTimeout,
  );

// The panel's draft still moves into its own window, as before the v2 frame: "In its own window" in the bar's "More".
test(
  "the panel's More menu moves the draft into its own window",
  async () => {
    draft = initial();
    delivery = null;
    failReview = false;
    stored = { revision: 0, state: { tabs: [], layout: null, front: null } };
    const page = await browser.newPage({ viewport: { width: 390, height: 900 } });
    page.setDefaultTimeout(5000);
    const errors = pageErrors(page);
    try {
      const frame = await openDraft(page);
      await frame.getByRole("button", { name: "Send", exact: true }).waitFor();
      // the window the browser opens, as Mail asks for it: its address is where the draft goes
      await frame.locator("body").evaluate(() => {
        const opened: string[] = [];
        Object.assign(window, { opened });
        window.open = () =>
          ({
            name: "",
            close: () => opened.push("closed"),
            location: { replace: (href: string) => opened.push(href) },
          }) as unknown as Window;
      });
      await frame.locator(".k2-composer-foot").getByRole("button", { name: "More", exact: true }).click();
      await frame.getByRole("menuitem", { name: "In its own window" }).click();
      const opened = await frame.locator("body").evaluate(async () => {
        const opened = (window as unknown as { opened: string[] }).opened;
        // Mail saves the draft and lets go of it first, then sends the window to it
        for (let wait = 0; wait < 50 && opened.length === 0; wait++) await new Promise((done) => setTimeout(done, 100));
        return opened;
      });
      expect(opened).toEqual(["/app/mail/Box001/compose/Draft1?return=%2Fapp%2Fmail%2FBox001&window=1"]);
      expect(errors).toEqual([]);
    } catch (error) {
      throw new AggregateError([error, ...errors], (await page.locator("body").textContent()) ?? "Mail provider failed");
    } finally {
      await page.close();
    }
  },
  roundtripTimeout,
);

test(
  "a failed Mail review keeps the draft open and sends nothing until the person's safe retry",
  async () => {
    draft = initial();
    reviewRequests.length = 0;
    sends.length = 0;
    delivery = null;
    failReview = true;
    stored = { revision: 0, state: { tabs: [], layout: null, front: null } };
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    const errors = pageErrors(page);
    try {
      const frame = await openDraft(page);
      await frame.getByRole("button", { name: "Send", exact: true }).click();
      await frame.getByText("Review temporarily unavailable").first().waitFor();
      expect(sends).toHaveLength(0);
      expect(await page.locator(".assistant-resource-tab iframe").count()).toBe(1);
      failReview = false;
      await frame.getByRole("button", { name: "Send", exact: true }).click();
      await frame.getByRole("button", { name: "Undo", exact: true }).waitFor();
      expect(sends).toHaveLength(1);
      expect(reviewRequests).toEqual([{ expectedRevision: 7 }, { expectedRevision: 7 }]);
      expect(errors).toEqual([]);
    } catch (error) {
      throw new AggregateError([error, ...errors], (await page.locator("body").textContent()) ?? "Mail provider failed");
    } finally {
      await page.close();
    }
  },
  roundtripTimeout,
);

/**
 * The sent state on Mail's panel page alone, on Playwright's clock: it stands still at the pinned server time, or
 * `skew` away from it like a browser whose clock is wrong, so each case moves time itself and nothing waits.
 */
const sentPanel = async (
  sent: MailDraftPanelDelivery,
  run: (page: Page, state: ReturnType<Page["locator"]>) => Promise<void>,
  skew = 0,
) => {
  draft = { ...initial(), state: "scheduled" };
  delivery = sent;
  cancelled = false;
  cancelRequests = 0;
  cancelStarted = Promise.withResolvers<void>();
  cancelAnswer = null;
  failCancel = 0;
  const page = await browser.newPage({ viewport: { width: 390, height: 800 }, timezoneId: "UTC" });
  const panelHref = new URL("/app/mail/Box001/compose/Draft1/panel", server.url).href;
  const navigations: string[] = [];
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame()) navigations.push(frame.url());
  });
  page.setDefaultTimeout(5000);
  const errors = pageErrors(page);
  try {
    // PanelRuntime reloads once to sync a missing timezone cookie. That reload must not race clock steps.
    await page.context().addCookies([{ name: "cloud.timezone", value: "UTC", url: server.url.href }]);
    await page.clock.install({ time: Date.parse(now) + skew - 1_000 });
    await page.clock.pauseAt(Date.parse(now) + skew);
    await page.goto(panelHref);
    await page.waitForFunction(() => typeof window.unmountComposer === "function");
    const state = page.locator('[data-k2-part="Empty"][data-fill]');
    await state.waitFor();
    expect(await state.locator('[data-k2-part="Illustration"]').getAttribute("data-name")).toBe(sent.scheduledAt ? "calendar" : "inbox");
    await run(page, state);
    expect(errors).toEqual([]);
    // Only the successful Undo may reload the document, after Mail answers.
    expect(navigations).toEqual(cancelled ? [panelHref, panelHref] : [panelHref]);
  } catch (error) {
    throw new AggregateError([error, ...errors], (await page.locator("body").textContent()) ?? "Mail panel failed");
  } finally {
    await page.close();
  }
};
const undoWindow = (milliseconds: number): MailDraftPanelDelivery => ({
  submissionId: "Sub001",
  scheduledAt: null,
  undoUntil: at(milliseconds),
  waiting: true,
});

test("the countdown reads the server's deadline and ends Undo exactly when it passes", () =>
  sentPanel(undoWindow(3_000), async (page, state) => {
    await state.getByText("The message goes out in 3 s.", { exact: true }).waitFor();
    await page.clock.runFor(1_000);
    await state.getByText("The message goes out in 2 s.", { exact: true }).waitFor();
    await page.clock.runFor(1_999);
    await state.getByText("The message goes out in 1 s.", { exact: true }).waitFor();
    expect(await state.getByRole("button", { name: "Undo", exact: true }).count()).toBe(1);
    await page.clock.runFor(1);
    await state.getByText("The message is on its way. You can show the current draft.", { exact: true }).waitFor();
    expect(await state.getByRole("button", { name: "Undo", exact: true }).count()).toBe(0);
    expect(await state.getByRole("link", { name: "show the current draft", exact: true }).count()).toBe(1);
  }));

for (const skew of [60_000, -60_000])
  test(`a browser clock ${skew > 0 ? "ahead" : "behind"} by a minute counts by the server's clock and ends Undo at its deadline`, () =>
    sentPanel(
      undoWindow(3_000),
      async (page, state) => {
        await state.getByText("The message goes out in 3 s.", { exact: true }).waitFor();
        await page.clock.runFor(2_999);
        await state.getByText("The message goes out in 1 s.", { exact: true }).waitFor();
        expect(await state.getByRole("button", { name: "Undo", exact: true }).count()).toBe(1);
        await page.clock.runFor(1);
        await state.getByText("The message is on its way. You can show the current draft.", { exact: true }).waitFor();
        expect(await state.getByRole("button", { name: "Undo", exact: true }).count()).toBe(0);
      },
      skew,
    ));

test("a throttled timer never keeps Undo past the deadline: Undo reads the clock before it asks Mail", () =>
  sentPanel(undoWindow(20_000), async (page, state) => {
    await state.getByText("The message goes out in 20 s.", { exact: true }).waitFor();
    // A hidden tab's timers stay behind: the system time moves past the deadline, no timer fires.
    // playwright clock: the fake timers are the subject; the time jumps while no timer fires
    await page.clock.setSystemTime(Date.parse(now) + 25_000);
    const undo = state.getByRole("button", { name: "Undo", exact: true });
    expect(await undo.count()).toBe(1);
    await undo.click();
    await state.getByText("The message is on its way. You can show the current draft.", { exact: true }).waitFor();
    expect(cancelRequests).toBe(0);
  }));

test("a panel shown again reads the clock at once, before any late timer", () =>
  sentPanel(undoWindow(20_000), async (page, state) => {
    await state.getByText("The message goes out in 20 s.", { exact: true }).waitFor();
    // playwright clock: the fake timers are the subject; the time jumps while no timer fires
    await page.clock.setSystemTime(Date.parse(now) + 25_000);
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await state.getByText("The message is on its way. You can show the current draft.", { exact: true }).waitFor();
    expect(await state.getByRole("button", { name: "Undo", exact: true }).count()).toBe(0);
  }));

test("a scheduled send names its time and offers Change until that time, then it is on its way", () =>
  sentPanel({ submissionId: "Sub001", scheduledAt: at(3_600_000), undoUntil: at(3_600_000), waiting: true }, async (page, state) => {
    const planned = dates.formatDateTime(at(3_600_000), { locale: "en", timeZone: "UTC" });
    await state.getByText(`The message goes out on ${planned}.`, { exact: true }).waitFor();
    expect(await state.getByRole("button", { name: "Change", exact: true }).count()).toBe(1);
    await page.clock.runFor(3_599_999);
    expect(await state.getByRole("button", { name: "Change", exact: true }).count()).toBe(1);
    await page.clock.runFor(1);
    await state.getByText("The message is on its way. You can show the current draft.", { exact: true }).waitFor();
    expect(await state.getByRole("button", { name: "Change", exact: true }).count()).toBe(0);
  }));

test("a failed undo can only be retried while the message is waiting", () =>
  sentPanel(undoWindow(5_000), async (page, state) => {
    await page.route("**/scheduled-sends/*/cancel", (route) => route.fulfill({ status: 503, json: { message: "Offline" } }));
    await state.getByRole("button", { name: "Undo", exact: true }).click();
    const retry = page.getByRole("button", { name: "Retry", exact: true });
    await retry.waitFor();
    await page.clock.runFor(5_000);
    expect(await retry.count()).toBe(0);
    await state.getByRole("link", { name: "Show the current draft" }).waitFor();
  }));
test("Undo asks once: a second press and the deadline passing wait for Mail's late answer", () =>
  sentPanel(undoWindow(5_000), async (page, state) => {
    let answer = () => {};
    cancelAnswer = new Promise((resolve) => {
      answer = resolve;
    });
    const undo = state.getByRole("button", { name: "Undo", exact: true });
    await undo.click();
    await page.waitForFunction(() => document.querySelector('[data-k2-part="Empty"] button[aria-busy="true"]'));
    await cancelStarted.promise;
    await undo.dispatchEvent("click");
    await page.clock.runFor(10_000);
    expect(await undo.count()).toBe(1);
    expect(await state.getByText("The message goes out in 5 s.", { exact: true }).count()).toBe(1);
    expect(cancelRequests).toBe(1);
    await page.clock.resume();
    const reopened = page.waitForEvent("load");
    answer();
    await reopened;
    expect(cancelled).toBe(true);
    expect(cancelRequests).toBe(1);
  }));

test("leaving the panel stops its clock", () =>
  sentPanel(undoWindow(20_000), async (page, state) => {
    await state.getByText("The message goes out in 20 s.", { exact: true }).waitFor();
    await page.evaluate(() => {
      const read = Date.now;
      const reads = { count: 0 };
      Object.assign(window, { clockReads: reads });
      Date.now = () => {
        reads.count += 1;
        return read();
      };
      window.unmountComposer();
    });
    await page.clock.runFor(30_000);
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    expect(await page.evaluate(() => (window as unknown as { clockReads: { count: number } }).clockReads.count)).toBe(0);
    expect(await state.count()).toBe(0);
  }));
