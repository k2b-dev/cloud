import { onCleanup, onMount } from "solid-js";
import { importOnDemand } from "../browser/reload";
import type { MaintenanceGameTexts } from "../maintenance-game";
import { offerMaintenanceGame } from "../maintenance-game/offer";

/** How far an element stands below the upper edge of `host`, without the way a transform moves it. */
const below = (element: HTMLElement, host: Element): number => {
  let top = 0;
  for (let at: Element | null = element; at instanceof HTMLElement && at !== host; at = at.offsetParent) top += at.offsetTop;
  return top;
};

/**
 * Brings the invitation at the foot of an error page to life (its markup comes from the server, see `PageError`). The
 * game's code loads when somebody starts it, and plays over the error screen; on a page outside the shell, whose words
 * stand in a narrow column, over the whole main area.
 */
export default function ErrorPageGame(props: { t: MaintenanceGameTexts }) {
  onMount(() => {
    const invitation = document.querySelector<HTMLElement>(".mini-game-invitation");
    const screen = invitation?.closest<HTMLElement>('[data-k2-part="ErrorScreen"]');
    const title = screen?.querySelector("h1");
    if (!invitation || !screen || !title) return;
    const host = (screen.hasAttribute("data-compact") && screen.closest("main")) || screen;
    // A round moves the title up to the edge, so the page's styles need to know where it stands.
    const place = new ResizeObserver(() => screen.style.setProperty("--mini-game-title", `${below(title, host)}px`));
    place.observe(host);
    // In a round a long title stands on one line, which moves the words around it.
    place.observe(title);
    const offer = offerMaintenanceGame({
      invitation,
      host,
      anchor: () => title,
      t: props.t,
      dark: () => document.documentElement.classList.contains("dark"),
      load: async () => {
        const game = await importOnDemand(() => import("../maintenance-game/game"));
        if (!game) throw new Error("The mini game could not be loaded.");
        return game.startMaintenanceGame;
      },
      // These pages never end an update, so a round never waits for one.
      onFinish: () => {},
    });
    onCleanup(() => {
      place.disconnect();
      offer.stop();
    });
  });
  return null;
}
