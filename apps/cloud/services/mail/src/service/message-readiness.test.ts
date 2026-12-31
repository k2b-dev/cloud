import { expect, test } from "bun:test";
import { err, fail, ok } from "@k2b/stdlib";
import { localizeMailError } from "./error-messages";
import { waitForMessageHydration } from "./message-readiness";

const ready = (message: { hydrationStatus: string }) => message.hydrationStatus === "complete";
const start = Date.parse("2026-11-01T12:00:00Z");
test("ordinary pending and retryable failed hydration wait without consuming handler attempts", async () => {
  let time = start,
    reads = 0,
    waits = 0;
  const statuses = ["envelope", "headers", "failed", "body", "complete"];
  const result = await waitForMessageHydration({
    ready,
    read: async () => ok({ hydrationStatus: statuses[reads++]!, attachmentsState: "loading", receipt: "original" }),
    terminal: async () => false,
    signal: new AbortController().signal,
    now: () => time,
    wait: async (ms) => {
      time += ms;
      waits++;
    },
  });
  expect(result).toEqual(ok({ hydrationStatus: "complete", attachmentsState: "loading", receipt: "original" }));
  expect(reads).toBe(5);
  expect(waits).toBe(4);
  expect(time - start).toBe(4_000);
});
test("one waiting read returns pending at its transport bound so the same handler can continue", async () => {
  let time = start,
    reads = 0;
  const read = () =>
    waitForMessageHydration({
      ready,
      read: async () => {
        reads++;
        return ok({ hydrationStatus: "envelope", attachmentsState: "loading" });
      },
      terminal: async () => false,
      signal: new AbortController().signal,
      now: () => time,
      wait: async (ms) => {
        time += ms;
      },
    });
  expect(await read()).toEqual(ok({ hydrationStatus: "envelope", attachmentsState: "loading" }));
  expect(time - start).toBe(30_000);
  expect(reads).toBe(31);
  expect(await read()).toEqual(ok({ hydrationStatus: "envelope", attachmentsState: "loading" }));
  expect(time - start).toBe(60_000);
});
test("terminal hydration failure is explicit and performs no readiness retry", async () => {
  let waits = 0;
  expect(
    await waitForMessageHydration({
      ready,
      read: async () => ok({ hydrationStatus: "failed", attachmentsState: "loading" }),
      terminal: async () => true,
      signal: new AbortController().signal,
      now: () => start,
      wait: async () => {
        waits++;
      },
    }),
  ).toMatchObject({ ok: false, error: { code: "MAIL_MESSAGE_HYDRATION_FAILED", status: 409 } });
  expect(waits).toBe(0);
});
test("each poll retains current read permissions", async () => {
  let time = start,
    reads = 0;
  const revoked = fail(err.forbidden("revoked"));
  expect(
    await waitForMessageHydration({
      ready,
      read: async () => (++reads === 1 ? ok({ hydrationStatus: "body", attachmentsState: "loading" }) : revoked),
      terminal: async () => false,
      signal: new AbortController().signal,
      now: () => time,
      wait: async (ms) => {
        time += ms;
      },
    }),
  ).toEqual(revoked);
  expect(reads).toBe(2);
});
test("the caller's original deadline cancels readiness waiting", async () => {
  const controller = new AbortController();
  let reads = 0;
  await expect(
    waitForMessageHydration({
      ready,
      read: async () => {
        reads++;
        return ok({ hydrationStatus: "envelope", attachmentsState: "loading" });
      },
      terminal: async () => false,
      signal: controller.signal,
      now: () => start,
      wait: async () => {
        controller.abort(new Error("original_deadline"));
      },
    }),
  ).rejects.toThrow("original_deadline");
  expect(reads).toBe(1);
});

test("a caller that needs only the text does not wait for the attachments", async () => {
  let reads = 0;
  const result = await waitForMessageHydration({
    ready: (message) => ["complete", "body"].includes(message.hydrationStatus),
    read: async () => ok({ hydrationStatus: ["envelope", "body"][reads++]!, attachmentsState: "loading" }),
    terminal: async () => false,
    signal: new AbortController().signal,
    now: () => start,
    wait: async () => undefined,
  });
  expect(result).toEqual(ok({ hydrationStatus: "body", attachmentsState: "loading" }));
});
test("a message that never loads says why, and advises to load it again only when that can help", async () => {
  const waitFor = async (message: { hydrationStatus: string; attachmentsState: "failed" | "too_large" }) => {
    const result = await waitForMessageHydration({
      ready,
      read: async () => ok(message),
      terminal: async () => true,
      signal: new AbortController().signal,
      now: () => start,
    });
    if (result.ok) throw new Error("Expected a failure");
    const { error } = result;
    expect(error).toMatchObject({ code: "MAIL_MESSAGE_HYDRATION_FAILED", status: 409 });
    expect(localizeMailError(error, "en").message).toBe(error.message);
    return { en: error.message, de: localizeMailError(error, "de").message };
  };
  const failed = await waitFor({ hydrationStatus: "body", attachmentsState: "failed" });
  const tooLarge = await waitFor({ hydrationStatus: "body", attachmentsState: "too_large" });
  for (const text of [failed.en, failed.de, tooLarge.en, tooLarge.de]) expect(text).toContain("waitForHydration");
  expect(failed.en).toContain("Load the attachments again");
  expect(failed.de).toContain("Lade die Anhänge in Mail erneut");
  expect(tooLarge.en).toContain("never loads them");
  expect(tooLarge.de).toContain("lädt sie nie");
  const withoutText = await waitFor({ hydrationStatus: "failed", attachmentsState: "failed" });
  expect(withoutText.en).toContain("Load it again");
  expect(withoutText.de).toContain("Lade ihn in Mail erneut");
  const never = await waitFor({ hydrationStatus: "failed", attachmentsState: "too_large" });
  for (const text of [tooLarge.en, never.en]) expect(text).not.toContain("again");
  for (const text of [tooLarge.de, never.de]) expect(text).not.toContain("erneut");
});
