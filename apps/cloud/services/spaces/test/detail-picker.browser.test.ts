import { afterAll, beforeAll, expect, test } from "bun:test";
import { resolve } from "node:path";
import { launchHookMs, settled } from "../../../../../packages/ui/test/browser";
import { SPACE_NOW, spaceScreenProps } from "../src/frontend/[id]/_components/workspace/space-screen.fixture";
import { createScreenBrowser, phone, wide } from "./v2-screen-browser";

const screen = createScreenBrowser(resolve(import.meta.dir, "reactions-browser-fixture.tsx"));
beforeAll(screen.start, launchHookMs);
afterAll(screen.stop);
const address = "/app/spaces/Space1?view=list&item=Item01";
const people = [
  "Jana Petersen",
  "Malte Hinrichs",
  "Mia Lindqvist",
  "Milan Novak",
  "Miriam Schulte",
  "Ole Brandt",
  "Robin Example",
  "Tobias Krüger",
].map((displayName, index) => ({
  id: index === 6 ? "11111111-1111-4111-8111-111111111111" : "Person" + index,
  kind: "user",
  displayName,
  avatarHash: null,
  uid: displayName,
}));
const tasks = ["Get a quote", "Plan lighting", "Pack the van", "Approve the plan", "Order supplies"].map((title, index) => ({
  id: "Task0" + index,
  title,
}));
const shots = process.env.UI_FEATURE_SHOTS;
for (const view of [wide, phone])
  for (const [name, query] of [
    ["Zugewiesen", "Mi"],
    ["Tags", "Pur"],
    ["Hängt ab von", "Plan"],
  ] as const) {
    test(`${view.name} ${name} changes three choices before the first write returns`, async () => {
      const writes: { blockerItemId?: string; tagIds?: string[]; addAssigneeIds?: string[] }[] = [];
      const gate = Promise.withResolvers<void>();
      const state = spaceScreenProps(address).state;
      if (state.kind !== "ok") throw new Error("Missing Space");
      const detail = state.selectedItemDetail!;
      const { context, tab, errors } = await screen.open(view, address, {
        pages: ["/app/spaces/Space1"],
        locale: "de",
        state: name === "Hängt ab von" ? "dependencies" : "",
        now: SPACE_NOW,
        api: async (url, route) => {
          const request = route.request();
          if (url.pathname.endsWith("/assignable-users"))
            return people.filter((person) => person.displayName.includes(url.searchParams.get("search") ?? ""));
          if (url.pathname.endsWith("/filter"))
            return {
              items: [
                detail.item,
                ...tasks.filter((task) => task.title.toLowerCase().includes(request.postDataJSON().search.toLowerCase())),
              ],
            };
          if (url.pathname.endsWith("/blockers") || request.method() === "PATCH") {
            writes.push(request.postDataJSON());
            await gate.promise;
            if (url.pathname.endsWith("/blockers") && writes.length === 2)
              return Response.json({ message: "Could not change dependency" }, { status: 409 });
            if (url.pathname.endsWith("/blockers")) {
              const task = tasks.find((entry) => entry.id === request.postDataJSON().blockerItemId)!;
              if (request.method() === "POST")
                detail.blockedBy.push({ blocker: { ...task, spaceId: "Space1", completedAt: null }, createdAt: SPACE_NOW });
              else detail.blockedBy = detail.blockedBy.filter((edge) => edge.blocker.id !== task.id);
            }
            return detail.item;
          }
          if (url.pathname.endsWith("/detail")) return detail;
          if (url.pathname.endsWith("/view")) return { kind: "list", currentView: "list", itemsResult: state.itemsResult };
          if (url.pathname.endsWith("/activity")) return { data: [], nextCursor: null };
          if (url.pathname.endsWith("/wormholes")) return [];
          return undefined;
        },
      });
      try {
        const fact = tab.locator(".it-dfacts > div").filter({ has: tab.locator("dt", { hasText: name }) });
        await fact.locator("dd > button").first().click();
        const panel = tab.locator(".k2-picker");
        const rows = panel.getByRole("option");
        const input = panel.getByRole("combobox");
        await rows.nth(2).waitFor();
        const shot = async (state: string) => {
          if (!shots) return;
          await settled(tab);
          await tab.screenshot({ path: resolve(shots, `${name}-${state}-light-${view.width}.png`) });
        };
        if (name === "Hängt ab von") {
          expect(await rows.first().getAttribute("aria-selected")).toBe("true");
          expect(await rows.filter({ hasText: detail.item.title }).count()).toBe(0);
        }
        await shot("open");
        await input.fill(query);
        await rows
          .first()
          .filter({ hasText: new RegExp(query, "i") })
          .waitFor();
        await shot("search");
        await input.fill("");
        // The whole list is back, not only three rows: "Mi" finds three people as well, and the row of one of them keeps its
        // element and moves, so a click aimed at the first match would follow that person.
        await rows
          .filter({ hasNotText: new RegExp(query, "i") })
          .first()
          .waitFor();
        for (const index of [0, 1, 2]) await rows.nth(index).click();
        expect(writes.length).toBe(1);
        gate.resolve();
        const expected = name === "Hängt ab von" ? 3 : 2;
        const deadline = performance.now() + 3000;
        while (writes.length < expected && performance.now() < deadline) await Bun.sleep(10);
        expect(writes.length).toBe(expected);
        if (name === "Tags") expect(writes[1]?.tagIds).toEqual(["Tag002", "Tag003"]);
        else if (name === "Zugewiesen") expect(writes[1]?.addAssigneeIds).toEqual(["Person1", "Person2"]);
        else {
          expect(writes.map((write) => write.blockerItemId)).toEqual(["Task00", "Task01", "Task02"]);
          await tab.getByText("Could not change dependency").first().waitFor();
          await panel.getByText("Plan lighting", { exact: true }).first().waitFor();
          expect(await panel.locator(".k2-chip-text").allTextContents()).toEqual(["Pack the van"]);
        }
        expect(errors).toEqual([]);
      } finally {
        gate.resolve();
        await context.close();
      }
    }, 30000);
  }
