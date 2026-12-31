/**
 * Generates messages as an office mailbox and a mailbox full of newsletters hold them. Everything follows from a seed: no
 * text, name, address or file comes from a real message.
 */
import { createCipheriv, createHash } from "node:crypto";
import { crc32, deflateRawSync, deflateSync } from "node:zlib";

/** The language material. The size of a compressed message depends on it, so measurements bring a large one. */
export type Sentences = { german: readonly string[]; english: readonly string[] };
const SENTENCES: Sentences = {
  german: [
    "Die Unterlagen für den Termin am Montag liegen im gemeinsamen Ordner bereit.",
    "Bitte prüfe die Aufstellung und melde dich, wenn eine Angabe fehlt.",
    "Der Versand verschiebt sich um zwei Tage, weil ein Teil noch im Lager fehlt.",
    "Wir haben die Zahlung erhalten und schließen den Vorgang damit ab.",
    "Für die Abrechnung brauchen wir noch die Nummer aus dem letzten Schreiben.",
    "Im Anhang findest du die geänderte Fassung mit den Anmerkungen aus der Besprechung.",
  ],
  english: [
    "The documents for the meeting on Monday are in the shared folder.",
    "Please check the list and tell us when something is missing.",
    "The delivery moves by two days, because one part is not in stock yet.",
    "We received the payment and close the case with this message.",
    "The attached version has the changes that we agreed on last week.",
  ],
};

export class Rng {
  private s: number;
  constructor(
    seed: number,
    readonly sentences: Sentences,
  ) {
    this.s = seed >>> 0 || 1;
  }
  next(): number {
    this.s = (this.s + 0x6d2b79f5) >>> 0;
    let t = this.s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  int(min: number, max: number): number {
    return min + Math.floor(this.next() * (max - min + 1));
  }
  chance(p: number): boolean {
    return this.next() < p;
  }
  pick<T>(list: readonly T[]): T {
    return list[Math.floor(this.next() * list.length)]!;
  }
  /** Low ranks are frequent, roughly as in Zipf's law. */
  zipf(n: number): number {
    return Math.min(n - 1, Math.floor(n ** this.next()) - 1);
  }
  lognormal(median: number, sigma: number): number {
    const u = Math.max(this.next(), 1e-9);
    const v = this.next();
    return median * Math.exp(sigma * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v));
  }
  bytes(n: number): Buffer {
    const key = createHash("md5")
      .update(`${this.int(0, 2 ** 31)}-${this.int(0, 2 ** 31)}`)
      .digest();
    return createCipheriv("aes-128-ctr", key, Buffer.alloc(16)).update(Buffer.alloc(n));
  }
  token(n: number): string {
    return this.bytes(n).toString("base64url").slice(0, n);
  }
}

const STEMS =
  "Rechnung Strom Vertrag Kunden Liefer Termin Versand Projekt Buch Personal Steuer Lager Produkt Preis Angebot Bestell Zahlungs Miet Wohnungs Fahrzeug Reise Kosten Urlaubs Arbeits Werk Bau Garten Küchen Möbel Holz Metall Glas Papier Daten Netz Sicherheits Prüf Mess Wartungs Service Notfall Kranken Unfall Haftpflicht Lebens Alters Renten Sozial Jugend Schul Studien Prüfungs Forschungs Labor Technik Maschinen Anlagen Heizungs Wasser Gas Wärme Energie Solar Wind Verkehrs Bahn Flug Hafen Zoll Export Import Handels Markt Werbe Druck Presse Bild Ton Film Musik Theater Kunst Sport Vereins Mitglieder Spenden Förder Kirchen Gemeinde Stadt Kreis Landes Bundes Amts Gerichts Straf Zivil Erb Grundstücks Haus Dach Fenster Tür Boden Wand Decken".split(
    " ",
  );
const HEADS =
  "nummer übersicht vertrag bericht plan liste anfrage bestätigung prüfung abrechnung verwaltung abteilung leitung gebühr kosten frist termin auftrag schein ausweis karte formular antrag bescheid genehmigung vereinbarung ordnung regelung versicherung nachweis protokoll besprechung planung steuerung lieferung bestellung reklamation rückgabe änderung kündigung verlängerung erhöhung senkung bewertung schulung einweisung wartung reparatur montage reinigung lagerung entsorgung beratung betreuung vertretung zuständigkeit".split(
    " ",
  );
const FIRST =
  "Anna Ben Clara David Elif Finn Greta Hannes Ida Jonas Katrin Lars Mia Noah Olga Paul Rosa Sven Tina Uwe Vera Willi Yara Zoe Murat Aylin Jürgen Jörg Käthe Björn Søren Chloé José".split(
    " ",
  );
