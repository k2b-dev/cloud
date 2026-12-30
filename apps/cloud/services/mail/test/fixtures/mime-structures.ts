/** Generated messages of common and unusual structure. */
import { base64Lines, type MimePart } from "./mime-message";

export const file = (name: string, options: Partial<MimePart> = {}): MimePart => ({
  type: "application/pdf",
  disposition: "attachment",
  filename: name,
  encoding: "base64",
  content: base64Lines(`generated ${name} `.repeat(200)),
  ...options,
});
/** Too large to be read along with the text before it. */
export const largeFile = (name: string): MimePart => file(name, { content: base64Lines(`generated ${name} `.repeat(5000)) });
export const text = (content: string, options: Partial<MimePart> = {}): MimePart => ({
  type: "text/plain",
  parameters: { charset: "utf-8" },
  encoding: "8bit",
  content,
  ...options,
});
const html = (content: string, options: Partial<MimePart> = {}): MimePart => text(content, { type: "text/html", ...options });
export const multipart = (subtype: string, children: MimePart[], options: Partial<MimePart> = {}): MimePart => ({
  type: `multipart/${subtype}`,
  parameters: { boundary: `b-${subtype}-${children.length}` },
  children,
  ...options,
});
const forwarded = "From: other@example.test\r\nSubject: Inside\r\nContent-Type: text/plain\r\n\r\nText of the forwarded message";

