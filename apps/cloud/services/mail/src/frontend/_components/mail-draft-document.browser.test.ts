import { afterAll, beforeAll, expect, test } from "bun:test";
import { basename } from "node:path";
import { createTrustedTextAwareness } from "@k2b/cloud/shared-text";
import { encoding } from "@k2b/stdlib";
import type { ServerWebSocket } from "bun";
import type { Browser, Page } from "playwright";
import { Awareness, encodeAwarenessUpdate } from "y-protocols/awareness";
import * as Y from "yjs";
import { launchBrowser, pageErrors, settled, waitInPageAsync } from "../../../../../../../packages/ui/test/browser";
import type { DraftEditableContent, MailDraft } from "../../contracts";
import { createDraftDocument, DRAFT_BODY, readDraftDocument, writeLocalDraftHeaders } from "../../lib/draft-document";
import { mailDraftDocumentMessages, mailDraftDocumentRequestSchema } from "../../lib/draft-document-protocol";
import type {} from "./mail-draft-document.browser-harness";

const base: DraftEditableContent = {
  quoteSource: null,
  senderIdentityId: "Send01",
  signatureTemplateId: null,
  to: [{ name: "Ada", address: "ada@example.test" }],
  cc: [],
  bcc: [],
  subject: "Offer",
  body: "Hello\n\n| Item | Cost |\n| --- | --- |\n| Pen | 4 |",
  format: "markdown",
  priority: "normal",
  requestDeliveryReceipt: false,
  requestReadReceipt: false,
};
const now = "2026-10-04T10:00:00.000Z";
const draft = (): MailDraft => ({
  ...base,
  signatureTemplateId: null,
  id: "Draft1",
  mailboxId: "Box001",
  conversationId: null,
  intent: "new",
  sourceMessageId: null,
  derivedFromMessageId: null,
  derivationKind: null,
  attachments: [],
  suggestion: false,
  suggestedBy: null,
  createdBy: { kind: "user", userId: "11111111-1111-4111-8111-111111111111" },
  lastEditedBy: { kind: "user", userId: "11111111-1111-4111-8111-111111111111" },
  lastEditedByDisplayName: "Ada",
  recoveryCopyCount: 0,
  revision,
  editMode: "shared",
  generation,
  state: lifecycle,
  deliveryClass: "normal",
  createdAt: now,
  updatedAt: now,
});
let document = createDraftDocument(base),
  durable = Y.encodeStateAsUpdate(document);
let generation = "1";
let revision = 1,
  seq = 1,
  saveFails = false,
  streamFull = false,
  refuseInput = false,
  lifecycle: MailDraft["state"] = "draft",
  denied = false;
let frozen: Uint8Array | null = null;
let holdAcknowledgements = false;
const pendingAcknowledgements: Uint8Array[] = [];
const requests: string[] = [];
const recoveries: { generation: string; clientId: string; state: string }[] = [];
const sockets = new Set<ServerWebSocket<{ document: boolean }>>();
const cursor = () => `s6t.fixture.${seq}`;
const snapshot = (state: Uint8Array) => {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, state);
    return { state: encoding.toBase64(state), cursor: cursor(), content: readDraftDocument(doc) };
  } finally {
    doc.destroy();
  }
};
const session = () => ({
  generation,
  revision,
  lifecycle,
  historyComplete: true,
  fresh: snapshot(Y.encodeStateAsUpdate(document)),
  durable: snapshot(durable),
  frozen: frozen && generation === "1" ? { generation: "1", revision, cursor: cursor(), state: encoding.toBase64(frozen) } : null,
});
const packet = (socket: ServerWebSocket<{ document: boolean }>, type: string, payload: unknown) =>
  socket.send(JSON.stringify({ type, payload }));
