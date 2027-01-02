import { afterEach, expect, test } from "bun:test";
import { searchPrincipals, shortened } from "./principal-search";

const originalFetch = globalThis.fetch;
const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
afterEach(() => {
  globalThis.fetch = originalFetch;
  if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
  else Reflect.deleteProperty(globalThis, "window");
});

const id = (index: number) => `77777777-7777-4777-8777-${String(index).padStart(12, "0")}`;

test("a short list keeps room for the person's own accounts and for everybody else, and never cuts off the searched name", () => {
  const own = Array.from({ length: 10 }, (_, index) => ({ label: `Report ${index}`, own: true as const }));
  const others = Array.from({ length: 10 }, (_, index) => ({ label: `A report ${index}` }));
  const named = { label: "Report" };
  const labels = (entries: readonly { label: string }[]) => entries.map((entry) => entry.label);

  const shown = labels(shortened([...own, ...others.slice(0, 9), named], "report"));
  expect(shown).toEqual([...labels(own.slice(0, 5)), ...labels(others.slice(0, 4)), "Report"]);
  // Room that one group does not need goes to the other one.
  expect(labels(shortened([...own, named], "report"))).toEqual([...labels(own.slice(0, 9)), "Report"]);
  expect(labels(shortened([...own.slice(0, 2), ...others], "report"))).toEqual([...labels(own.slice(0, 2)), ...labels(others.slice(0, 8))]);
  expect(labels(shortened([named, ...own.slice(0, 2)], "report"))).toEqual(["Report", "Report 0", "Report 1"]);
});

test("without a filter for the owner, each own account is found once and says that it cannot manage", async () => {
  const account = (index: number, owner: "person" | "organization") => ({
    kind: "service_account",
    serviceAccount: {
      id: id(index),
      name: `Report ${index}`,
      kind: owner === "person" ? null : "standalone",
      serviceAccountOwner: owner,
      status: "active",
    },
  });
  Object.defineProperty(globalThis, "window", { configurable: true, value: { location: { origin: "https://cloud.example.test" } } });
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL) => {
      const query = new URL(String(input), "https://cloud.example.test").searchParams;
      // The directory also finds an own account that is not among the first ones of the person.
      const items =
        query.get("service_account_owner") === "me"
          ? [account(1, "person")]
          : [account(1, "person"), account(2, "person"), account(3, "organization")];
      return Response.json({ items, pagination: { total: items.length } });
    },
    { preconnect: originalFetch.preconnect },
  );
  const found = await searchPrincipals("report", { ownAccounts: true, allowAuthenticated: false }, new AbortController().signal, "en");
  expect(found.map(({ label, own, serviceAccountOwner }) => [label, own, serviceAccountOwner])).toEqual([
    ["Report 1", true, "person"],
    ["Report 2", true, "person"],
    ["Report 3", undefined, "organization"],
  ]);
});
