import { onCleanup, onMount } from "solid-js";
import { watchUserSignOut } from "../browser/user-storage";
import { syncTimezoneCookie } from "./timezone-cookie";

export type TimezoneCookieProps = {
  renderedTimeZone?: string;
  /** Reload once after a timezone change, so the page shows times in the browser's zone. Defaults to `true`. */
  reload?: boolean;
};

/**
 * The timezone cookie for layouts without the shell runtime: `MinimalLayout` and `PwaLayout`. Like that runtime, it
 * also forgets an account's tab data when the account signs out elsewhere.
 */
export default function TimezoneCookie(props: TimezoneCookieProps) {
  onMount(() => {
    syncTimezoneCookie(props.reload !== false, props.renderedTimeZone);
    onCleanup(watchUserSignOut());
  });
  return null;
}