const LAST =
  "Müller Schmidt Schneider Fischer Weber Meyer Wagner Becker Schulz Hoffmann Schäfer Koch Bauer Richter Klein Wolf Schröder Neumann Schwarz Zimmermann Braun Krüger Hofmann Hartmann Lange Werner Krause Lehmann Köhler Maier Größmann Yılmaz Nowak Özdemir Straßer".split(
    " ",
  );
const DOMAINS = Array.from(
  { length: 900 },
  (_, i) =>
    `${STEMS[i % STEMS.length]!.toLowerCase()
      .normalize("NFKD")
      .replace(/[^a-z]/g, "")}${i}.example`,
);

type Person = { name: string; address: string };
const PEOPLE: Person[] = Array.from({ length: 6000 }, (_, i) => {
  const first = FIRST[i % FIRST.length]!;
  const last = `${LAST[Math.floor(i / FIRST.length) % LAST.length]!}${i > 1100 ? STEMS[i % STEMS.length]!.toLowerCase() : ""}`;
  const local = `${first}.${last}`
    .toLowerCase()
    .replaceAll("ß", "ss")
    .normalize("NFKD")
    .replace(/[^a-z.]/g, "");
  return { name: `${first} ${last}`, address: `${local}${i}@${DOMAINS[i % DOMAINS.length]}` };
});

/** A rare word: a compound, a number or a name. */
const rareWord = (r: Rng): string => {
  const roll = r.next();
  if (roll < 0.45) return `${STEMS[r.zipf(STEMS.length)]!}${HEADS[r.zipf(HEADS.length)]!}`;
  if (roll < 0.6) return `${STEMS[r.zipf(STEMS.length)]!}${STEMS[r.zipf(STEMS.length)]!.toLowerCase()}${HEADS[r.zipf(HEADS.length)]!}`;
  if (roll < 0.75) return `RE-${r.int(2020, 2026)}-${r.int(1, 99999)}`;
  if (roll < 0.85) return `${r.int(1, 28)}.${r.int(1, 12)}.${r.int(2023, 2026)}`;
  if (roll < 0.9) return `${r.int(1, 9999)},${r.int(10, 99)} €`;
  return PEOPLE[r.zipf(PEOPLE.length)]!.name;
};

const sentence = (r: Rng, english: boolean): string => {
  const words = r.pick(english ? r.sentences.english : r.sentences.german).split(" ");
  // About every eleventh word is a rare one. Otherwise a large mailbox would have far too few different words.
  for (let i = 1; i < words.length; i++) if (r.chance(0.09)) words[i] = rareWord(r);
  return words.join(" ");
};

const prose = (r: Rng, words: number, english: boolean): string => {
  const out: string[] = [];
  let count = 0;
  while (count < words) {
    const paragraph: string[] = [];
    for (let i = r.int(1, 4); i > 0 && count < words; i--) {
      const text = sentence(r, english);
      paragraph.push(text);
      count += text.split(" ").length;
    }
    out.push(paragraph.join(" "));
  }
  return out.join("\n\n");
};

const escapeHtml = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const wrap = (text: string, prefix = "", width = 76): string =>
  text
    .split("\n")
    .flatMap((line) => {
      const out: string[] = [];
      let current = "";
      for (const word of line.split(" ")) {
        if (current && current.length + word.length + 1 > width) {
          out.push(current);
          current = word;
        } else current = current ? `${current} ${word}` : word;
      }
      out.push(current);
      return out;
    })
    .map((line) => (prefix ? `${prefix}${line}` : line))
    .join("\n");

const signature = (p: Person, r: Rng): string =>
  `Mit freundlichen Grüßen\n${p.name}\n\n${p.address.split("@")[1]} GmbH\nIndustriestraße ${r.int(1, 90)}, ${r.int(10000, 99999)} Musterstadt\nTel. +49 ${r.int(100, 999)} ${r.int(100000, 999999)}\n${p.address}`;

/** Markup as Outlook writes it for every paragraph. */
const outlookHtml = (paragraphs: string[]): string =>
  paragraphs
    .map(
      (p) =>
        `<p class="MsoNormal" style="margin:0cm;font-size:11.0pt;font-family:&quot;Calibri&quot;,sans-serif"><span lang="DE" style="font-size:10.0pt;font-family:&quot;Arial&quot;,sans-serif;color:#1F3864;mso-fareast-language:EN-US">${escapeHtml(p).replaceAll("\n", "<br>\r\n")}<o:p></o:p></span></p>`,
    )
    .join("\r\n");
