import { decimal } from "@k2b/stdlib";
import { useLocale } from "@k2b/ui/v2";
import { batch, createEffect, createMemo, createSignal } from "solid-js";
import { fitEdge, outputSize } from "../geometry";
import type { Photo } from "../photo";
import type { SaveFormat } from "../save";
import { asFileStem, endingOf } from "./fileName";
import type { Session } from "./session";

export type OutputSettings = {
  /** Without a format, the photo gets its own, see `ownFormat`. */
  format?: SaveFormat;
  /** 0 to 1. */
  quality: number;
  /** Long edge in pixels, or nothing for every pixel. */
  maxEdge?: number;
};

/** What the person limits. Without a limit, the file has every pixel that the crop leaves. */
export type SizeChoice = "original" | "edge" | "width" | "height" | "both";
export type SizeField = "edge" | "width" | "height";
const fieldsOf: Record<SizeChoice, readonly SizeField[]> = {
  original: [],
  edge: ["edge"],
  width: ["width"],
  height: ["height"],
  both: ["width", "height"],
};
const usualQuality = 0.9;

/**
 * Name, format, quality and size of the file that a person exports. What stands in a field for the size counts at once and not only when the person
 * leaves the field: WebKit leaves it without a word when the area changes or a button is pressed. A text that is no size of
 * this picture stays there, is named, and `ready` holds back the export. Whether it is one depends on the crop, so the size
 * in use always comes from the text that stands there and never from a copy of it.
 */