/** `early`: the text can be shown before the attachments. Otherwise the message is loaded as a whole. */
export const structures: { name: string; root: MimePart; early: boolean }[] = [
  { name: "plain text and a file", root: multipart("mixed", [text("Hello"), file("a.pdf")]), early: true },
  { name: "only HTML and a file", root: multipart("mixed", [html("<p>Hello <b>you</b></p>"), file("a.pdf")]), early: true },
  {
    name: "both texts and a file",
    root: multipart("mixed", [multipart("alternative", [text("Plain"), html("<p>Rich</p>")]), file("a.pdf")]),
    early: true,
  },
  {
    name: "a picture in the text",
    root: multipart("related", [
      html('<p>Look <img src="cid:pic@example.test"></p>'),
      file("pic.png", { type: "image/png", disposition: "inline", contentId: "pic@example.test" }),
    ]),
    early: true,
  },
  {
    name: "a related part inside the alternatives",
    root: multipart("mixed", [
      multipart("alternative", [
        text("Plain"),
        multipart("related", [html('<img src="cid:x@example.test">'), file("x.png", { type: "image/png", contentId: "x@example.test" })]),
      ]),
      file("b.pdf"),
    ]),
    early: true,
  },
  {
    name: "several texts around files",
    root: multipart("mixed", [text("First"), file("a.pdf"), text("Second"), file("b.pdf"), html("<p>Third</p>")]),
    early: true,
  },
  { name: "the file before the text", root: multipart("mixed", [file("a.pdf"), text("After the file")]), early: true },
  {
    name: "a text file as attachment",
    root: multipart("mixed", [text("Body"), text("Notes", { disposition: "attachment", filename: "notes.txt" })]),
    early: true,
  },
  {
    name: "an HTML file as attachment",
    root: multipart("mixed", [text("Body"), html("<p>Report</p>", { disposition: "attachment", filename: "r.html" })]),
    early: true,
  },
  { name: "a text marked inline", root: multipart("mixed", [text("Inline", { disposition: "inline" }), file("a.pdf")]), early: true },
  { name: "an unknown disposition", root: multipart("mixed", [text("Odd", { disposition: "x-other" }), file("a.pdf")]), early: true },
  {
    name: "a signed message",
    root: multipart("signed", [
      multipart("mixed", [text("Signed"), file("a.pdf")]),
      file("smime.p7s", { type: "application/pkcs7-signature" }),
    ]),
    early: true,
  },
  {
    name: "an encrypted message",
    root: multipart("encrypted", [
      { type: "application/pgp-encrypted", content: "Version: 1" },
      { type: "application/octet-stream", disposition: "inline", filename: "encrypted.asc", content: "generated" },
    ]),
    early: true,
  },
  { name: "an S/MIME message as one part", root: file("smime.p7m", { type: "application/pkcs7-mime" }), early: true },
  {
    name: "a forwarded message as file",
    root: multipart("mixed", [
      text("See below"),
      { type: "message/rfc822", disposition: "attachment", filename: "mail.eml", content: forwarded },
    ]),
    early: true,
  },
  {
    name: "a forwarded message shown in place",
    root: multipart("mixed", [text("See below"), { type: "message/rfc822", disposition: "inline", content: forwarded }]),
    early: false,
  },
  {
    name: "a forwarded message without disposition",
    root: multipart("mixed", [text("See below"), { type: "message/rfc822", content: forwarded }, file("a.pdf")]),
    early: true,
  },
  {
    name: "a calendar invitation",
    root: multipart("mixed", [
      multipart("alternative", [
        text("Invitation"),
        html("<p>Invitation</p>"),
        text("BEGIN:VCALENDAR\r\nEND:VCALENDAR", { type: "text/calendar" }),
      ]),
      file("agenda.pdf"),
    ]),
    early: true,
  },
  {
    name: "a delivery report",
    root: multipart("report", [
      text("It could not be delivered"),
      { type: "message/delivery-status", content: "Reporting-MTA: dns; mx.example.test\r\n\r\nFinal-Recipient: rfc822; a@example.test" },
      { type: "message/rfc822", content: forwarded },
    ]),
    early: true,
  },
  {
    name: "quoted-printable text",
    root: multipart("mixed", [text("Gr=C3=BC=C3=9Fe =\r\nweiter", { encoding: "quoted-printable" }), file("a.pdf")]),
    early: true,
  },
  {
    name: "base64 text",
    root: multipart("mixed", [text(base64Lines("Grüße in Base64"), { encoding: "base64" }), file("a.pdf")]),
    early: true,
  },
  {
    name: "text in an older character set",
    root: multipart("mixed", [text("", { parameters: { charset: "iso-8859-1" }, content: Buffer.from("Grüße", "latin1") }), file("a.pdf")]),
    early: true,
  },
  {
    name: "text in an unknown character set",
    root: multipart("mixed", [text("", { parameters: { charset: "x-unknown" }, content: Buffer.from([0x47, 0xfc, 0x21]) }), file("a.pdf")]),
    early: true,
  },
  {
    name: "format=flowed text",
    root: multipart("mixed", [text("One line \r\ngoes on", { parameters: { charset: "utf-8", format: "flowed" } }), file("a.pdf")]),
    early: true,
  },
  {
    name: "a text part without headers",
    root: multipart("mixed", [{ type: "", content: "No headers at all" }, file("a.pdf")]),
    early: true,
  },
  {
    name: "text around the parts",
    root: multipart("mixed", [text("Body"), file("a.pdf")], { preamble: "Not shown", epilogue: "Not shown either" }),
    early: true,
  },
  { name: "an empty text", root: multipart("mixed", [text(""), file("a.pdf")]), early: true },
  { name: "files only", root: multipart("mixed", [file("a.pdf"), file("b.pdf")]), early: true },
  {
    name: "a file without a name",
    root: multipart("mixed", [text("Body"), { type: "application/octet-stream", encoding: "base64", content: base64Lines("x") }]),
    early: true,
  },
  {
    name: "a file name in several encoded pieces",
    root: multipart("mixed", [
      text("Body"),
      file("a.pdf", {
        rawHeaders: [
          "Content-Type: application/pdf",
          "Content-Transfer-Encoding: base64",
          "Content-Disposition: attachment; filename*0*=utf-8''Pr%C3%BCf; filename*1*=bericht.pdf",
        ],
      }),
    ]),
    early: true,
  },
  {
    name: "a folded boundary with spaces",
    root: multipart("mixed", [text("Body"), file("a.pdf")], { parameters: { boundary: "=_ part one two" } }),
    early: true,
  },
  {
    name: "a boundary that is not plain text",
    root: multipart("mixed", [text("Body"), file("a.pdf")], { parameters: { boundary: "grün" } }),
    early: false,
  },
  { name: "no boundary in the structure", root: multipart("mixed", [text("Body"), file("a.pdf")], { parameters: {} }), early: false },
  { name: "one plain text", root: text("Only text"), early: false },
  { name: "texts without a file", root: multipart("alternative", [text("Plain"), html("<p>Rich</p>")]), early: false },
  { name: "a text that is itself large", root: multipart("mixed", [text("x".repeat(1024 * 1024 + 1)), file("a.pdf")]), early: false },
];

