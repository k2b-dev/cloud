import { expect, test } from "bun:test";
import { restoreIntoDraft } from "./queue-restore";

type Draft = Parameters<typeof restoreIntoDraft>[1];

const file = (name: string): Draft["attachments"][number] => ({
  kind: "stored-file",
  id: name,
  path: `/${name}`,
  name,
  size: 1,
  mediaType: "application/pdf",
  version: 1,
  icon: "ti ti-file",
});
const draft = (text: string, name: string): Draft => ({
  text,
  attachments: [file(`${name}.pdf`)],
  mentions: [
    { start: 4, end: 4 + name.length, attachment: { id: name, name, icon: "ti ti-file" } as Draft["mentions"][number]["attachment"] },
  ],
  quotes: [{ messageId: name, text: `quote of ${name}` }],
});

test("a message returns to an empty field as it was", () => {
  const restored = draft("See Offer now", "Offer");
  expect(restoreIntoDraft(null, restored)).toEqual(restored);
});

test("words written meanwhile stay in front, and every reference still covers its own name", () => {
  const next = restoreIntoDraft(draft("Ask Lena first", "Lena"), draft("See Offer now", "Offer"));
  expect(next.text).toBe("Ask Lena first\n\nSee Offer now");
  expect(next.mentions.map((mention) => next.text.slice(mention.start, mention.end))).toEqual(["Lena", "Offer"]);
  expect(next.attachments.map((attachment) => attachment.name)).toEqual(["Lena.pdf", "Offer.pdf"]);
  expect(next.quotes.map((quote) => quote.messageId)).toEqual(["Lena", "Offer"]);
});

test("only files in the field add no empty lines before the returning text", () => {
  const next = restoreIntoDraft({ text: "", attachments: [file("plan.pdf")], mentions: [], quotes: [] }, draft("See Offer now", "Offer"));
  expect(next.text).toBe("See Offer now");
  expect(next.mentions[0]).toMatchObject({ start: 4, end: 9 });
  expect(next.attachments).toHaveLength(2);
});
