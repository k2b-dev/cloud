import { decimal } from "@k2b/stdlib";
import { useLocale } from "@k2b/ui/v2";
import { batch, createEffect, createMemo, createSignal } from "solid-js";
import { outputSize } from "../geometry";
import type { Photo } from "../photo";
import type { SaveFormat } from "../save";
import type { Session } from "./session";

export type OutputSettings = {
  /** Without a format, the photo gets its own, see `ownFormat`. */
  format?: SaveFormat;
  /** 0 to 1. */
  quality: number;
  /** Long edge in pixels, or nothing for every pixel. */
  maxEdge?: number;
};

/**
 * Format, quality and size of the file. What stands in the field for the long edge counts at once and not only when the
 * person leaves the field: WebKit leaves it without a word when the area changes or a button is pressed. A text that is no
 * size of this picture stays there, is named, and `ready` holds back the save. Whether it is one depends on the crop, so
 * the size in use always comes from the text that stands there and never from a copy of it.
 */
export const createOutput = (
  photo: Photo,
  session: Session,
  own: SaveFormat,
  /** The place where the person changes the settings. */
  { shown, show }: { shown: () => boolean; show: () => void },
) => {
  const locale = useLocale();
  const [chosen, setChosen] = createSignal<OutputSettings>({ quality: 0.9 });
  const change = (next: Partial<OutputSettings>) => setChosen((chosen) => ({ ...chosen, ...next }));
  /** Whether the field still has to take the focus, because a save found the mistake in it. */
  const [pointedAt, pointAt] = createSignal(false);

  const longest = () => {
    const { width, height } = outputSize(photo, session.state());
    return Math.max(width, height);
  };

  /** The text of the field while the person writes, and as long as it is no size of the picture. */
  const [typed, setTyped] = createSignal<string>();
  /** The size that a text means in the language of the editor, or nothing for a text that is no size of this picture. */
  const read = (text: string): number | undefined => {
    try {
      const edge = decimal.toSafeScaled(decimal.parse(text, { locale: locale() }), { scale: 0 });
      return edge >= 1 && edge <= longest() ? edge : undefined;
    } catch {
      return undefined;
    }
  };
  const isWrong = () => {
    const text = typed()?.trim();
    return Boolean(text) && read(text!) === undefined;
  };
  /** The settings in use. An empty field means every pixel, and a wrong one changes nothing. */
  const settings = createMemo((): OutputSettings => {
    const text = typed()?.trim();
    return text === undefined || isWrong() ? chosen() : { ...chosen(), maxEdge: text ? read(text) : undefined };
  });
  const result = () => outputSize(photo, session.state(), settings().maxEdge);
  const usedEdge = () => Math.max(result().width, result().height);
  /** The person is done with the field. A size then stands there as it is used. */
  const finish = () => {
    if (typed() === undefined || isWrong()) return;
    batch(() => {
      setChosen(settings());
      setTyped(undefined);
    });
  };
  // A size that was too large fits after the crop became wider, also while the field is not shown.
  createEffect(() => {
    if (!shown()) finish();
  });

  return {
    settings,
    change,
    own,
    /** The format that is saved now. */
    format: () => settings().format ?? own,
    /** Size of the file that is saved now. */
    result,
    /** Says which file is saved now. Two settings with the same file, such as "Original (JPEG)" and "JPEG", are the same. */
    file: () => JSON.stringify([settings().format ?? own, settings().quality, result()]),
    longest,
    edge: {
      text: () => typed() ?? String(usedEdge()),
      type: (text: string) => void setTyped(text),
      finish,
      isWrong,
      pointedAt,
      /** The field has the focus now. */
      reached: () => void pointAt(false),
      /** Whether the field stands as it does without a person. */
      isFull: () => !isWrong() && usedEdge() === longest(),
      reset: () =>
        batch(() => {
          setTyped(undefined);
          change({ maxEdge: undefined });
        }),
    },
    /** Whether the settings can be used as they stand. If not, it shows where the mistake is. */
    ready: () => {
      if (!isWrong()) return true;
      show();
      pointAt(true);
      return false;
    },
  };
};
export type Output = ReturnType<typeof createOutput>;
