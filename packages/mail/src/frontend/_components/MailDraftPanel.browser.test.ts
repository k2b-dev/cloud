import { afterAll, beforeAll, expect, test } from "bun:test";
import { compileCapabilityManifest as compileCapabilities } from "@k2b/cloud/capabilities/testing";
import { defineCapabilities } from "@k2b/cloud/contracts/capabilities";
import { ok } from "@k2b/stdlib";
import type { Browser, Page } from "playwright";
import { z } from "zod";
import type { ChatWorkspaceSnapshot, SaveChatWorkspaceInput } from "../../../../assistant/src/chat-workspace";
import { launchBrowser, pageErrors } from "../../../../ui/test/browser";
import { draftEditableContentInputSchema, type MailDraft } from "../../contracts";

// Ten WebKit runs (30 Mail cases): p50 7.802 s, p95 8.474 s, max 9.353 s.
// Max + one 5 s action budget rounds up to 15 s; individual locators retain 5 s.
const roundtripTimeout = 15_000;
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
/** The next undo fails this many times before Mail reopens the draft. */
let failCancel = 0;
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
beforeAll(async () => {
  const assistant = await build("../chat-code/resources.browser-harness.tsx");
  const composer = await build("../../../mail/src/frontend/_components/MailDraftPanel.browser-harness.tsx");
  const tailwind = (await import(Bun.resolveSync("bun-plugin-tailwind", new URL("../../../../cloud/", import.meta.url).pathname))).default;
  const stylesheets = ["../../styles/app.css", "../../../../assistant/src/styles/app.css", "../../../../../styles.css"];
  const styles = await Promise.all(
    stylesheets.map(async (entry) => {
      const build = await Bun.build({ entrypoints: [new URL(entry, import.meta.url).pathname], plugins: [tailwind] });
      if (!build.success) throw new AggregateError(build.logs, `Styles failed: ${entry}`);
      return build.outputs[0]!.text();
    }),
  );
  const uiDist = new URL("../../../../ui/dist/", import.meta.url);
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
      if (path === "/api/capabilities/v1/catalog") return Response.json({ protocolVersion: 2, apps: [app], page: { hasMore: false } });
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
        return Response.json({ result: { outboxSubmissionId: "Sub001", conversationId: "Con001" } });
      }
      if (path.endsWith("/scheduled-sends/Sub001/cancel")) {
        if (failCancel > 0) {
          failCancel -= 1;
          return Response.json({ code: "UNAVAILABLE", message: "Mail is busy right now." }, { status: 503 });
        }
        cancelled = true;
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

for (const width of [1440, 390])
  test(
    `at ${width}px an Assistant result opens Mail's own draft, reviews its revision/hash and sends through the existing command with Undo`,
    async () => {
      draft = initial();
      reviewRequests.length = 0;
      sends.length = 0;
      cancelled = false;
      failCancel = 0;
      failReview = false;
      stored = { revision: 0, state: { tabs: [], layout: null, front: null } };
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      page.setDefaultTimeout(5000);
      const errors = pageErrors(page);
      try {
        await pinDate(page);
        await page.goto(`${server.url.href}?resource=mail.draft&resourceId=Draft1`);
        await page.getByRole("button", { name: draft.subject }).click();
        const frame = page.frameLocator(".assistant-resource-tab iframe");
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
        // The inline composer normally borrows its phone inset from the Mail reader. A standalone
        // provider frame has no reader: measure the actual content, not just its wrapper's padding.
        await frame.getByRole("textbox", { name: "Message body", exact: true }).waitFor();
        const edges = await frame.locator(".mail-inline-draft").evaluate((composer) => {
          const selectors = [
            ".mail-inline-draft-head",
            ".mail-inline-draft-meta .mail-inline-draft-field-label",
            ".mail-inline-draft-rows .mail-inline-draft-field-label",
            '[role="textbox"][aria-label="Message body"]',
            '.mail-compose-content [role="listitem"]',
            ".mail-inline-draft-tools",
          ];
          return {
            to: composer.querySelector(".mail-inline-draft-head .mail-inline-draft-field-label")!.getBoundingClientRect().left,
            left: selectors.flatMap((selector) =>
              Array.from(composer.querySelectorAll(selector), (element) => element.getBoundingClientRect().left),
            ),
            right: Array.from(
              composer.querySelectorAll(".mail-inline-draft-rows .mail-recipient-control"),
              (element) => window.innerWidth - element.getBoundingClientRect().right,
            ),
          };
        });
        expect(edges.left).toHaveLength(7);
        expect(edges.right).toHaveLength(2);
        for (const edge of [...edges.left, ...edges.right]) expect(edge).toBeCloseTo(16, 0);
        // On wide screens To follows the intent in the same row; phones put it on its own row.
        if (width === 390) expect(edges.to).toBeCloseTo(16, 0);
        // The phone heading for the conversation history below a reply has no entries under a standalone draft.
        expect(await frame.locator(".mail-inline-draft").evaluate((composer) => getComputedStyle(composer, "::after").content)).toBe(
          "none",
        );
        const toolbarGap = await frame.locator(".mail-inline-draft-foot").evaluate((footer) => {
          const buttons = Array.from(footer.querySelectorAll(".mail-inline-draft-tools button")).filter(
            (button) => button.getClientRects().length > 0,
          );
          const toolsRight = Math.max(...buttons.map((button) => button.getBoundingClientRect().right));
          return footer.querySelector(".mail-inline-draft-status")!.getBoundingClientRect().left - toolsRight;
        });
        expect(toolbarGap).toBeGreaterThanOrEqual(0);
        if (process.env.ASSISTANT_SCREENSHOT_DIR)
          await page.screenshot({ animations: "disabled", path: `${process.env.ASSISTANT_SCREENSHOT_DIR}/mail-draft-light-${width}.png` });
        const saved = page.waitForResponse(
          (response) => response.url().endsWith("/drafts/Draft1") && response.request().method() === "PUT",
        );
        await frame.getByRole("textbox", { name: "Subject", exact: true }).fill("Reviewed offer");
        await saved;
        await page.reload();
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
        expect(await sent.getByRole("link", { name: "Show the current draft", exact: true }).getAttribute("href")).toBe("/app/mail/Box001");
        expect(await sent.getByRole("button", { name: "Undo", exact: true }).count()).toBe(1);
        expect(await frame.getByText("Sending", { exact: true }).count()).toBe(0);
        expect(await frame.locator(".k2b-placeholder, .k2b-notice-card").count()).toBe(0);
        const place = await sent.evaluate((state) => {
          const sign = state.querySelector(".k2-sign")!.getBoundingClientRect();
          const box = state.getBoundingClientRect();
          return { across: sign.left + sign.width / 2 - window.innerWidth / 2, top: box.top, bottom: window.innerHeight - box.bottom };
        });
        expect(Math.abs(place.across)).toBeLessThan(1);
        expect(place.top).toBeLessThan(1);
        expect(Math.abs(place.bottom)).toBeLessThan(1);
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
        await frame.getByRole("button", { name: "Send", exact: true }).waitFor();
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

test(
  "a failed Mail review keeps the draft open and sends nothing until the person's safe retry",
  async () => {
    draft = initial();
    reviewRequests.length = 0;
    sends.length = 0;
    failReview = true;
    stored = { revision: 0, state: { tabs: [], layout: null, front: null } };
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    const errors = pageErrors(page);
    try {
      await pinDate(page);
      await page.goto(`${server.url.href}?resource=mail.draft&resourceId=Draft1`);
      await page.getByRole("button", { name: draft.subject }).click();
      const frame = page.frameLocator(".assistant-resource-tab iframe");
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
