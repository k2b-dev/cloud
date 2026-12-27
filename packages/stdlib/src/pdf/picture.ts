import { PDFArray, PDFContext, PDFDict, PDFNumber, type PDFObject, PDFRawStream, PDFRef } from "@cantoo/pdf-lib";
import { openEnd } from "./content";
import type { PdfFile, PdfPicturePlace } from "./contracts";
import { assemble, checkSize, type Limits, type Opened, open, turnOf, visibleBox, visibleSize } from "./engine";
import { type Picture, readPicture } from "./picture-file";
import { MAX_DECODED, name, Pace, Refusal, type Source, type SourcePage } from "./source";

/** `inspect` rounds the size of a page, so a picture up to its edge may be this much larger. In points. */
const SLACK = 0.001;
const NEW_LINE = 10;
const RESOURCES = name("Resources");
const XOBJECT = name("XObject");
const CONTENTS = name("Contents");

const invalid = (message: string) => new Refusal("INVALID_INPUT", message);

/** From points right of and below the top left corner of the visible page to the coordinates of its content. */
const toContent = (source: Source, page: SourcePage) => {
  const { left, bottom, right, top, unit } = visibleBox(source, page);
  const turn = turnOf(source, page);
  return (x: number, y: number): [number, number] => {
    const [across, down] = [x / unit, y / unit];
    if (turn === 90) return [left + down, bottom + across];
    if (turn === 180) return [right - across, bottom + down];
    if (turn === 270) return [right - down, top - across];
    return [left + across, top - down];
  };
};

/** The six numbers that put the picture into its place. */
const matrixOf = (place: Required<PdfPicturePlace>, { seen }: Picture, content: ReturnType<typeof toContent>) => {
  const corner = (x: number, y: number) => {
    const [across, down] = seen(x, y);
    return content(place.x + across * place.width, place.y + down * place.height);
  };
  // A PDF draws a picture into a square of the size 1 that starts at its bottom left corner.
  const [start, right, up] = [corner(0, 1), corner(1, 1), corner(0, 0)];
  return [right[0] - start[0], right[1] - start[1], up[0] - start[0], up[1] - start[1], start[0], start[1]]
    .map((value) => PDFNumber.of(Math.round(value * 1e6) / 1e6).toString())
    .join(" ");
};

const checkPlaces = (places: readonly PdfPicturePlace[], picture: Picture, { source, pages }: Opened) =>
  places.map((place): Required<PdfPicturePlace> => {
    const { page, x, y, width, height = (width * picture.height) / picture.width } = place;
    const found = pages[page - 1];
    if (!found) throw invalid(`There is no page ${page}. The file has ${pages.length}.`);
    if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0)
      throw invalid("A picture needs a position, and a width and height above 0.");
    const size = visibleSize(source, found);
    if (x < -SLACK || y < -SLACK || x + width > size.width + SLACK || y + height > size.height + SLACK)
      throw invalid(`The picture does not fit on page ${page}, which is ${size.width} x ${size.height} points.`);
    return { page, x, y, width, height };
  });

/** What ends everything that the content of a page leaves open, and the content itself if readers skip a part of it. */
const readContent = async (source: Source, page: SourcePage, pace: Pace): Promise<{ end: string; cleaned?: Uint8Array }> => {
  const value = source.get(page.dict.get(CONTENTS));
  const parts: Uint8Array[] = [];
  let size = 0;
  for (const item of value instanceof PDFArray ? source.array(value) : [value]) {
    const stream = source.get(item);
    if (!(stream instanceof PDFRawStream)) continue;
    const part = source.unpack(stream, MAX_DECODED - size);
    size += part.length + 1;
    // A list can name one long part many times.
    if (size > MAX_DECODED) throw new Refusal("TOO_LARGE", `The content of a page unpacks to more than ${MAX_DECODED} bytes.`);
    parts.push(part);
    if (pace.due) await pace.pause();
  }
  const bytes = new Uint8Array(size).fill(NEW_LINE);
  let at = 0;
  for (const part of parts) {
    bytes.set(part, at);
    at += part.length + 1;
  }
  const open = await openEnd(bytes, pace);
  if (!open) throw source.damaged("The content of a page ends in the middle.");
  const end = `${open.text ? "ET " : ""}${"EMC ".repeat(open.marks)}${"Q ".repeat(open.states + 1)}`;
  return open.cleaned ? { end, cleaned: bytes } : { end };
};

