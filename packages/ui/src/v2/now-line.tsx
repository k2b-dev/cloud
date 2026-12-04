import { i18n } from "@k2b/stdlib";
import { useLocale } from "../intl/locale";

const nowMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: { now: ({ time }: { time: string }) => `Now, ${time}` },
    de: { now: ({ time }: { time: string }) => `Jetzt, ${time}` },
  },
});

export const checkNowMessages = () => nowMessages.check();

export type NowLineProps = {
  /** The time now as the page shows it, such as "10:40". */
  time: string;
  /** The same moment for machines (`<time datetime>`), such as "2026-11-30T10:40". */
  datetime?: string;
};

/**
 * "Now" between two rows of a `List` ordered by time, such as today's tasks and dates: the time at the left and a thin
 * line in the app's colour. It takes no height, so nothing moves when it comes, goes or moves on a minute later. The
 * app puts it where its sort key says (`nowIndex`); assistive technology hears it as an entry "Jetzt, 10:40".
 */
export const NowLine = (props: NowLineProps) => {
  const locale = useLocale();
  return (
    <div class="k2-now" data-k2-part="NowLine" role="listitem" aria-label={nowMessages.resolve([locale()]).t.now({ time: props.time })}>
      <time class="k2-now-time" datetime={props.datetime} aria-hidden="true">
        {props.time}
      </time>
    </div>
  );
};

/**
 * Where "now" stands among rows sorted by a key that rises (a time, a date as text or a number): the index of the
 * first row after now, so `NowLine` goes before it; the length of the list when all are earlier, 0 when all are later.
 * A row at exactly now stays before the line.
 */
export const nowIndex = <T extends number | string>(keys: readonly T[], now: T): number => {
  const index = keys.findIndex((key) => key > now);
  return index === -1 ? keys.length : index;
};
