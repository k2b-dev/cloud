import { expect, test } from "bun:test";
import "../../test-ssr";
import { mailtoMessages } from "./messages";

const { emailLink, recipients } = await import("./link");

const draft = { to: "maria@example.com", cc: [], bcc: [], subject: "", body: "" };
const label = (to: string) => `Email ${to}`;

test("an address alone is a link with the address as its words", () => {
  expect(emailLink(draft, label)).toEqual({
    href: "mailto:maria%40example.com",
    markdown: "[Email maria@example.com](mailto:maria%40example.com)",
    html: '<a href="mailto:maria%40example.com">Email maria@example.com</a>',
  });
});

test("copies, subject and text stand in the link, with CR LF between the lines", () => {
  const made = emailLink(
    { ...draft, cc: ["Jo <jo@example.com>"], bcc: ["kim@example.com"], subject: "Grüße 🌱", body: "Hallo\nWelt" },
    label,
  );
  expect(made?.href).toBe(
    "mailto:maria%40example.com?cc=jo%40example.com&bcc=kim%40example.com&subject=Gr%C3%BC%C3%9Fe%20%F0%9F%8C%B1&body=Hallo%0D%0AWelt",
  );
});

test("a subject breaks neither the Markdown nor the HTML form", () => {
  const made = emailLink({ ...draft, subject: `[1] <b> & "x" (y)` }, label)!;
  expect(made.href).toEndWith("subject=%5B1%5D%20%3Cb%3E%20%26%20%22x%22%20%28y%29");
  expect(made.markdown).toBe(`[\\[1\\] \\<b\\> & "x" (y)](${made.href})`);
  expect(made.html).toBe(`<a href="${made.href}">[1] &lt;b&gt; &amp; &quot;x&quot; (y)</a>`);
});

test("the To field takes addresses, also with a name, and nothing else", () => {
  expect(recipients("Maria <maria@example.com>, jo@example.com")).toEqual(["maria@example.com", "jo@example.com"]);
  expect(recipients('"Berg, Anna" <anna@example.com>')).toEqual(["anna@example.com"]);
  for (const wrong of ["", "maria", "maria@", "a b@example.com", "maria@example.com, x"]) expect(recipients(wrong), wrong).toBeUndefined();
  expect(emailLink({ ...draft, to: "maria" }, label)).toBeUndefined();
});

test("the words are complete in German", () => {
  expect(mailtoMessages.check()).toEqual([]);
  expect(mailtoMessages.resolve(["de"]).t.emailLinkLabel({ to: "maria@example.com" })).toBe("E-Mail an maria@example.com");
});
