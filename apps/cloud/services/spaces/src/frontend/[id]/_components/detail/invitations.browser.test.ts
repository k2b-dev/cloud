import { afterAll, beforeAll, expect, test } from "bun:test";
import { resolve } from "node:path";
import { launchHookMs } from "../../../../../../../../../packages/ui/test/browser";
import { createScreenBrowser, wide } from "../../../../../test/v2-screen-browser";

const screen = createScreenBrowser(resolve(import.meta.dir, "invitations.browser-harness.tsx"));
beforeAll(screen.start, launchHookMs);
afterAll(screen.stop);

test("an SSR deadline leaves the invitation section loading until the browser reads its context", async () => {
  let answer!: (response: Response) => void;
  const pending = new Promise<Response>((resolve) => {
    answer = resolve;
  });
  let reads = 0;
  const { context, tab, errors } = await screen.open(wide, "/invitations", {
    pages: ["/invitations"],
    state: "deferred",
    api: (url) => {
      if (url.pathname.endsWith("/invitation-context")) {
        reads++;
        return pending;
      }
      return undefined;
    },
  });
  try {
    const loading = tab.locator("[data-k2-part=Loading]");
    await loading.waitFor();
    expect(await tab.locator("[data-k2-part=Failed]").count()).toBe(0);
    expect(reads).toBe(1);
    answer(
      Response.json({
        mailboxes: [],
        attendees: [{ name: "Alex Example", address: "alex@example.test" }],
        canCancel: false,
        lastDelivery: {
          method: "request",
          state: "drafted",
          sequence: 1,
          draftId: "Draft1",
          errorMessage: null,
          updatedAt: "2026-10-14T15:20:00.000Z",
        },
      }),
    );
    await tab.getByText("Invitation to Alex Example", { exact: true }).waitFor();
    expect(await loading.count()).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    answer(Response.json({ mailboxes: [], attendees: [], canCancel: false, lastDelivery: null }));
    await context.close();
  }
}, 60_000);

test("an event's server invitation context renders without a hydration read", async () => {
  const reads: string[] = [];
  const { context, tab, errors } = await screen.open(wide, "/app/spaces/Space1?view=list&item=Item06&mail", {
    pages: ["/app/spaces/Space1"],
    api: (url) => {
      if (url.pathname.endsWith("/invitation-context")) reads.push(url.pathname);
      return undefined;
    },
  });
  try {
    await tab.getByText("Invitation to Alex Example", { exact: true }).waitFor();
    expect(reads).toEqual([]);
    expect(await tab.locator("[data-k2-part=Loading]").count()).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 60_000);

test("a failed server invitation read waits for Retry, then shows loading in its section until the answer", async () => {
  let answer!: (response: Response) => void;
  const pending = new Promise<Response>((resolve) => {
    answer = resolve;
  });
  let reads = 0;
  const { context, tab, errors } = await screen.open(wide, "/app/spaces/Space1?view=list&item=Item06&mail", {
    pages: ["/app/spaces/Space1"],
    state: "failed",
    api: (url) => {
      if (!url.pathname.endsWith("/invitation-context")) return undefined;
      reads++;
      return pending;
    },
  });
  try {
    const failed = tab.locator(".it-rrow").filter({ hasText: "Invitation status unavailable" });
    await failed.waitFor();
    expect(reads).toBe(0);
    await failed.getByRole("button", { name: "Retry" }).click();
    await tab.locator("[data-k2-part=Loading]").waitFor();
    expect(await failed.count()).toBe(0);
    answer(
      Response.json({
        mailboxes: [],
        attendees: [{ name: "Alex Example", address: "alex@example.test" }],
        canCancel: false,
        lastDelivery: {
          method: "request",
          state: "drafted",
          sequence: 1,
          draftId: "Draft1",
          errorMessage: null,
          updatedAt: "2026-10-14T15:20:00.000Z",
        },
      }),
    );
    await tab.getByText("Invitation to Alex Example", { exact: true }).waitFor();
    expect(reads).toBe(1);
    expect(await tab.locator("[data-k2-part=Loading]").count()).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    answer(Response.json({ mailboxes: [], attendees: [], canCancel: false, lastDelivery: null }));
    await context.close();
  }
}, 60_000);
