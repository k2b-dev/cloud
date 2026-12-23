import { expect, test } from "bun:test";
import { clearSelectedContactInUrl } from "./context";

function browser(href: string) {
  const prior = { window: globalThis.window, document: globalThis.document };
  const location = new URL(href);
  const calls: string[] = [];
  const write = (operation: string) => (_state: unknown, _title: string, url: string) => {
    calls.push(operation);
    location.href = new URL(url, location).href;
  };
  const target = Object.assign(new EventTarget(), {
    location,
    history: { pushState: write("push"), replaceState: write("replace") },
  });
  Object.assign(globalThis, { window: target, document: {} });
  return { calls, target, location, restore: () => Object.assign(globalThis, prior) };
}

test("live reconciliation replaces invalid detail history", () => {
  const { calls, restore } = browser("http://localhost/app/contacts/book?contact=contact-id&contactBook=book-id");
  try {
    clearSelectedContactInUrl("replace");
    expect(calls).toEqual(["replace"]);
  } finally {
    restore();
  }
});

test("address selection uses its stable ID, preserving filters and clearing it on contact change", async () => {
  const { setSelectedContactInUrl } = await import("./context");
  const { location, target, restore } = browser("http://localhost/app/contacts/book?search=Jana&contact=jana&contactBook=book");
  const events: unknown[] = [];
  target.addEventListener("contacts-detail-select", (event) => events.push((event as CustomEvent).detail));
  try {
    setSelectedContactInUrl({ contactId: "jana", bookId: "book", addressId: "address-id" });
    expect(new URL(location.href).searchParams.get("address")).toBe("address-id");
    expect(new URL(location.href).searchParams.get("search")).toBe("Jana");
    expect(events.at(-1)).toMatchObject({ itemKey: "jana", addressId: "address-id" });
    setSelectedContactInUrl({ contactId: "paul", bookId: "book" });
    expect(new URL(location.href).searchParams.has("address")).toBe(false);
  } finally {
    restore();
  }
});