const publish = (bytes: Uint8Array) => {
  seq++;
  for (const socket of sockets)
    packet(socket, "syncPush", {
      docId: "Draft1",
      generation: "1",
      updates: [{ generation: "1", payload: encoding.toBase64(bytes), cursor: cursor() }],
    });
};
const buildHarness = async () => {
  const ui = new URL("../../../../../../../packages/ui/", import.meta.url).pathname;
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [new URL("./mail-draft-document.browser-harness.tsx", import.meta.url).pathname],
    target: "browser",
    // Split ES modules as production islands build them: a single IIFE wraps lazily loaded
    // modules and drops the initializers of side-effect-free packages such as @k2b/stdlib.
    format: "esm",
    splitting: true,
    naming: { entry: "harness.js", chunk: "[name]-[hash].js" },
    conditions: ["browser"],
    plugins: [
      {
        name: "mail-shared",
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
  if (!build.success) throw new AggregateError(build.logs, "Shared Mail browser build failed");
  return new Map<string, string>(
    await Promise.all(build.outputs.map(async (output) => [`/${basename(output.path)}`, await output.text()] as const)),
  );
};
const harness = await buildHarness();
const tailwind = (
  await import(Bun.resolveSync("bun-plugin-tailwind", new URL("../../../../../../../packages/cloud/", import.meta.url).pathname))
).default;
// The shared styles and Mail's own, so the hint under the text renders as in the app.
const cssBuilds = await Promise.all(
  [
    new URL("../../../../../../../packages/cloud/src/styles/global.css", import.meta.url).pathname,
    new URL("../../styles/app.css", import.meta.url).pathname,
  ].map((entry) => Bun.build({ entrypoints: [entry], plugins: [tailwind] })),
);
for (const build of cssBuilds) if (!build.success) throw new AggregateError(build.logs, "Mail shared CSS failed");
const css = (await Promise.all(cssBuilds.map((build) => build.outputs[0]!.text()))).join("\n");
const server = Bun.serve<{ document: boolean }>({
  hostname: "127.0.0.1",
  port: 0,
  fetch: async (request, server) => {
    const path = new URL(request.url).pathname;
    requests.push(`${request.method} ${path}`);
    if (path.endsWith("/socket") || path.includes("/live")) {
      if (server.upgrade(request, { data: { document: path.endsWith("/document/socket") } })) return;
      return new Response(null, { status: 400 });
    }
    const script = harness.get(path);
    if (script) return new Response(script, { headers: { "Content-Type": "text/javascript" } });
    if (path === "/styles.css") return new Response(css, { headers: { "Content-Type": "text/css" } });
    if (path === "/fixture/draft") return Response.json(draft());
    if (denied && path.includes("/document")) return Response.json({ message: "Zugriff entzogen" }, { status: 403 });
    if (path.endsWith("/document")) return Response.json(session());
    if (path.endsWith("/drafts/Draft1")) return Response.json(draft());
    if (path.endsWith("/snapshot")) {
      if (saveFails) return Response.json({ message: "Dauerhafte Speicherung fehlgeschlagen" }, { status: 503 });
      const body = await request.json();
      if (body.generation !== generation) return new Response(null, { status: 409 });
      durable = Y.encodeStateAsUpdate(document);
      revision++;
      return Response.json({ generation, revision, status: "saved", durable: snapshot(durable) });
    }
    if (path.endsWith("/rest")) {
      const body = await request.json();
      recoveries.push(body);
      const doc = new Y.Doc();
      try {
        Y.applyUpdate(doc, encoding.fromBase64(body.state));
        if (frozen && JSON.stringify(readDraftDocument(doc)) === JSON.stringify(snapshot(frozen).content))
          return Response.json({ status: "unchanged", durableSourceState: encoding.toBase64(frozen) });
        // An open draft keeps refused input as its own recovery copy, as Mail does for a reply.
        if (!frozen && lifecycle === "draft" && body.generation === generation)
          return Response.json({ status: "kept", draft: { ...draft(), recoveryCopyCount: 1 }, durableSourceState: body.state });
        return Response.json({
          status: "recovered",
          draft: { ...draft(), ...readDraftDocument(doc), id: "Rest01", state: "draft" },
          durableSourceState: body.state,
        });
      } finally {
        doc.destroy();
      }
    }
    return new Response(
      '<!doctype html><html class="light"><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/styles.css"></head><body class="k2b-ui"><div id="root" style="height:90vh"></div><script type="module" src="/harness.js"></script></body></html>',
      { headers: { "Content-Type": "text/html" } },
    );
  },
  websocket: {
    open(socket) {
      if (socket.data.document) sockets.add(socket);
    },
    message(socket, data) {
      if (!socket.data.document) return;
      const parsed = mailDraftDocumentRequestSchema.safeParse(JSON.parse(String(data)));
      if (!parsed.success) throw new Error(parsed.error.message);
      const { type, payload } = parsed.data;
      if (type === "replayRequest") {
        packet(socket, "syncPush", {
          docId: "Draft1",
          generation: "1",
          snapshot: true,
          updates: [{ payload: encoding.toBase64(durable), generation: "1", cursor: cursor() }],
        });
        packet(socket, "syncPush", {
          docId: "Draft1",
          generation: "1",
          updates: [{ payload: encoding.toBase64(Y.encodeStateAsUpdate(document)), generation: "1", cursor: cursor() }],
        });
        packet(socket, "replayReady", { docId: "Draft1", generation: "1", cursor: cursor(), peerId: "fixture" });
      } else if (type === "syncPublish") {
        if (refuseInput) {
          // The room's answer to input it cannot admit, e.g. a base behind the pruned log prefix.
          packet(socket, "error", {
            docId: "Draft1",
            code: "RESYNC_REQUIRED",
            message: mailDraftDocumentMessages.resolve(["de"]).t.reopen,
            reopen: true,
          });
          socket.close(1012, "RESYNC_REQUIRED");
          return;
        }
        if (streamFull) {
          packet(socket, "error", {
            docId: "Draft1",
            code: "DRAFT_DOCUMENT_STREAM_FULL",
            message: mailDraftDocumentMessages.resolve(["de"]).t.streamFull,
          });
          socket.close(1012, "DRAFT_DOCUMENT_STREAM_FULL");
          return;
        }
        const bytes = encoding.fromBase64(payload.payload);
        Y.applyUpdate(document, bytes);
        if (holdAcknowledgements) {
          pendingAcknowledgements.push(bytes);
          // Transport echo is not a retained JetStream receipt.
          packet(socket, "syncPush", { docId: "Draft1", generation: "1", updates: [{ generation: "1", payload: payload.payload }] });
        } else publish(bytes);
      }
    },
    close(socket) {
      sockets.delete(socket);
    },
  },
});
let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, 30_000);
afterAll(async () => {
  await browser?.close();
  for (const socket of sockets) socket.close();
  server.stop(true);
  document.destroy();
});
const reset = () => {
  for (const socket of sockets) socket.close();
  sockets.clear();
  document.destroy();
  document = createDraftDocument(base);
  durable = Y.encodeStateAsUpdate(document);
  generation = "1";
  revision = 1;
  seq = 1;
  saveFails = false;
  streamFull = false;
  refuseInput = false;
  denied = false;
  lifecycle = "draft";
  frozen = null;
  requests.length = 0;
  recoveries.length = 0;
  holdAcknowledgements = false;
  pendingAcknowledgements.length = 0;
};
const open = async (width = 1440) => {
  reset();
  const context = await browser.newContext({ viewport: { width, height: 900 }, hasTouch: width === 390 });
  // Pin fixture dates and deadlines. Recovery also runs while clock reads stall the device.
  await context.addInitScript((frozen: number) => {
    let stall = false;
    Date.now = () => {
      if (stall) for (const end = performance.now() + 20; performance.now() < end; );
      return frozen;
    };
    window.stallClockReads = (on) => {
      stall = on;
    };
  }, Date.parse(now));
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const errors = pageErrors(page);
  await page.goto(server.url.href);
  await page.waitForFunction(() => window.mailSharedFixture?.state()?.ready);
  await settled(page);
  return { page, context, errors };
};
const waitStored = async (page: Page, target: number) => {
  await waitInPageAsync(
    page,
    `IndexedDB holds ${target} shared drafts`,
    (expected: number) =>
      new Promise<boolean>((resolve, reject) => {
        const request = indexedDB.open("cloud-shared-text-offline");
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result,
            tx = db.transaction("drafts", "readonly"),
            count = tx.objectStore("drafts").count();
          count.onsuccess = () => resolve(count.result === expected);
          tx.oncomplete = () => db.close();
        };
      }),
    // The same limit as the page: this wait does not know its default.
    { arg: target, timeout: 10_000 },
  );
};
// Real Yjs, real provider, real WebSocket and IndexedDB, real Mail session and shared editor.
// The fixture replaces authorization/domain persistence; it does not claim server admission coverage.
test("a click stays a click when a peer writes above while the button is down", async () => {
  const { page, context, errors } = await open();
  try {
    const at = await page
      .locator(".cm-line", { hasText: "Hello" })
      .first()
      .evaluate((line) => {
        const range = globalThis.document.createRange();
        const text = globalThis.document.createTreeWalker(line, NodeFilter.SHOW_TEXT).nextNode()!;
        range.setStart(text, 3);
        range.setEnd(text, 4);
        const box = range.getBoundingClientRect();
        return { x: box.left, y: (box.top + box.bottom) / 2 };
      });
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    const vector = Y.encodeStateVector(document);
    document.getText(DRAFT_BODY).insert(0, "Dear Ada,\n\n");
    publish(Y.encodeStateAsUpdate(document, vector));
    await page.locator(".cm-line", { hasText: "Dear Ada," }).waitFor();
    await page.mouse.move(at.x + 2, at.y);
    await page.mouse.up();
    await page.keyboard.type("!");
    await page.waitForFunction(() => window.mailSharedFixture.content().body.includes("!"));
    expect(await page.evaluate(() => window.mailSharedFixture.content().body)).toBe(`Dear Ada,\n\n${base.body.replace("Hello", "Hel!lo")}`);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 20_000);

for (const width of [1440, 390])
  test(`remote body/header merge and durable save, width=${width}`, async () => {
    const { page, context, errors } = await open(width);
    try {
      if (width === 390) await page.evaluate(() => (globalThis.document.documentElement.className = "dark"));
      const editor = page.locator(".cm-content").first();
      await editor.click();
      await page.keyboard.press("Control+Home");
      holdAcknowledgements = true;
      await page.keyboard.type("Local ");
      await page.waitForFunction(() => !window.mailSharedFixture.unsent());
      await waitStored(page, 1);
      expect(await page.evaluate(() => window.mailSharedFixture.state()?.dirty)).toBe(true);
      // The save state stands once, in the composer's head; the text area holds no status of its own.
      expect(await page.locator(".k2b-ste-status").count()).toBe(0);
      const vector = Y.encodeStateVector(document);
      const before = readDraftDocument(document);
      writeLocalDraftHeaders(document, before, { ...before, subject: "Peer subject", bcc: [{ name: null, address: "peer@example.test" }] });
      document.getText(DRAFT_BODY).insert(document.getText(DRAFT_BODY).length, "\nPeer footer");
      publish(Y.encodeStateAsUpdate(document, vector));
      await page.waitForFunction(() => window.mailSharedFixture.content().subject === "Peer subject");
      expect(await page.evaluate(() => window.mailSharedFixture.content().body)).toContain("Local Hello");
      expect(await page.evaluate(() => window.mailSharedFixture.content().body)).toContain("Peer footer");
      expect(await page.evaluate(() => window.mailSharedFixture.state()?.recipientsChanged)).toBe(true);
      // A peer's retained delta does not cover our cursorless local echo.
      expect(await page.evaluate(() => window.mailSharedFixture.state()?.dirty)).toBe(true);
      // The save state stands once, in the composer's head; the text area holds no status of its own.
      expect(await page.locator(".k2b-ste-status").count()).toBe(0);
      holdAcknowledgements = false;
      for (const bytes of pendingAcknowledgements.splice(0)) publish(bytes);
      await page.waitForFunction(() => window.mailSharedFixture.state()?.dirty === false);
      await waitStored(page, 0);
      expect(revision).toBe(1); // Durable broker receipt precedes lazy SQL persistence.
      expect(requests.some((value) => value.endsWith("/snapshot"))).toBe(false);
      const writers = page.locator("[data-mail-draft-peers] button");
      expect(await writers.count()).toBe(0);
      const peer = new Awareness(document);
      peer.setLocalState({
        cursor: {
          anchor: Y.createRelativePositionFromTypeIndex(
            document.getText(DRAFT_BODY),
            document.getText(DRAFT_BODY).toString().indexOf("Pen"),
          ),
          head: Y.createRelativePositionFromTypeIndex(document.getText(DRAFT_BODY), document.getText(DRAFT_BODY).toString().indexOf("Pen")),
        },
      });
      const trusted = createTrustedTextAwareness({
        clientId: 2 ** 32 + 10,
        textName: DRAFT_BODY,
        user: { userId: "Usr002", name: "Grace", color: "#c2410c" },
      });
      const presence = trusted.publish(encodeAwarenessUpdate(peer, [document.clientID]));
      peer.destroy();
      for (const socket of sockets)
        packet(socket, "awarenessPush", {
          docId: "Draft1",
          generation: "1",
          updates: [{ generation: "1", payload: encoding.toBase64(presence), originPeerId: "peer" }],
        });
      await page.locator('.k2b-ste-cell[data-mail-peer="Grace"]').waitFor();
      await writers.waitFor();
      if (width === 390) {
        await writers.tap();
        await page.locator(".k2-pop").getByText("Grace schreibt mit").waitFor();
        await page.keyboard.press("Escape");
        await page.locator(".k2-pop").waitFor({ state: "hidden" });
      } else {
        const name = page.locator(".k2-tip").filter({ hasText: "Grace schreibt mit" });
        await writers.hover();
        await name.waitFor();
        await page.mouse.move(0, 0);
        await name.waitFor({ state: "hidden" });
        await page.getByRole("button", { name: "Speichern", exact: true }).focus();
        await page.keyboard.press("Tab");
        await name.waitFor();
        await page.keyboard.press("Escape");
      }
      await editor.click();
      await page.keyboard.press("Control+z");
      await page.waitForFunction(() => !window.mailSharedFixture.content().body.includes("Local "));
      expect(await page.evaluate(() => window.mailSharedFixture.content().body)).toContain("Peer footer");
      // A real keyboard reports Shift+Z as "Z"; Playwright keeps the given case.
      await page.keyboard.press("Control+Shift+Z");
      await page.waitForFunction(() => window.mailSharedFixture.content().body.includes("Local Hello"));
      expect(requests.filter((value) => value.includes("/lease"))).toEqual([]);
      saveFails = true;
      await page.getByRole("button", { name: "Speichern", exact: true }).click();
      await page.locator("[data-save-error]").filter({ hasText: "fehlgeschlagen" }).waitFor();
      expect(await page.evaluate(() => window.mailSharedFixture.state()?.error)).toBe(true);
      saveFails = false;
      await page.getByRole("button", { name: "Speichern", exact: true }).click();
      await page.waitForFunction(() => window.mailSharedFixture.savedRevision() === 2);
      await waitStored(page, 0);
      expect(await page.evaluate(() => window.mailSharedFixture.state()?.dirty)).toBe(false);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);

for (const width of [1440, 390])
  test(`rejected proposals offer copy, explicit discard and restoration after reload, width=${width}`, async () => {
    const { page, context, errors } = await open(width);
    try {
      if (width === 390) await page.evaluate(() => (globalThis.document.documentElement.className = "dark"));
      // WebKit grants no clipboard permissions to Playwright, so both engines record what the copy writes instead.
      await page.evaluate(() => {
        const copied: string[] = [];
        window.copiedTexts = copied;
        Object.defineProperty(navigator, "clipboard", {
          value: { writeText: async (text: string) => void copied.push(text) },
          configurable: true,
        });
      });
      const proposal = "Keep this rejected body proposal";
      expect(await page.evaluate((body) => window.mailSharedFixture.rejectProposal(body), proposal)).toBe(true);
      expect(await page.getByRole("button", { name: "Vorschlag verwerfen", exact: true }).count()).toBe(1);
      const recovery = page.getByRole("button", { name: "Vorschlag verwerfen", exact: true });
      expect(
        await recovery.evaluate((button) => {
          const notice = button.closest('[role="status"]')!;
          return notice.scrollWidth <= notice.clientWidth;
        }),
      ).toBe(true);
      // The hint's actions never overlap and each label fits its button, also as rows of two on a phone.
      expect(
        await page.locator("[data-mail-draft-hint] button").evaluateAll((buttons) => {
          const boxes = buttons.map((button) => button.getBoundingClientRect());
          const overlap = boxes.some((a, i) =>
            boxes.some(
              (b, j) => i < j && a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5,
            ),
          );
          return { overlap, clipped: buttons.some((button) => button.scrollWidth > button.clientWidth + 1) };
        }),
      ).toEqual({ overlap: false, clipped: false });
      await page.getByRole("button", { name: "Kopieren", exact: true }).click();
      await page.waitForFunction(() => (window.copiedTexts?.length ?? 0) > 0);
      expect((await page.evaluate(() => window.copiedTexts ?? [])).join("\n")).toContain(proposal);
      await page.getByRole("button", { name: "Vorschlag verwerfen", exact: true }).click();
      expect(await page.evaluate(() => window.mailSharedFixture.state()?.rejectedEdit)).toBeNull();
      expect(await page.evaluate((body) => window.mailSharedFixture.rejectProposal(body), proposal)).toBe(true);
      await page.reload();
      await page.waitForFunction(() => window.mailSharedFixture?.state()?.ready);
      await page.evaluate(() => window.stallClockReads?.(true));
      await page.getByRole("button", { name: "Vorschlag übernehmen", exact: true }).click();
      await page.waitForFunction((body) => window.mailSharedFixture.content().body === body, proposal);
      await page.evaluate(() => window.stallClockReads?.(false));
      expect(await page.evaluate(() => window.mailSharedFixture.state()?.rejectedEdit)).toBeNull();
      await page.getByRole("button", { name: "Speichern", exact: true }).click();
      await page.waitForFunction(() => window.mailSharedFixture.savedRevision() === 2);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);

test("offline input survives cleanup/reload, then closes as one stable Rest request", async () => {
  const { page, context, errors } = await open();
  try {
    await context.setOffline(true);
    for (const socket of sockets) socket.close(1012, "offline");
    await page.waitForFunction(() => !window.mailSharedFixture.state()?.connected);
    const editor = page.locator(".cm-content").first();
    await editor.click();
    await page.keyboard.press("Control+Home");
    await page.keyboard.type("Offline ");
    await page.waitForFunction(() => window.mailSharedFixture.state()?.locallySaved);
    await waitStored(page, 1);
    expect(await page.evaluate(() => window.mailSharedFixture.state()?.connected)).toBe(false);
    // Offline on a remembered device is no problem to solve: no hint under the text, the head says it.
    expect(await page.locator("[data-mail-draft-hint]").count()).toBe(0);
    // The sent boundary excludes the disconnected edit. Re-authorize on reload before reading device bytes.
    frozen = Y.encodeStateAsUpdate(document);
    durable = frozen;
    generation = "2";
    lifecycle = "draft";
    // The page goes before the network comes back: online, it would reconnect at once and hand its input over itself,
    // and the page that loads next would find none on the device to recover (#6024).
    await page.goto("about:blank");
    await context.setOffline(false);
    await page.goto(server.url.href);
    await page.waitForFunction(() => window.mailSharedFixture?.state()?.recoveryDraft?.id === "Rest01");
    expect(await page.evaluate(() => window.mailSharedFixture.content().body)).toContain("Offline Hello");
    await page.evaluate(() => window.mailSharedFixture.recover());
    expect(recoveries.length).toBeGreaterThanOrEqual(2);
    expect(new Set(recoveries.map((entry) => entry.clientId)).size).toBe(1);
    expect(recoveries.every((entry) => entry.generation === "1")).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 30_000);

test("permission loss preserves readable input; device opt-out prevents local persistence", async () => {
  const { page, context, errors } = await open();
  try {
    await page.evaluate(() => window.mailSharedFixture.remember(false));
    const editor = page.locator(".cm-content").first();
    await editor.click();
    await page.keyboard.press("Control+Home");
    await page.keyboard.type("Keep ");
    await page.waitForFunction(() => !window.mailSharedFixture.unsent());
    await waitStored(page, 0);
    denied = true;
    for (const socket of sockets) packet(socket, "error", { docId: "Draft1", code: "ACCESS_DENIED", message: "Zugriff entzogen" });
    await page.waitForFunction(() => window.mailSharedFixture.state()?.terminal);
    expect(await page.evaluate(() => window.mailSharedFixture.content().body)).toContain("Keep Hello");
    expect(await editor.getAttribute("contenteditable")).toBe("false");
    expect(await page.locator("[data-mail-draft-hint]").innerText()).toContain("Zugriff entzogen");
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 30_000);

test("a full stream keeps pending text on device and shows an error with a working retry", async () => {
  const { page, context, errors } = await open();
  try {
    streamFull = true;
    const editor = page.locator(".cm-content").first();
    await editor.click();
    await page.keyboard.press("Control+Home");
    await page.keyboard.insertText("Unsent ");
    await page.waitForFunction(() => window.mailSharedFixture.state()?.terminal && window.mailSharedFixture.state()?.error);
    expect(await page.evaluate(() => window.mailSharedFixture.content().body)).toBe(`Unsent ${base.body}`);
    expect(await page.evaluate(() => window.mailSharedFixture.unsent())).toBe(true);
    expect(await page.locator("[data-mail-draft-hint]").innerText()).toContain("Entwurfsspeicher ist voll");
    expect(readDraftDocument(document).body).toBe(base.body);
    await waitStored(page, 1);
    streamFull = false;
    await page.getByRole("button", { name: "Erneut versuchen", exact: true }).click();
    await page.waitForFunction(() => window.mailSharedFixture.state()?.ready && !window.mailSharedFixture.unsent());
    expect(readDraftDocument(document).body).toBe(`Unsent ${base.body}`);
    await page.getByRole("button", { name: "Speichern", exact: true }).click();
    await page.waitForFunction(() => window.mailSharedFixture.savedRevision() === 2);
    await waitStored(page, 0);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 30_000);

test("input the open draft refuses becomes its recovery copy once, and the reloaded draft is editable again", async () => {
  const { page, context, errors } = await open();
  try {
    refuseInput = true;
    const editor = page.locator(".cm-content").first();
    await editor.click();
    await page.keyboard.press("Control+Home");
    await page.keyboard.insertText("Refused ");
    // Recovery settles either as a recovery copy or, before the fix, failed with "Dieser Entwurf hat sich geändert …".
    const settled = () =>
      page.waitForFunction(() => {
        const state = window.mailSharedFixture?.state();
        return Boolean(
          state && ((state.ready && !window.mailSharedFixture.unsent()) || (state.terminal && (state.restCopied || state.restFailed))),
        );
      });
    await settled();
    const refusal = await page.evaluate(() => window.mailSharedFixture.state()?.message);
    await page.reload();
    await settled();
    // Before the fix the reload sent the stored input again and the room refused it again: terminal with the reopen prompt.
    expect(await page.evaluate(() => window.mailSharedFixture.state()?.terminal)).toBe(false);
    expect(await page.evaluate(() => window.mailSharedFixture.state()?.error)).toBe(false);
    expect(refusal).toContain("Wiederherstellungskopie des offenen Entwurfs");
    expect(recoveries).toHaveLength(1);
    expect(recoveries[0]?.generation).toBe("1");
    await waitStored(page, 0);
    expect(await page.evaluate(() => window.mailSharedFixture.content().body)).toBe(base.body);
    expect(await page.locator(".cm-content").first().getAttribute("contenteditable")).toBe("true");
    refuseInput = false;
    await page.locator(".cm-content").first().click();
    await page.keyboard.press("Control+Home");
    await page.keyboard.insertText("After ");
    await page.waitForFunction(() => !window.mailSharedFixture.unsent());
    expect(readDraftDocument(document).body).toBe(`After ${base.body}`);
    // One request for one refusal: the copy is idempotent and nothing loops.
    expect(recoveries).toHaveLength(1);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 30_000);

// Review screenshots of the hint under the text, only on request: MAIL_DRAFT_SCREENSHOTS=<directory>.
const screenshots = process.env.MAIL_DRAFT_SCREENSHOTS;
if (screenshots)
  test("hint review screenshots", async () => {
    const { mkdirSync } = await import("node:fs");
    const { join, resolve } = await import("node:path");
    const directory = resolve(screenshots);
    mkdirSync(directory, { recursive: true });
    for (const theme of ["light", "dark"] as const)
      for (const width of [1440, 390]) {
        const { page, context } = await open(width);
        try {
          if (theme === "dark") await page.evaluate(() => (globalThis.document.documentElement.className = "dark"));
          await page.evaluate(() => window.mailSharedFixture.remember(false));
          await page.locator("[data-mail-draft-hint]").waitFor();
          await settled(page);
          await page.screenshot({ path: join(directory, `hint-not-remembered-${theme}-${width}.png`) });
          await page.evaluate(() => window.mailSharedFixture.remember(true));
          expect(await page.evaluate((body) => window.mailSharedFixture.rejectProposal(body), "Fictional proposal text")).toBe(true);
          await page.getByRole("button", { name: "Vorschlag verwerfen", exact: true }).waitFor();
          await settled(page);
          await page.screenshot({ path: join(directory, `hint-proposal-${theme}-${width}.png`) });
        } finally {
          await context.close();
        }
      }
  }, 120_000);
