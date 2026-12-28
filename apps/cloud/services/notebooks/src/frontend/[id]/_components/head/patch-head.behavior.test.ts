import { afterAll, expect, test } from "bun:test";
import { createDomTestHarness } from "../../../../../../../../../packages/ui/test/dom";

const dom = createDomTestHarness();
afterAll(() => dom.cleanup());
const { patchHead } = await import("./patch-head");

const mount = (html: string) => {
  const host = dom.document.createElement("div");
  host.innerHTML = html;
  dom.document.body.append(host);
  return host.firstElementChild as unknown as Element;
};
const part = (name: string, text: string) => `<button data-nb-part="${name}" aria-haspopup="dialog"><span>${text}</span></button>`;
const heading = (id: string, text = id, key = id) => `<li data-nb-key="${key}"><button data-nb-heading="${id}">${text}</button></li>`;

test("an open button keeps its element, focus and state while its words change", () => {
  const head = mount(`<div class="nb-head"><div>${part("change", "Ada")}</div></div>`);
  const change = head.querySelector<HTMLElement>('[data-nb-part="change"]')!;
  change.setAttribute("aria-expanded", "true");
  change.focus();
  patchHead(head, `<div class="nb-head"><div>${part("change", "Ben")}</div><div>${heading("a")}</div></div>`);
  expect(head.querySelector('[data-nb-part="change"]')).toBe(change);
  expect(change.textContent).toBe("Ben");
  expect(change.getAttribute("aria-expanded")).toBe("true");
  expect(change.ownerDocument.activeElement).toBe(change);
  expect(head.querySelectorAll("[data-nb-heading]")).toHaveLength(1);
});

test("a heading keeps its element when others come and go before it", () => {
  const head = mount(`<div><ul>${heading("a")}${heading("b")}${heading("c")}</ul></div>`);
  const c = head.querySelector('[data-nb-heading="c"]')!;
  patchHead(head, `<div data-new="1"><ul>${heading("new")}${heading("c", "C now")}</ul></div>`);
  expect(head.querySelector('[data-nb-heading="c"]')).toBe(c);
  expect(head.textContent).toBe("newC now");
  expect(head.getAttribute("data-new")).toBe("1");
});

test("a focused heading keeps the focus when it gets other words and the one above it goes", () => {
  const head = mount(`<div><ul>${heading("a")}${heading("b")}${heading("c")}</ul></div>`);
  const b = head.querySelector<HTMLElement>('[data-nb-heading="b"]')!;
  b.focus();
  patchHead(head, `<div><ul>${heading("other", "other", "b")}${heading("c")}</ul></div>`);
  expect(b.dataset.nbHeading).toBe("other");
  expect(b.ownerDocument.activeElement).toBe(b);
  expect(head.textContent).toBe("otherc");
});
