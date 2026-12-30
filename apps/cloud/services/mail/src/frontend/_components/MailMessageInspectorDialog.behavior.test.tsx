import { describe, expect, test } from "bun:test";
import { isServer } from "solid-js/web";
import { createDomTestHarness } from "../../../../../../../packages/ui/test/dom";
import { imap, inspector, jmap } from "./message-inspector.test-fixture";

describe("message inspector protocol addresses", () => {
  if (isServer) {
    test.skip("runs in the dedicated browser-conditions test process", () => {});
    return;
  }

  for (const mixed of [false, true]) {
    test(`C9: renders ${mixed ? "opaque JMAP IDs alongside IMAP" : "the unchanged IMAP columns"}`, async () => {
      const dom = createDomTestHarness();
      const originalFetch = globalThis.fetch;
      globalThis.fetch = Object.assign(async () => Response.json({ ...inspector, placements: mixed ? [imap, jmap] : [imap] }), {
        preconnect: originalFetch.preconnect,
      });
      const { dialogCore } = await import("@k2b/ui");
      const { openMailMessageInspector } = await import("./MailMessageInspectorDialog");
      const result = openMailMessageInspector({ mailboxId: "Mbox01", messages: [], initialMessageId: inspector.id });
      try {
        // Allow the mocked query and dialog mount to settle before inspecting the table.
        await Bun.sleep(60);
        const table = dom.document.querySelector("table");
        expect(table, "C9: placement table loaded").not.toBeNull();
        const rows = Array.from(table?.querySelectorAll("tbody tr") ?? []).map((row) =>
          Array.from(row.querySelectorAll("td")).map((cell) => cell.textContent),
        );
        expect(rows[0]?.slice(0, 3), "C9: IMAP address").toEqual(["Inbox", "42", "10"]);
        expect(table?.querySelectorAll("th")[1]?.textContent).toBe(mixed ? "Message ID" : "UID");
        if (mixed) expect(rows[1]?.slice(0, 3), "C9: JMAP address").toEqual(["Archive", "email_alpha", "Not applicable"]);
        expect(table?.textContent, "C9: no synthetic null UID").not.toContain("null");
      } finally {
        dialogCore.close();
        await result;
        globalThis.fetch = originalFetch;
        dom.cleanup();
      }
    });
  }

  for (const found of ["by the inspector", "while the preview was read"]) {
    test(`says that an original cannot be built, found ${found}`, async () => {
      const dom = createDomTestHarness();
      const originalFetch = globalThis.fetch;
      const known = found === "by the inspector";
      const source = { byteLength: 2048, contentHash: "b".repeat(64) };
      globalThis.fetch = Object.assign(
        async (input: RequestInfo | URL) =>
          String(input instanceof Request ? input.url : input).includes("source-preview")
            ? Response.json({ code: "MESSAGE_SOURCE_UNBUILDABLE", message: "It cannot be built." }, { status: 409 })
            : Response.json({
                ...inspector,
                source: known
                  ? { ...source, available: false, exact: false, unbuildable: true }
                  : { ...source, available: true, exact: true },
              }),
        { preconnect: originalFetch.preconnect },
      );
      const { dialogCore } = await import("@k2b/ui");
      const { openMailMessageInspector } = await import("./MailMessageInspectorDialog");
      const result = openMailMessageInspector({ mailboxId: "Mbox01", messages: [], initialMessageId: inspector.id, initialTab: "source" });
      try {
        await Bun.sleep(100);
        const content = dom.document.body.textContent;
        expect(content).toContain("The original of this message cannot be built");
        expect(content).not.toContain("was not kept");
        expect(dom.document.querySelector("a[download]")).toBeNull();
      } finally {
        dialogCore.close();
        await result;
        globalThis.fetch = originalFetch;
        dom.cleanup();
      }
    });
  }
});