const outlookPage = (body: string): string =>
  `<html xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word" xmlns:m="http://schemas.microsoft.com/office/2004/12/omml" xmlns="http://www.w3.org/TR/REC-html40"><head><meta http-equiv="Content-Type" content="text/html; charset=utf-8"><meta name="Generator" content="Microsoft Word 15 (filtered medium)"><!--[if !mso]><style>v\\:* {behavior:url(#default#VML);} o\\:* {behavior:url(#default#VML);} w\\:* {behavior:url(#default#VML);} .shape {behavior:url(#default#VML);}</style><![endif]--><style><!--
/* Font Definitions */ @font-face {font-family:"Cambria Math"; panose-1:2 4 5 3 5 4 6 3 2 4;} @font-face {font-family:Calibri; panose-1:2 15 5 2 2 2 4 3 2 4;}
/* Style Definitions */ p.MsoNormal, li.MsoNormal, div.MsoNormal {margin:0cm; font-size:11.0pt; font-family:"Calibri",sans-serif; mso-ligatures:standardcontextual; mso-fareast-language:EN-US;} a:link, span.MsoHyperlink {mso-style-priority:99; color:#0563C1; text-decoration:underline;}
@page WordSection1 {size:612.0pt 792.0pt; margin:70.85pt 70.85pt 2.0cm 70.85pt;} div.WordSection1 {page:WordSection1;} --></style></head><body lang="DE" link="#0563C1" vlink="#954F72" style="word-wrap:break-word"><div class="WordSection1">${body}</div></body></html>`;

/** A newsletter: a fixed template for each sender, other texts in each message, and a long tracking token in each link. */
const newsletter = (r: Rng, sender: number, items: number, english: boolean) => {
  const color = `#${((sender * 7919) % 0xffffff).toString(16).padStart(6, "0")}`;
  const link = () => `https://klick.${DOMAINS[sender]}/ls/click?upn=${r.token(r.int(90, 260))}`;
  const texts: string[] = [];
  const blocks = Array.from({ length: items }, () => {
    const title = sentence(r, english).slice(0, 80);
    const text = prose(r, r.int(15, 60), english);
    texts.push(`${title}\n${text}\n${link()}`);
    return `<table role="presentation" align="center" width="600" cellpadding="0" cellspacing="0" border="0" class="row row-${sender}" style="width:600px;max-width:600px;border-collapse:collapse;mso-table-lspace:0pt;mso-table-rspace:0pt;background-color:#ffffff;margin:0 auto;"><tbody><tr><td class="column" width="33.333%" style="mso-table-lspace:0pt;mso-table-rspace:0pt;font-weight:400;text-align:left;padding:10px 20px 10px 20px;vertical-align:top;border:0px;"><a href="${link()}" target="_blank" style="outline:none;text-decoration:none;" tabindex="-1"><img src="https://bilder.${DOMAINS[sender]}/kampagne/${r.int(1000, 9999)}/${r.token(22)}.jpg" width="180" style="display:block;height:auto;border:0;width:180px;max-width:100%;" alt="${escapeHtml(title)}"></a></td><td class="column" width="66.666%" style="mso-table-lspace:0pt;mso-table-rspace:0pt;font-weight:400;text-align:left;padding:10px 20px 10px 0px;vertical-align:top;border:0px;"><h2 style="margin:0;color:${color};direction:ltr;font-family:Arial,'Helvetica Neue',Helvetica,sans-serif;font-size:20px;font-weight:700;letter-spacing:normal;line-height:120%;text-align:left;margin-top:0;margin-bottom:8px;"><a href="${link()}" style="color:${color};text-decoration:none;" target="_blank">${escapeHtml(title)}</a></h2><div style="color:#444444;direction:ltr;font-family:Arial,'Helvetica Neue',Helvetica,sans-serif;font-size:14px;font-weight:400;letter-spacing:0px;line-height:150%;text-align:left;mso-line-height-alt:21px;">${text
      .split("\n\n")
      .map((p) => `<p style="margin:0;margin-bottom:12px;">${escapeHtml(p)}</p>`)
      .join(
        "",
      )}</div><!--[if mso]><v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" xmlns:w="urn:schemas-microsoft-com:office:word" href="#" style="height:38px;width:150px;v-text-anchor:middle;" arcsize="11%" stroke="false" fillcolor="${color}"><w:anchorlock/><center><![endif]--><a href="${link()}" target="_blank" style="text-decoration:none;display:inline-block;color:#ffffff;background-color:${color};border-radius:4px;width:auto;border:0px solid transparent;padding:5px 20px;font-family:Arial,'Helvetica Neue',Helvetica,sans-serif;font-size:14px;text-align:center;mso-border-alt:none;word-break:keep-all;">Mehr erfahren</a><!--[if mso]></center></v:roundrect><![endif]--></td></tr></tbody></table>`;
  });
  const html = `<!DOCTYPE html><html xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office" lang="de"><head><title></title><meta http-equiv="Content-Type" content="text/html; charset=utf-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"><!--[if mso]><xml><o:OfficeDocumentSettings><o:PixelsPerInch>96</o:PixelsPerInch><o:AllowPNG/></o:OfficeDocumentSettings></xml><![endif]--><style>*{box-sizing:border-box}body{margin:0;padding:0}a[x-apple-data-detectors]{color:inherit!important;text-decoration:inherit!important}#MessageViewBody a{color:inherit;text-decoration:none}p{line-height:inherit}.desktop_hide,.desktop_hide table{mso-hide:all;display:none;max-height:0;overflow:hidden}.image_block img+div{display:none}@media (max-width:620px){.mobile_hide{display:none}.row-content{width:100%!important}.stack .column{width:100%;display:block}.mobile_hide{min-height:0;max-height:0;max-width:0;overflow:hidden;font-size:0}}</style></head><body style="background-color:#f2f2f2;margin:0;padding:0;-webkit-text-size-adjust:none;text-size-adjust:none;">${blocks.join("\n")}<div style="font-size:11px;color:#888888;text-align:center">Sie erhalten diese Nachricht an ${r.pick(PEOPLE).address}. <a href="${link()}">Abmelden</a></div><img src="https://klick.${DOMAINS[sender]}/open?u=${r.token(160)}" width="1" height="1" alt=""></body></html>`;
  return { html, text: texts.join("\n\n") };
};

