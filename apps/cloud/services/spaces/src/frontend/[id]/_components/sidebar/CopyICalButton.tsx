import { clipboard } from "@k2b/stdlib/browser";
import { createSignal } from "solid-js";

/** The address calendar apps subscribe to, at `origin`; without one at the address of the browser page. */
export const calendarAddress = (icalToken: string, origin = ""): string =>
  `${origin || (typeof window === "undefined" ? "" : window.location.origin)}/api/spaces/calendar/ical/${icalToken}.ics`;

/** The iCal address of a Space and its copy to the clipboard, for the Space menu; `copied` stays true for 2 s. */
export function createIcalCopy(props: { icalToken: string | null }) {
  const [copied, setCopied] = createSignal(false);

  const icalUrl = () => (props.icalToken ? calendarAddress(props.icalToken) : null);

  const handleCopy = async () => {
    const url = icalUrl();
    if (url) {
      await clipboard.copy(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  return { copied, icalUrl, handleCopy };
}