const between = (boundary: string, children: MimePart[], subtype = "mixed"): MimePart =>
  multipart(subtype, children, { parameters: { boundary } });

/**
 * Messages with a line in the content that starts like one of their boundaries. `doubt`: the message
 * is loaded as a whole, whatever the server makes of that line, or only when the server took it for a boundary.
 */
export const linesLikeBoundaries: { name: string; root: MimePart; doubt: boolean | "if divided there" }[] = [
  ...["m", "mi", "mix"].flatMap((boundary) =>
    [
      { place: "at the start", content: `--${boundary}ture\r\nLast line` },
      { place: "in the middle", content: `First line\r\n--${boundary}ture\r\nLast line` },
      { place: "before a blank line", content: `First line\r\n--${boundary}ture\r\n\r\nLast line` },
      { place: "at the end", content: `First line\r\n--${boundary}ture` },
      { place: "that looks like the last boundary", content: `First line\r\n--${boundary}--ture\r\nLast line` },
      {
        place: "before a quoted header",
        content: `First line\r\n--${boundary}ture\r\nContent-Type: text/plain\r\n\r\nLast line`,
      },
    ].map(({ place, content }) => ({
      name: `a line like the boundary "${boundary}" ${place}`,
      root: between(boundary, [text(content), file("a.pdf")]),
      doubt: true,
    })),
  ),
  {
    name: "a line like a boundary in HTML",
    root: between("mix", [html("<pre>First\r\n--mixture\r\nLast</pre>"), file("a.pdf")]),
    doubt: true,
  },
  {
    name: "a line like the boundary of a nested part",
    root: between("mix", [between("alt", [text("First\r\n--alter\r\nLast"), html("<p>First</p>")], "alternative"), file("a.pdf")]),
    doubt: true,
  },
  {
    name: "a line like the last boundary of a nested part",
    root: between("mix", [between("alt", [text("Plain"), html("<p>First\r\n--alt--er\r\nLast</p>")], "alternative"), file("a.pdf")]),
    doubt: true,
  },
  {
    name: "a line like the outer boundary in a nested part",
    root: between("mix", [between("alt", [text("First\r\n--mixture\r\nLast"), html("<p>First</p>")], "alternative"), file("a.pdf")]),
    doubt: true,
  },
  {
    name: "a line like a boundary behind the attachment",
    root: between("mix", [text("Body"), file("a.pdf"), text("First\r\n--mixture\r\nLast")]),
    doubt: true,
  },
  {
    name: "a line like the last boundary behind the attachment",
    root: between("mix", [text("Body"), file("a.pdf"), text("First\r\n--mix--ture\r\nLast")]),
    doubt: true,
  },
  {
    name: "a line like a boundary between two small attachments",
    root: between("mix", [text("Body"), file("a.pdf"), text("First\r\n--mixture\r\nLast"), file("b.pdf")]),
    doubt: true,
  },
  {
    name: "a line like a boundary between two large attachments",
    root: between("mix", [text("Body"), largeFile("a.pdf"), text("First\r\n--mixture\r\nLast"), largeFile("b.pdf")]),
    doubt: true,
  },
  // To a server that cuts there, the rest of these texts looks like a header without content.
  ...["--mixt\r\nLast", "--mixtu\r\nLast\r\n", "--mixtu\r\n", "--mixture\r\nLast: line\r\n", "--mixABCD\r\nLast"].map((rest) => ({
    name: `the text ${JSON.stringify(rest)} between two large attachments`,
    root: between("mix", [text("Body"), largeFile("a.pdf"), text(`First\r\n${rest}`), largeFile("b.pdf")]),
    doubt: true,
  })),
  {
    name: "a line like the last boundary of a nested part between two large attachments",
    root: between("mix", [largeFile("a.pdf"), between("alt", [text("First\r\n--alt--er\r\nLast")], "alternative"), largeFile("b.pdf")]),
    doubt: true,
  },
  {
    name: "a line like a boundary in an attached text",
    root: between("mix", [
      text("Body"),
      text("First\r\n--mixture\r\nLast", { disposition: "attachment", filename: "notes.txt" }),
      file("b.pdf"),
    ]),
    doubt: true,
  },
  {
    name: "a line like a boundary in a large attached text",
    root: between("mix", [
      text("Body"),
      text(`${"Long line\r\n".repeat(10_000)}--mixture\r\n${"Long line\r\n".repeat(1000)}`, {
        disposition: "attachment",
        filename: "notes.txt",
      }),
      largeFile("b.pdf"),
    ]),
    doubt: "if divided there",
  },
  {
    name: "nested boundaries that begin alike",
    root: between("part", [between("part-alt", [text("Plain"), html("<p>Rich</p>")], "alternative"), file("a.pdf")]),
    doubt: false,
  },
  {
    name: "a nested boundary that is the beginning of the outer one",
    root: between("=_10", [between("=_1", [text("Plain"), html("<p>Rich</p>")], "alternative"), file("a.pdf")]),
    doubt: false,
  },
  { name: "a signature line", root: between("mix", [text("Regards\r\n-- \r\nSender"), file("a.pdf")]), doubt: false },
  {
    name: "texts and pictures in turns",
    root: between("mix", [text("One"), file("1.png"), text("Two"), file("2.png"), text("Three"), file("3.png"), text("")]),
    doubt: false,
  },
  {
    name: "texts and large pictures in turns",
    root: between("mix", [text("One"), largeFile("1.png"), text("Two"), largeFile("2.png"), text("Three"), largeFile("3.png"), text("")]),
    doubt: false,
  },
];