const zip = (files: { name: string; data: Buffer; store?: boolean }[]): Buffer => {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const file of files) {
    const body = file.store ? file.data : deflateRawSync(file.data);
    const name = Buffer.from(file.name);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(20, 4);
    head.writeUInt16LE(file.store ? 0 : 8, 8);
    head.writeUInt32LE(crc32(file.data), 14);
    head.writeUInt32LE(body.length, 18);
    head.writeUInt32LE(file.data.length, 22);
    head.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    head.copy(central, 10, 8, 30);
    central.writeUInt32LE(offset, 42);
    locals.push(head, name, body);
    centrals.push(central, name);
    offset += 30 + name.length + body.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
};

const docx = (r: Rng, words: number, media: number): Buffer => {
  const body = prose(r, words, false)
    .split("\n\n")
    .map(
      (p) =>
        `<w:p w:rsidR="00${r.int(100000, 999999)}" w:rsidRDefault="00${r.int(100000, 999999)}"><w:pPr><w:spacing w:after="120"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial"/><w:sz w:val="20"/></w:rPr><w:t xml:space="preserve">${escapeHtml(p)}</w:t></w:r></w:p>`,
    )
    .join("");
  return zip([
    {
      name: "[Content_Types].xml",
      data: Buffer.from(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="jpeg" ContentType="image/jpeg"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
      ),
    },
    {
      name: "_rels/.rels",
      data: Buffer.from(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
      ),
    },
    {
      name: "word/document.xml",
      data: Buffer.from(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`,
      ),
    },
    ...(media > 0 ? [{ name: "word/media/image1.jpeg", data: jpeg(r, media), store: true }] : []),
  ]);
};

const jpeg = (r: Rng, size: number): Buffer =>
  Buffer.concat([Buffer.from("ffd8ffe000104a46494600010101004800480000", "hex"), r.bytes(Math.max(size, 64)), Buffer.from("ffd9", "hex")]);

const WINANSI = (text: string) => Buffer.from(text.replaceAll("€", "EUR").replace(/[^\x20-\xff]/gu, "-"), "latin1");
const pdf = (r: Rng, words: number, imageBytes: number): Buffer => {
  const lines = wrap(prose(r, words, false), "", 95).split("\n");
  const pages: string[][] = [];
  for (let i = 0; i < lines.length; i += 60) pages.push(lines.slice(i, i + 60));
  const objects: Buffer[] = [];
  const add = (data: Buffer | string) => objects.push(typeof data === "string" ? Buffer.from(data, "latin1") : data);
  const stream = (dict: string, data: Buffer) =>
    Buffer.concat([Buffer.from(`<< ${dict} /Length ${data.length} >>\nstream\n`, "latin1"), data, Buffer.from("\nendstream")]);
  add("<< /Type /Catalog /Pages 2 0 R >>");
  add(`<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${5 + i * 2} 0 R`).join(" ")}] >>`);
  add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
  add(
    stream(
      "/Type /XObject /Subtype /Image /Width 640 /Height 480 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode",
      jpeg(r, imageBytes),
    ),
  );
  pages.forEach((page, i) => {
    add(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> /XObject << /Im1 4 0 R >> >> /Contents ${6 + i * 2} 0 R >>`,
    );
    const text = Buffer.concat([
      Buffer.from("BT /F1 10 Tf 12 TL 50 790 Td\n"),
      ...page.flatMap((line) => [Buffer.from("("), WINANSI(line.replace(/([()\\])/gu, "\\$1")), Buffer.from(") Tj T*\n")]),
      Buffer.from("ET\n"),
    ]);
    add(stream("/Filter /FlateDecode", deflateSync(text)));
  });
  const parts: Buffer[] = [Buffer.from("%PDF-1.4\n%\xe2\xe3\xcf\xd3\n", "latin1")];
  let position = parts[0]!.length;
  const offsets: number[] = [];
  objects.forEach((object, i) => {
    const chunk = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`), object, Buffer.from("\nendobj\n")]);
    offsets.push(position);
    position += chunk.length;
    parts.push(chunk);
  });
  parts.push(
    Buffer.from(
      `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${position}\n%%EOF\n`,
    ),
  );
  return Buffer.concat(parts);
};

type FileKind = "pdf" | "image" | "office" | "archive" | "text";
type MailFile = { name: string; type: string; data: Buffer; kind: FileKind; inline?: string };
const makeFile = (r: Rng, kind: FileKind): MailFile => {
  const base = `${STEMS[r.zipf(STEMS.length)]!}${r.pick(HEADS)}_${r.int(2023, 2026)}-${r.int(1, 9999)}`;
  if (kind === "pdf")
    return {
      kind,
      name: `${base}.pdf`,
      type: "application/pdf",
      data: pdf(r, Math.min(20_000, Math.round(r.lognormal(700, 0.9))), Math.min(8e6, Math.round(r.lognormal(90_000, 1.3)))),
    };
  if (kind === "image")
    return {
      kind,
      name: `IMG_${r.int(1000, 9999)}.jpg`,
      type: "image/jpeg",
      data: jpeg(r, Math.min(6e6, Math.round(r.lognormal(700_000, 1)))),
    };
  if (kind === "office")
    return {
      kind,
      name: `${base}.docx`,
      type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      data: docx(r, Math.min(20_000, Math.round(r.lognormal(800, 0.9))), r.chance(0.4) ? Math.round(r.lognormal(120_000, 1)) : 0),
    };
  if (kind === "archive")
    return {
      kind,
      name: `${base}.zip`,
      type: "application/zip",
      data: zip([{ name: "daten.bin", data: r.bytes(Math.min(6e6, Math.round(r.lognormal(800_000, 1)))), store: true }]),
    };
  const rows = Array.from(
    { length: Math.round(r.lognormal(150, 1)) },
    (_, i) => `${i + 1};${rareWord(r)};${rareWord(r)};${r.int(1, 99999)},${r.int(10, 99)}`,
  );
  return { kind, name: `${base}.csv`, type: "text/csv", data: Buffer.from(`Nr;Bezeichnung;Zuordnung;Betrag\r\n${rows.join("\r\n")}\r\n`) };
};
const randomFileKind = (r: Rng): FileKind => {
  const x = r.next();
  return x < 0.45 ? "pdf" : x < 0.7 ? "image" : x < 0.9 ? "office" : x < 0.95 ? "archive" : "text";
};

const base64Lines = (data: Buffer, width: number, eol: string): string => {
  const text = data.toString("base64");
  const lines: string[] = [];
  for (let i = 0; i < text.length; i += width) lines.push(text.slice(i, i + width));
  return lines.join(eol);
};
const quotedPrintable = (text: string): string => {
  const out: string[] = [];
  for (const line of text.split(/\r?\n/u)) {
    let current = "";
    const bytes = Buffer.from(line);
    for (let i = 0; i < bytes.length; i++) {
      const b = bytes[i]!;
      const plain = (b >= 33 && b <= 126 && b !== 61) || ((b === 32 || b === 9) && i < bytes.length - 1);
      const piece = plain ? String.fromCharCode(b) : `=${b.toString(16).toUpperCase().padStart(2, "0")}`;
      if (current.length + piece.length > 75) {
        out.push(`${current}=`);
        current = "";
      }
      current += piece;
    }
    out.push(current);
  }
  return out.join("\r\n");
};
const word = (text: string) => (/^[\x20-\x7e]*$/u.test(text) ? text : `=?UTF-8?B?${Buffer.from(text).toString("base64")}?=`);
const textPart = (r: Rng, type: string, text: string): string => {
  const x = r.next();
  const encoding = x < 0.6 ? "quoted-printable" : x < 0.85 ? "8bit" : "base64";
  const body =
    encoding === "quoted-printable"
      ? quotedPrintable(text)
      : encoding === "8bit"
        ? text.replace(/\r?\n/gu, "\r\n")
        : base64Lines(Buffer.from(text), 76, "\r\n");
  return `Content-Type: ${type}; charset="utf-8"\r\nContent-Transfer-Encoding: ${encoding}\r\n\r\n${body}\r\n`;
};
const filePart = (r: Rng, file: MailFile): string => {
  // 95 % of the programs write 76 characters in a line, the others another width, and 1 % irregular lines.
  const x = r.next();
  const width = x < 0.95 ? 76 : x < 0.98 ? 72 : 60;
  let body = base64Lines(file.data, width, "\r\n");
  if (x > 0.99) body = body.replace("\r\n", "\r\n \r\n");
  return `Content-Type: ${file.type}; name="${word(file.name)}"\r\nContent-Description: ${word(file.name)}\r\nContent-Disposition: ${file.inline ? "inline" : "attachment"}; filename="${word(file.name)}"; size=${file.data.length}\r\n${file.inline ? `Content-ID: <${file.inline}>\r\n` : ""}Content-Transfer-Encoding: base64\r\n\r\n${body}\r\n`;
};
const multipart = (r: Rng, subtype: string, parts: string[], extra = ""): string => {
  const boundary = `----=_Part_${r.int(100000, 999999)}_${r.token(24)}`;
  return `Content-Type: multipart/${subtype};${extra} boundary="${boundary}"\r\n\r\n${parts.map((p) => `--${boundary}\r\n${p}`).join("")}--${boundary}--\r\n`;
};

const receivedHeaders = (r: Rng, from: Person, date: Date, bulk: boolean): string => {
  const domain = from.address.split("@")[1]!;
  const stamp = date.toUTCString().replace("GMT", "+0000");
  const hop = (a: string, b: string) =>
    `Received: from ${a} (${a} [203.0.113.${r.int(1, 250)}])\r\n\tby ${b} with ESMTPS id ${r.token(14)}\r\n\t(version=TLS1_3 cipher=TLS_AES_256_GCM_SHA384 bits=256/256);\r\n\t${stamp}\r\n`;
  const signatureText = base64Lines(r.bytes(256), 64, "\r\n\t ");
  return [
    `Return-Path: <${bulk ? `bounce-${r.token(30)}@` : `${from.address.split("@")[0]}@`}${domain}>\r\n`,
    ...Array.from({ length: r.int(2, 5) }, (_, i) => hop(`mx${i}.${domain}`, `mail${i}.empfang.example`)),
    `Authentication-Results: mail0.empfang.example;\r\n\tdkim=pass header.d=${domain} header.s=s1 header.b="${r.token(8)}";\r\n\tspf=pass smtp.mailfrom=${domain};\r\n\tdmarc=pass (policy=quarantine) header.from=${domain}\r\n`,
    `DKIM-Signature: v=1; a=rsa-sha256; c=relaxed/relaxed; d=${domain}; s=s1;\r\n\th=From:To:Subject:Date:Message-ID:MIME-Version:Content-Type;\r\n\tbh=${r.bytes(32).toString("base64")};\r\n\tb=${signatureText}\r\n`,
    r.chance(0.5)
      ? `ARC-Seal: i=1; a=rsa-sha256; t=${r.int(1.6e9, 1.79e9)}; cv=none; d=empfang.example; s=arc;\r\n\tb=${base64Lines(r.bytes(256), 64, "\r\n\t ")}\r\nARC-Message-Signature: i=1; a=rsa-sha256; c=relaxed/relaxed; d=empfang.example; s=arc;\r\n\tbh=${r.bytes(32).toString("base64")};\r\n\tb=${base64Lines(r.bytes(256), 64, "\r\n\t ")}\r\n`
      : "",
    `X-Spam-Status: No, score=${(-r.next() * 4).toFixed(1)} required=5.0 tests=BAYES_00,DKIM_SIGNED,DKIM_VALID,HTML_MESSAGE,SPF_PASS autolearn=ham\r\n`,
  ].join("");
};

type MailKind = "short" | "newsletter" | "thread" | "attachment" | "system";
export type GeneratedMail = {
  kind: MailKind;
  subject: string;
  from: Person;
  to: Person[];
  cc: Person[];
  date: Date;
  messageId: string;
  inReplyTo: string | null;
  references: string[];
  files: MailFile[];
  raw: Buffer;
};
export type MixName = "office" | "newsletters";
/** `office` is the mailbox of an office. `newsletters` is almost only bulk and system mail with few attachments. */
const MIXES: Record<MixName, { shares: [MailKind, number][]; logo: number; pool: number }> = {
  office: {
    shares: [
      ["short", 0.4],
      ["newsletter", 0.22],
      ["thread", 0.23],
      ["attachment", 0.15],
    ],
    logo: 0.35,
    pool: 0.35,
  },
  newsletters: {
    shares: [
      ["newsletter", 0.55],
      ["system", 0.33],
      ["short", 0.1],
      ["attachment", 0.02],
    ],
    logo: 0.05,
    pool: 0,
  },
};
const END = Date.UTC(2026, 11, 20);

const subjectLine = (r: Rng, english: boolean): string => {
  const words = sentence(r, english).split(" ").slice(0, r.int(2, 8));
  if (r.chance(0.5)) words.push(rareWord(r));
  return words.join(" ").replace(/[.,:]$/u, "");
};

export function* generateMessages(mix: MixName, count: number, sentences: Sentences = SENTENCES, seed = 1): Generator<GeneratedMail> {
  const config = MIXES[mix];
  const pools = new Rng(4711, sentences);
  const logos: MailFile[] = Array.from({ length: 30 }, (_, i) => ({
    kind: "image",
    name: `image00${i % 9}.png`,
    type: "image/png",
    data: jpeg(pools, pools.int(5_000, 40_000)),
    inline: `image${i}.png@01DB${pools.token(8)}`,
  }));
  const shared = Array.from({ length: 40 }, () => makeFile(pools, randomFileKind(pools)));
  const r = new Rng(seed * 7919 + (mix === "office" ? 1 : 2), sentences);
  const own: Person = { name: "Postfach Büro", address: "buero@empfang.example" };
  const threads: { subject: string; ids: string[]; history: { from: Person; date: Date; text: string }[]; people: Person[] }[] = [];
  for (let i = 0; i < count; i++) {
    let x = r.next();
    let kind: MailKind = config.shares.at(-1)![0];
    for (const [name, share] of config.shares) {
      if (x < share) {
        kind = name;
        break;
      }
      x -= share;
    }
    const english = r.chance(0.2);
    const date = new Date(END - (count - i) * Math.min(600_000, (4 * 365 * 86_400_000) / count));
    let from = PEOPLE[r.zipf(PEOPLE.length)]!;
    const to = [own, ...Array.from({ length: r.chance(0.25) ? r.int(1, 6) : 0 }, () => PEOPLE[r.zipf(PEOPLE.length)]!)];
    const cc = Array.from({ length: r.chance(0.2) ? r.int(1, 5) : 0 }, () => PEOPLE[r.zipf(PEOPLE.length)]!);
    let subject = subjectLine(r, english);
    let inReplyTo: string | null = null;
    let references: string[] = [];
    const files: MailFile[] = [];
    let plain: string | null = null;
    let html: string | null = null;
    const bulk = kind === "newsletter" || kind === "system";
    if (kind === "newsletter") {
      const sender = r.zipf(120);
      from = { name: `Neues von ${DOMAINS[sender]}`, address: `news@${DOMAINS[sender]}` };
      const result = newsletter(r, sender, r.int(6, 28), english);
      html = result.html;
      plain = r.chance(0.6) ? result.text : null;
    } else if (kind === "system") {
      const sender = r.zipf(60) + 200;
      from = { name: `Meldung ${DOMAINS[sender]}`, address: `noreply@${DOMAINS[sender]}` };
      const lines = Array.from({ length: r.int(4, 14) }, () => `${rareWord(r)}: ${rareWord(r)}`);
      plain = `Hallo,\n\nes gibt eine neue Meldung:\n\n${lines.join("\n")}\n\nhttps://app.${DOMAINS[sender]}/v/${r.token(40)}\n`;
      html = outlookPage(outlookHtml([plain]));
    } else {
      const words = Math.max(8, Math.round(r.lognormal(kind === "thread" ? 70 : 60, 0.8)));
      const text = `${r.pick(["Hallo", "Guten Tag", "Sehr geehrte Damen und Herren", "Hi", "Moin"])},\n\n${prose(r, words, english)}\n\n${signature(from, r)}`;
      if (kind === "thread") {
        let thread = threads.length > 0 && r.chance(0.75) ? r.pick(threads.slice(-60)) : undefined;
        if (!thread) {
          thread = { subject, ids: [`<${r.token(24)}@${from.address.split("@")[1]}>`], people: [from], history: [] };
          for (let k = r.int(1, 5); k > 0; k--)
            thread.history.push({
              from: r.pick(PEOPLE),
              date: new Date(date.getTime() - k * 7_200_000),
              text: `${prose(r, Math.round(r.lognormal(70, 0.7)), english)}\n\n${signature(from, r)}`,
            });
          threads.push(thread);
        }
        subject = `AW: ${thread.subject}`;
        references = thread.ids.slice(-12);
        inReplyTo = thread.ids.at(-1)!;
        const history = [...thread.history].reverse().slice(0, 14);
        plain = `${text}\n\n${history
          .map((h, depth) =>
            wrap(
              `Am ${h.date.toISOString().slice(0, 16)} schrieb ${h.from.name} <${h.from.address}>:\n\n${h.text}`,
              `${">".repeat(Math.min(depth + 1, 6))} `,
            ),
          )
          .join("\n>\n")}`;
        html = outlookPage(
          `${outlookHtml(text.split("\n\n"))}${history
            .map(
              (h) =>
                `<div><div style="border:none;border-top:solid #E1E1E1 1.0pt;padding:3.0pt 0cm 0cm 0cm">${outlookHtml([`Von: ${h.from.name} <${h.from.address}>\nGesendet: ${h.date.toISOString()}\nBetreff: ${thread.subject}`])}</div>${outlookHtml(h.text.split("\n\n"))}</div>`,
            )
            .join("")}`,
        );
        thread.history.push({ from, date, text });
      } else {
        plain = text;
        html = r.chance(0.7) ? outlookPage(outlookHtml(text.split("\n\n"))) : null;
      }
      if (html && r.chance(config.logo)) {
        const logo = logos[r.zipf(logos.length)]!;
        files.push(logo);
        html = html.replace("</div></body>", `<img width="180" height="60" src="cid:${logo.inline}" alt="Logo"></div></body>`);
      }
      if (kind === "attachment")
        for (let k = r.chance(0.6) ? 1 : r.int(2, 4); k > 0; k--)
          files.push(r.chance(config.pool) ? shared[r.zipf(shared.length)]! : makeFile(r, randomFileKind(r)));
    }
    const messageId = `<${r.token(28)}@${from.address.split("@")[1]}>`;
    if (kind === "thread") threads.find((t) => t.ids.at(-1) === inReplyTo)?.ids.push(messageId);
    const texts = [plain === null ? null : textPart(r, "text/plain", plain), html === null ? null : textPart(r, "text/html", html)].filter(
      (p) => p !== null,
    );
    let content = texts.length === 1 ? texts[0]! : multipart(r, "alternative", texts);
    const inline = files.filter((f) => f.inline);
    const attached = files.filter((f) => !f.inline);
    if (inline.length > 0)
      content = multipart(r, "related", [content, ...inline.map((f) => filePart(r, f))], ' type="multipart/alternative";');
    if (attached.length > 0) content = multipart(r, "mixed", [content, ...attached.map((f) => filePart(r, f))]);
    const list = (people: Person[]) => people.map((p) => `${word(p.name)} <${p.address}>`).join(",\r\n\t");
    const head = [
      receivedHeaders(r, from, date, bulk),
      `From: ${list([from])}\r\nTo: ${list(to)}\r\n`,
      cc.length > 0 ? `Cc: ${list(cc)}\r\n` : "",
      `Subject: ${word(subject)}\r\nDate: ${date.toUTCString().replace("GMT", "+0000")}\r\nMessage-ID: ${messageId}\r\n`,
      inReplyTo ? `In-Reply-To: ${inReplyTo}\r\nReferences: ${references.join("\r\n\t")}\r\n` : "",
      bulk
        ? `List-Unsubscribe: <https://klick.${from.address.split("@")[1]}/u/${r.token(120)}>, <mailto:abmelden-${r.token(40)}@${from.address.split("@")[1]}>\r\nList-Unsubscribe-Post: List-Unsubscribe=One-Click\r\nPrecedence: bulk\r\nFeedback-ID: ${r.int(1, 99999)}:${r.token(20)}\r\n`
        : `Thread-Topic: ${word(subject)}\r\nThread-Index: ${r.bytes(22).toString("base64")}\r\nX-MS-Exchange-Organization-AuthAs: Anonymous\r\nX-Mailer: Microsoft Outlook 16.0\r\n`,
      "MIME-Version: 1.0\r\n",
    ].join("");
    yield { kind, subject, from, to, cc, date, messageId, inReplyTo, references, files, raw: Buffer.from(head + content) };
  }
}