/** Tells one picture from another in the ID of the file. */
const hashOf = async (bytes: Uint8Array, pace: Pace) => {
  let hash = 0x811c9dc5;
  for (let at = 0; at < bytes.length; at++) {
    hash = Math.imul(hash ^ bytes[at]!, 0x01000193);
    if ((at & 0xfffff) === 0 && pace.due) await pace.pause();
  }
  return hash >>> 0;
};

/** Puts a picture on pages, on top of what they draw. Everything else stays as `assemble` keeps it. */
export const placePicture = async (
  file: Uint8Array,
  bytes: Uint8Array,
  places: readonly PdfPicturePlace[],
  limits: Limits,
): Promise<PdfFile> => {
  if (places.length === 0) throw invalid("Name at least one place for the picture.");
  checkSize(file, limits, bytes);
  const pace = new Pace(limits.signal);
  await pace.pause();
  const picture = await readPicture(bytes, PDFContext.create(), pace);
  const opened = await open(file, limits);
  const { source, pages } = opened;
  const checked = checkPlaces(places, picture, opened);
  const byPage = new Map<number, Required<PdfPicturePlace>[]>();
  for (const place of checked) {
    const list = byPage.get(place.page - 1) ?? [];
    list.push(place);
    byPage.set(place.page - 1, list);
  }
  const key = `${await hashOf(bytes, pace)} ${checked.map((place) => Object.values(place).join()).join(" ")}`;

  const draw = async (out: PDFContext, refs: readonly PDFRef[], pace: Pace) => {
    const before = out.largestObjectNumber;
    const image = picture.write(out);
    let size = 0;
    for (let number = before + 1; number <= out.largestObjectNumber; number++) size += out.lookup(PDFRef.of(number))?.sizeInBytes() ?? 0;
    const start = out.register(out.stream("q\n"));
    /** Copies of lists that pages share, with the picture in them. */
    const known = new Map<PDFDict, { ref: PDFRef; label: string }>();
    const copyOf = (value: PDFObject | undefined, change: (copy: PDFDict) => string) => {
      const old = out.lookup(value);
      const list = old instanceof PDFDict ? old : PDFDict.withContext(out);
      const found = known.get(list);
      if (found) return found;
      const copy = PDFDict.fromMapWithContext(new Map(source.entriesToCopy(list)), out);
      const entry = { label: change(copy), ref: out.register(copy) };
      known.set(list, entry);
      return entry;
    };
    for (const [index, list] of byPage) {
      const { end, cleaned } = await readContent(source, pages[index]!, pace);
      const page = out.lookup(refs[index], PDFDict);
      const resources = copyOf(page.get(RESOURCES), (copy) => {
        const pictures = copyOf(copy.get(XOBJECT), (names) => {
          let number = 1;
          while (names.has(name(`Picture${number}`))) number++;
          names.set(name(`Picture${number}`), image);
          return `Picture${number}`;
        });
        copy.set(XOBJECT, pictures.ref);
        return pictures.label;
      });
      page.set(RESOURCES, resources.ref);
      const content = toContent(source, pages[index]!);
      const drawing = list.map((place) => `q ${matrixOf(place, picture, content)} cm /${resources.label} Do Q\n`);
      const old = page.get(CONTENTS);
      const lookedUp = out.lookup(old);
      const before = cleaned
        ? [out.register(out.flateStream(cleaned))]
        : lookedUp instanceof PDFArray
          ? source.itemsToCopy(lookedUp)
          : lookedUp && old
            ? [old]
            : [];
      const contents = PDFArray.withContext(out);
      for (const part of [start, ...before, out.register(out.stream(`\n${end}\n${drawing.join("")}`))]) contents.push(part);
      page.set(CONTENTS, contents);
      if (pace.due) await pace.pause();
    }
    return size;
  };
  return assemble(
    opened,
    pages.map((_, index) => ({ index, turn: 0 })),
    limits,
    { key, draw },
  );
};
