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

test("an open button keeps its element, focus and state while its words and the parts around it change", () => {
  const head = mount(`<div class="nb-head"><div>${part("change", "Ada")}${part("tasks", "1 of 3 done")}</div></div>`);
  const tasks = head.querySelector<HTMLElement>('[data-nb-part="tasks"]')!;
  tasks.setAttribute("aria-expanded", "true");
  tasks.focus();
  patchHead(
    head,
    `<div class="nb-head"><div>${part("change", "Ben")}${part("files", "1 file")}${part("tasks", "2 of 3 done")}</div></div>`,
  );
  expect(head.querySelector('[data-nb-part="tasks"]')).toBe(tasks);
  expect(tasks.textContent).toBe("2 of 3 done");
  expect(tasks.getAttribute("aria-expanded")).toBe("true");
  expect(tasks.ownerDocument.activeElement).toBe(tasks);
  expect([...head.querySelectorAll("[data-nb-part]")].map((button) => button.textContent)).toEqual(["Ben", "1 file", "2 of 3 done"]);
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

test("a field that the page put into a row keeps its words, its place and the focus while the row changes around it", () => {
  const row = (value: string) => `<div><div data-nb-key="p:status"><button data-nb-value="status">${value}</button></div></div>`;
  const head = mount(row("open"));
  const field = dom.document.createElement("textarea") as unknown as HTMLTextAreaElement;
  field.setAttribute("data-nb-own", "");
  head.querySelector('[data-nb-key="p:status"]')!.append(field);
  field.value = "half a wo";
  field.focus();
  patchHead(head, row("closed"));
  expect(head.querySelector("[data-nb-value]")!.textContent).toBe("closed");
  expect(field.isConnected).toBe(true);
  expect([field.value, field.ownerDocument.activeElement === field]).toEqual(["half a wo", true]);
});
