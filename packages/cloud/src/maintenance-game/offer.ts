import type { MaintenanceGameController, MaintenanceGameOptions } from "./game";

type Start = (options: MaintenanceGameOptions) => MaintenanceGameController;

/** Space belongs to the page only while nothing that takes keys has the focus. */
const pageHasTheKeys = (): boolean => {
  const at = document.activeElement;
  return !at || at === document.body || at === document.documentElement;
};

/**
 * Brings the invitation to life. A click on it, or Space while the focus is on the page itself, loads the game and starts
 * it. Until then nothing of the game is loaded and nothing runs. If it cannot load, the page says so and offers it again.
 */
export const offerMaintenanceGame = (
  options: Omit<MaintenanceGameOptions, "onLeave"> & {
    /** The element from `invitationHtml`. */
    invitation: HTMLElement;
    /** Brings the game's code from this Cloud: `() => import("./game")…` or a script element with the page's nonce. */
    load: () => Promise<Start>;
  },
) => {
  const { invitation, load, ...game } = options;
  const button = invitation.querySelector("button");
  const message = invitation.querySelector(".mini-game-message");
  const listeners = new AbortController();
  let running: MaintenanceGameController | undefined;
  let state: "ready" | "loading" | "playing" | "closed" = "ready";

  const say = (text: string) => {
    if (message) message.textContent = text;
  };
  /** Offers the game again, unless the update is over. */
  const back = (): boolean => {
    running = undefined;
    button?.removeAttribute("aria-busy");
    if (state === "closed") return false;
    invitation.hidden = false;
    state = "ready";
    return true;
  };
  const start = async () => {
    if (state !== "ready") return;
    state = "loading";
    say("");
    button?.setAttribute("aria-busy", "true");
    try {
      const startGame = await load();
      // The update may be over by now, and the page is about to reload.
      if (state !== "loading") return;
      state = "playing";
      running = startGame({
        ...game,
        onLeave: () => {
          if (back()) button?.focus({ preventScroll: true });
        },
        onFinish: () => {
          close();
          game.onFinish();
        },
      });
      invitation.hidden = true;
    } catch {
      if (back()) say(game.t.failed);
    }
  };
  const close = () => {
    state = "closed";
    running = undefined;
    listeners.abort();
    invitation.hidden = true;
  };

  invitation.addEventListener("click", () => void start(), { signal: listeners.signal });
  document.addEventListener(
    "keydown",
    (event) => {
      if (state !== "ready" || event.key !== " " || event.repeat || event.isComposing || event.defaultPrevented) return;
      if (event.altKey || event.ctrlKey || event.metaKey || !pageHasTheKeys()) return;
      event.preventDefault();
      void start();
    },
    { signal: listeners.signal },
  );

  return {
    /**
     * The update is over. True while somebody plays: the page then says so, offers „Continue“ (`leave`) and waits for
     * `onFinish`. False otherwise: the invitation is gone and the page may reload.
     */
    updated: (): boolean => {
      if (running) {
        running.updated();
        return true;
      }
      close();
      return false;
    },
    /** Ends the round like Escape does. */
    leave: () => running?.leave(),
    /** The page goes away: ends everything at once. */
    stop: () => {
      running?.stop();
      close();
    },
  };
};
