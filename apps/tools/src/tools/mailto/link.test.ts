import { expect, test } from "bun:test";
import "../../test-ssr";
import { mailtoMessages } from "./messages";

const { emailLink, recipients } = await import("./link");

const draft = { to: "maria@example.com", cc: [], bcc: [], subject: "", body: "" };
const label = (to: string) => `Email ${to}`;

test("an address alone is a link with the address as its words", () => {
  expect(emailLink(draft, label)).toEqual({
    href: "mailto:maria@example.com",
    markdown: "[Email maria@example.com](mailto:maria@example.com)",
    html: '<a href="mailto:maria@example.com">Email maria@example.com</a>',
  });
});

test("copies, subject and text stand in the link, with CR LF between the lines", () => {
  const made = emailLink(
    { ...draft, cc: ["Jo <jo@example.com>"], bcc: ["kim@example.com"], subject: "Grüße 🌱", body: "Hallo\nWelt" },
    label,
  );
  expect(made?.href).toBe(
    "mailto:maria@example.com?cc=jo@example.com&bcc=kim@example.com&subject=Gr%C3%BC%C3%9Fe%20%F0%9F%8C%B1&body=Hallo%0D%0AWelt",
  );
});

test("a subject breaks neither the Markdown nor the HTML form", () => {
  const made = emailLink({ ...draft, subject: `[1] <b> & "x" (y)` }, label)!;
  expect(made.href).toEndWith("subject=%5B1%5D%20%3Cb%3E%20%26%20%22x%22%20%28y%29");
  expect(made.markdown).toBe(`[\\[1\\] \\<b\\> & "x" (y)](${made.href})`);
  expect(made.html).toBe(`<a href="${made.href}">[1] &lt;b&gt; &amp; &quot;x&quot; (y)</a>`);
});

/** Reads a `mailto:` link as a mail program does (RFC 6068): split at the plain commas, then decode each address. */
const readBack = (href: string) => {
  const url = new URL(href);
  const list = (value: string) => value.split(",").filter(Boolean).map(decodeURIComponent);
  const headers = Object.fromEntries(
    url.search
      .slice(1)
      .split("&")
      .filter(Boolean)
      .map((pair) => pair.split("=") as [string, string]),
  );
  return { to: list(url.pathname), cc: list(headers.cc ?? ""), bcc: list(headers.bcc ?? "") };
};

test("only the @ of an address and the commas between addresses stay plain", () => {
  for (const [to, plain, read] of [
    ["jo+news@example.com", "jo%2Bnews@example.com", ["jo+news@example.com"]],
    ["100%@example.com", "100%25@example.com", ["100%@example.com"]],
    ["a@example.com, b@example.com", "a@example.com,b@example.com", ["a@example.com", "b@example.com"]],
    ['"Berg, Anna" <a@example.com>, c@example.com', "a@example.com,c@example.com", ["a@example.com", "c@example.com"]],
    ['c@example.com; "Berg, Anna" <a@example.com>', "c@example.com,a@example.com", ["c@example.com", "a@example.com"]],
    ['"a@b,c%"@example.com', "%22a%40b%2Cc%25%22@example.com", ['"a@b,c%"@example.com']],
    ['Jo <"x, y"@example.com>, c@example.com', "%22x%2C%20y%22@example.com,c@example.com", ['"x, y"@example.com', "c@example.com"]],
  ] as const) {
    const made = emailLink({ ...draft, to, cc: [to.split(";")[0]!.startsWith("c@") ? "kim@example.com" : "kim+1@example.com"] }, label)!;
    expect(made.href, to).toStartWith(`mailto:${plain}?cc=`);
    expect(readBack(made.href).to, to).toEqual([...read]);
  }
  const copies = emailLink(
    { ...draft, cc: ['"Berg, Anna" <a@example.com>', "100%@example.com"], bcc: ["jo+1@example.com", "b@example.com"] },
    label,
  )!;
  expect(copies.href).toBe("mailto:maria@example.com?cc=a@example.com,100%25@example.com&bcc=jo%2B1@example.com,b@example.com");
  expect(readBack(copies.href)).toEqual({
    to: ["maria@example.com"],
    cc: ["a@example.com", "100%@example.com"],
    bcc: ["jo+1@example.com", "b@example.com"],
  });
});

test("the To field reads a list with names, and drops no one without a word", () => {
  expect(recipients('"Berg, Anna" <a@example.com>, c@example.com')).toEqual(["a@example.com", "c@example.com"]);
  expect(recipients('c@example.com, "Berg, Anna" <a@example.com>')).toEqual(["c@example.com", "a@example.com"]);
  expect(recipients("Berg, Anna <a@example.com>")).toEqual(["a@example.com"]);
  expect(recipients("'jo@example.com' <jo@example.com>, kim@localhost,")).toEqual(["jo@example.com", "kim@localhost"]);
  expect(recipients("O'Brien <o@example.com>; b@example.com")).toEqual(["o@example.com", "b@example.com"]);
  for (const wrong of ['"Berg, Anna <a@example.com>', "<a@example.com> <b@example.com>", "a@example.com <b@example.com", "a@b@example.com"])
    expect(recipients(wrong), wrong).toBeUndefined();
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
