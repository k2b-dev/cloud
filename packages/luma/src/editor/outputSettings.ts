import { decimal } from "@k2b/stdlib";
import { useLocale } from "@k2b/ui/v2";
import { batch, createSignal } from "solid-js";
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
 * person leaves the field: WebKit leaves it without a word when a panel closes or a button is pressed. A text that is no
 * size of this picture stays there, is named, and `ready` holds back the save until it is gone.
 */
export const createOutput = (photo: Photo, session: Session, own: SaveFormat) => {
  const locale = useLocale();
  const [settings, setSettings] = createSignal<OutputSettings>({ quality: 0.9 });
  const change = (next: Partial<OutputSettings>) => setSettings((settings) => ({ ...settings, ...next }));
  const [shown, show] = createSignal(false);

  const result = () => outputSize(photo, session.state(), settings().maxEdge);
  const longest = () => {
    const { width, height } = outputSize(photo, session.state());
    return Math.max(width, height);
  };

  /** The text of the field while the person writes, and the size from before. */
  const [typed, setTyped] = createSignal<{ text: string; before?: number }>();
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
    const text = typed()?.text.trim();
    return Boolean(text) && read(text!) === undefined;
  };
  const type = (text: string) =>
    batch(() => {
      const before = typed() ? typed()!.before : settings().maxEdge;
      setTyped({ text, before });
      const edge = text.trim() ? read(text) : longest();
      change({ maxEdge: edge === undefined ? before : edge < longest() ? edge : undefined });
    });
  /** The person is done with the field. A size then stands there as it is used. */
  const finish = () => {
    if (!isWrong()) setTyped(undefined);
  };

  return {
    settings,
    change,
    own,
    /** The format that is saved now. */
    format: () => settings().format ?? own,
    /** Size of the file that is saved now. */
    result,
    longest,
    edge: {
      text: () => typed()?.text ?? String(Math.max(result().width, result().height)),
      type,
      finish,
      isWrong,
      reset: () =>
        batch(() => {
          setTyped(undefined);
          change({ maxEdge: undefined });
        }),
    },
    shown,
    show: (open: boolean) => {
      if (!open) finish();
      show(open);
    },
    /** Whether the settings can be used as they stand. If not, it shows where the mistake is. */
    ready: () => {
      if (!isWrong()) return true;
      show(true);
      return false;
    },
  };
};
export type Output = ReturnType<typeof createOutput>;
