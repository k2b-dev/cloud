import { onCleanup, onMount } from "solid-js";
import { setLastSpaceId, type ViewType, writeSpaceSettings } from "../settings/SpaceSettingsStore";

/**
 * Records the shown space as the one the Spaces entry opens next. A page counts
 * only while it is visible: a tab opened in the background does not take over,
 * and returning to another tab or window, or going back to a cached page,
 * records that one.
 *
 * The view the page shows is recorded once, the first time the page is seen:
 * the Space opens in the view it was left in (#1177). A view chosen in the
 * settings since stays until another view opens, so returning to this tab does
 * not undo it.
 */
export default function RememberSpace(props: { spaceId: string; view: ViewType }) {
  onMount(() => {
    let viewRecorded = false;
    const remember = () => {
      if (document.visibilityState !== "visible") return;
      setLastSpaceId(props.spaceId);
      if (viewRecorded) return;
      viewRecorded = true;
      writeSpaceSettings(props.spaceId, { view: props.view });
    };
    remember();
    document.addEventListener("visibilitychange", remember);
    window.addEventListener("pageshow", remember);
    window.addEventListener("focus", remember);
    onCleanup(() => {
      document.removeEventListener("visibilitychange", remember);
      window.removeEventListener("pageshow", remember);
      window.removeEventListener("focus", remember);
    });
  });
  return null;
}