export const createOutput = (
  photo: Photo,
  session: Session,
  {
    own,
    photoName,
    isShown,
  }: {
    /** The format of the photo, or the one that it gets because no browser can write its own. */
    own: SaveFormat;
    photoName: () => string;
    /** Whether the person sees the settings of this photo. */
    isShown: () => boolean;
  },
) => {
  const locale = useLocale();
  const [chosen, setChosen] = createSignal<Omit<OutputSettings, "maxEdge">>({ quality: usualQuality });
  const change = (next: Partial<Omit<OutputSettings, "maxEdge">>) => setChosen((chosen) => ({ ...chosen, ...next }));
  const [choice, setChoice] = createSignal<SizeChoice>("original");
  const fields = () => fieldsOf[choice()];
  /** The limits that the person is done with. A field that is not shown has none. */
  const [limits, setLimits] = createSignal<Partial<Record<SizeField, number>>>({});
  /** The text of a field while the person writes, and as long as it is no size of the picture. */
  const [typed, setTyped] = createSignal<Partial<Record<SizeField, string>>>({});
  /** The field that still has to be shown and take the focus, because an export found the mistake in it. */
  const [pointedAt, pointAt] = createSignal<SizeField>();

  const measured = (size: { width: number; height: number }) => ({ ...size, edge: Math.max(size.width, size.height) });
  const full = createMemo(() => measured(outputSize(photo, session.state())));

  /** The size that a text means in the language of the editor, or nothing for a text that is no size of this picture. */
  const read = (field: SizeField, text: string): number | undefined => {
    try {
      const length = decimal.toSafeScaled(decimal.parse(text, { locale: locale() }), { scale: 0 });
      return length >= 1 && length <= full()[field] ? length : undefined;
    } catch {
      return undefined;
    }
  };
  const isFieldWrong = (field: SizeField) => {
    const text = typed()[field]?.trim();
    return Boolean(text) && read(field, text!) === undefined;
  };
  const wrongField = () => fields().find(isFieldWrong);
  const isWrong = () => wrongField() !== undefined;
  /** The limit in use. An empty field sets none, and a wrong one changes nothing. */
  const limit = (field: SizeField) => {
    const text = typed()[field]?.trim();
    if (text === undefined || isFieldWrong(field)) return limits()[field];
    return text ? read(field, text) : undefined;
  };
  const settings = createMemo(
    (): OutputSettings => ({
      ...chosen(),
      maxEdge: fields().some((field) => limit(field) !== undefined)
        ? fitEdge(full(), { edge: limit("edge"), width: limit("width"), height: limit("height") })
        : undefined,
    }),
  );
  const result = () => outputSize(photo, session.state(), settings().maxEdge);
  const isFull = () => result().width === full().width && result().height === full().height;
  /** The person is done with a field. A size then stands there as it is used. */
  const finish = (field: SizeField) => {
    if (typed()[field] === undefined || isFieldWrong(field)) return;
    batch(() => {
      setLimits((limits) => ({ ...limits, [field]: limit(field) }));
      setTyped((typed) => ({ ...typed, [field]: undefined }));
    });
  };
  /** The name that the person chose, and the text of its field while they write. Without one, it is that of the photo. */
  const [named, setNamed] = createSignal<string>();
  const [written, setWritten] = createSignal<string>();
  const usualName = createMemo(() => asFileStem(photoName()) || "photo");
  const stem = () => {
    const text = written();
    return (text === undefined ? named() : asFileStem(text)) || usualName();
  };
  /** The person is done with the name, which then stands there as it is used. An empty one is that of the photo again. */
  const finishName = () => {
    if (written() === undefined) return;
    batch(() => {
      setNamed(stem() === usualName() ? undefined : stem());
      setWritten(undefined);
    });
  };
  // A size that was too large fits after the crop became wider, also while the field is not shown.
  createEffect(() => {
    if (isShown()) return;
    for (const field of fields()) finish(field);
    finishName();
  });

  const limitTo = (next: SizeChoice, lengths: Partial<Record<SizeField, number>>) =>
    batch(() => {
      setTyped({});
      setLimits(lengths);
      setChoice(next);
    });
  /** Goes on with the size that the file has now, so another choice alone changes nothing except back to every pixel. */
  const choose = (next: SizeChoice) => {
    const used = measured(result());
    // Inside both, a length that did not limit the picture before does not begin to.
    const now = (field: SizeField) => (next === "both" ? (limit(field) ?? limit("edge") ?? Infinity) : used[field]);
    limitTo(next, Object.fromEntries(fieldsOf[next].filter((field) => now(field) < full()[field]).map((field) => [field, now(field)])));
  };

  const format = () => settings().format ?? own;
  const ending = () => endingOf(format());

  return {
    settings,
    change,
    own,
    /** The format that is exported now. */
    format,
    /** Size of the file that is exported now. */
    result,
    /** Size of the photo as it is shown, with every pixel. */
    full,
    name: {
      /** What stands in the field. */
      text: () => written() ?? stem(),
      type: (text: string) => void setWritten(text),
      finish: finishName,
      /** Goes back to the name from before the person wrote. Whether there was something to take back. */
      takeBack: () => {
        const isChanged = written() !== undefined && written() !== (named() ?? usualName());
        setWritten(undefined);
        return isChanged;
      },
      ending,
      /** The whole name of the file. */
      full: () => `${stem()}${ending()}`,
    },
    /**
     * Says which file is exported now, or nothing while a number is no size of the picture. Two settings with the same file, such
     * as "Original (JPEG)" and "JPEG", are the same.
     */
    file: () => (isWrong() ? undefined : JSON.stringify([stem(), format(), settings().quality, result()])),
    size: {
      choice,
      choose,
      /** Chooses the long edge with this length. */
      limitEdge: (edge: number) => limitTo("edge", { edge }),
      fields,
      text: (field: SizeField) => typed()[field] ?? String(Math.min(limit(field) ?? Infinity, full()[field])),
      type: (field: SizeField, text: string) => void setTyped((typed) => ({ ...typed, [field]: text })),
      finish,
      isFieldWrong,
      isWrong,
      /** The largest number that a field takes. */
      longest: (field: SizeField) => full()[field],
      pointedAt,
      /** The field has the focus now. */
      reached: () => void pointAt(undefined),
    },
    /** Whether the person chose nothing: the name and the format of the photo, the usual quality, and every pixel. */
    isUsual: () => stem() === usualName() && settings().quality === usualQuality && format() === own && !isWrong() && isFull(),
    /** Whether the settings can be used as they stand. If not, it shows where the mistake is. */
    ready: () => {
      const wrong = wrongField();
      if (!wrong) return true;
      pointAt(wrong);
      return false;
    },
  };
};
export type Output = ReturnType<typeof createOutput>;
