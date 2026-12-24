import { afterAll, beforeAll, expect, test } from "bun:test";
import { resolve } from "node:path";
import { launchHookMs } from "../../../../../../../../../packages/ui/test/browser";
import { publishedDetails } from "../../../../../../../../../scripts/fixtures/panel-references";
import { createScreenBrowser, phone } from "../../../../../test/v2-screen-browser";
import { spaceOpener } from "./space-screen.browser-open";
import { SPACE_NOW, SPACE_USER, spaceScreenProps } from "./space-screen.fixture";

const screen = createScreenBrowser(resolve(import.meta.dir, "space-screen.browser-harness.tsx"));
beforeAll(screen.start, launchHookMs);
afterAll(screen.stop);
const open = spaceOpener(screen);

test("390: open a board task, claim it and release it from the task on a phone", async () => {
  const detail = spaceScreenProps("/app/spaces/Space1?item=Item02").state.selectedItemDetail!;
  const writes: { operation: string; body: unknown }[] = [];
  const { context, tab, errors } = await open(phone, "/app/spaces/Space1?view=kanban", "usual", {
    api: (url, route) => {
      if (url.pathname === "/api/spaces/Space1/items/Item02/detail") return detail;
      const operation = url.pathname.match(/^\/api\/spaces\/Space1\/items\/Item02\/(claim|release)$/)?.[1];
      if (!operation || route.request().method() !== "POST") return undefined;
      const body: { claimId: string } = route.request().postDataJSON();
      writes.push({ operation, body });
      detail.item = {
        ...detail.item,
        claim:
          operation === "claim"
            ? {
                id: body.claimId,
                actor: { kind: "user", id: SPACE_USER },
                displayName: "Robin Example",
                avatarHash: null,
                claimedAt: SPACE_NOW,
              }
            : null,
      };
      return detail.item;
    },
  });
  try {
    await tab.getByRole("link", { name: "Ask the film supplier for a quote" }).tap();
    await tab.waitForURL(/item=Item02/);
    expect(await tab.evaluate(publishedDetails)).toEqual([{ type: "spaces.item", id: "Item02" }]);
    const head = tab.locator('[data-k2-part="Pane"][data-detail] .it-dhead');
    await tab.getByRole("button", { name: "More item actions" }).tap();
    await tab.getByRole("menuitem", { name: "I'm on it", exact: true }).tap();
    await head.getByRole("button", { name: "Release", exact: true }).waitFor();
    expect(writes).toEqual([{ operation: "claim", body: { claimId: expect.any(String) } }]);
    const claimId = detail.item.claim!.id;
    await head.getByRole("button", { name: "Release", exact: true }).tap();
    await tab.getByRole("dialog").getByRole("button", { name: "Release", exact: true }).tap();
    await tab.getByRole("button", { name: "More item actions" }).tap();
    await tab.getByRole("menuitem", { name: "I'm on it", exact: true }).waitFor();
    expect(writes[1]).toEqual({ operation: "release", body: { claimId } });
    expect(detail.item.claim).toBeNull();
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 60_000);

test("390: detail take-over confirms the exact claim and stops on 409 before claiming", async () => {
  const detail = spaceScreenProps("/app/spaces/Space1?item=Item05").state.selectedItemDetail!;
  const observedClaim = detail.item.claim!;
  const writes: { operation: string; body: unknown }[] = [];
  let conflict = true;
  const { context, tab, errors } = await open(phone, "/app/spaces/Space1?view=kanban", "usual", {
    api: (url, route) => {
      if (url.pathname === "/api/spaces/Space1/items/Item05/detail") return detail;
      const operation = url.pathname.match(/^\/api\/spaces\/Space1\/items\/Item05\/(claim|release)$/)?.[1];
      if (!operation || route.request().method() !== "POST") return undefined;
      const body: { claimId: string; force?: boolean } = route.request().postDataJSON();
      writes.push({ operation, body });
      if (conflict) return Response.json({ message: "Claim changed" }, { status: 409 });
      detail.item = {
        ...detail.item,
        claim:
          operation === "claim"
            ? {
                id: body.claimId,
                actor: { kind: "user", id: SPACE_USER },
                displayName: "Robin Example",
                avatarHash: null,
                claimedAt: SPACE_NOW,
              }
            : null,
      };
      return detail.item;
    },
  });
  try {
    await tab.getByRole("link", { name: "Count stock on shelf B" }).tap();
    await tab.waitForURL(/item=Item05/);
    const head = tab.locator('[data-k2-part="Pane"][data-detail] .it-dhead');
    const takeover = head.getByRole("button", { name: "Take over", exact: true });
    await takeover.tap();
    await tab.getByRole("alertdialog").getByRole("button", { name: "Cancel", exact: true }).tap();
    expect(writes).toEqual([]);
    await takeover.tap();
    await tab.getByRole("alertdialog").getByRole("button", { name: "Take over", exact: true }).tap();
    await tab.getByText("Claim changed", { exact: true }).waitFor();
    expect(writes).toEqual([{ operation: "release", body: { claimId: observedClaim.id, force: true } }]);
    expect(detail.item.claim).toEqual(observedClaim);
    conflict = false;
    await takeover.tap();
    await tab.getByRole("alertdialog").getByRole("button", { name: "Take over", exact: true }).tap();
    await head.getByRole("button", { name: "Release", exact: true }).waitFor();
    expect(writes.slice(1)).toEqual([
      { operation: "release", body: { claimId: observedClaim.id, force: true } },
      { operation: "claim", body: { claimId: expect.any(String) } },
    ]);
    expect(detail.item.claim?.actor).toEqual({ kind: "user", id: SPACE_USER });
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 60_000);
