import { expect, test } from "bun:test";
import { messageFiles, replyHistory } from "./mail-thread";

const letter = (id: string, parentMessageId?: string, subject = "Angebot") => ({
  id,
  messageId: id,
  subject,
  parentMessageId,
  from: [{ name: "Henrik", address: "henrik@holzwerk.example" }],
});

test("a reply to an earlier message branches from that message, with only indirect references in chat", () => {
  const a = letter("a"),
    b = letter("b", "a"),
    c = letter("c", "b"),
    d = letter("d", "a", "WG: Angebot");
  const result = replyHistory([a, b, c, d]);
  expect(result.rows.map((row) => [row.message.id, row.depth])).toEqual([
    ["a", 0],
    ["b", 1],
    ["c", 2],
    ["d", 1],
  ]);
  expect(result.branches).toBe(1);
  expect([...result.indirect]).toEqual(["d"]);
  expect(result.original.get("d")).toBe(a);
  expect(result.original.has("b")).toBe(false);
});

test("missing, cyclic, ambiguous and internal references never offer a guessed original recipient", () => {
  const rows = [
    letter("a", "d"),
    letter("b", "b"),
    { ...letter("c"), messageId: "a" },
    letter("d", "a", "Fwd: Offer"),
    letter("e", "missing", "WG: Plan"),
    { ...letter("f"), writer: { name: "Mira", mine: true } },
    letter("g", "f", "FW: Plan"),
  ];
  const result = replyHistory(rows);
  expect(result.rows.map((row) => row.message.id)).toEqual(["a", "b", "c", "d", "e", "f", "g"]);
  expect([...result.parent.keys()]).toEqual(["g"]);
  expect(result.original.size).toBe(0);
});

test("a referenced CID is absent from both file lists, including encoded and bracketed identifiers", () => {
  const logo = {
    id: "Logo01",
    filename: "Logo.png",
    sizeBytes: 15470,
    contentId: "<Logo@firma>",
    contentType: "image/png",
    checksum: null,
  };
  const photo = { ...logo, id: "File01", contentId: null };
  expect(messageFiles({ sanitizedHtml: '<img src="cid:logo%40firma">', attachments: [logo, photo] })).toEqual([photo]);
});