/** Messages whose boundary lines do not divide them as intended, as a server that counts every line sees them. Nothing is shown early. */
export const misplacedBoundaries: { name: string; root: MimePart }[] = [
  {
    name: "a boundary line twice before the attachments",
    root: between("mix", [text("Hello\r\n--mix"), largeFile("a.pdf"), file("b.pdf")]),
  },
  {
    name: "a boundary line twice behind the text and a blank line",
    root: between("mix", [text("Hello\r\n--mix\r\n"), largeFile("a.pdf")]),
  },
  {
    name: "a boundary line twice between two large attachments",
    root: between("mix", [text("Hello"), largeFile("a.pdf"), text("Between\r\n--mix"), largeFile("b.pdf")]),
  },
  { name: "a boundary line twice at the end", root: between("mix", [text("Hello"), largeFile("a.pdf"), text("Last\r\n--mix")]) },
  {
    name: "a line like the last boundary behind the only attachment that the server knows",
    root: between("mix", [text("Hello"), largeFile("a.pdf"), text("--mix--x\r\nSecond text"), file("b.pdf")]),
  },
  {
    name: "such a line behind a nested part",
    root: between("mix", [between("rel", [text("Hello"), largeFile("a.pdf")], "related"), text("--mix--x\r\nSecond text"), file("b.pdf")]),
  },
  {
    name: "the last boundary itself before more parts",
    root: between("mix", [text("Hello"), largeFile("a.pdf"), text("Middle\r\n--mix--\r\nAfter the end"), file("b.pdf")]),
  },
  {
    name: "a long text behind the last boundary",
    root: { ...between("mix", [text("Hello"), largeFile("a.pdf")]), epilogue: "Not a part\r\n".repeat(2_000) },
  },
];
