import { announce } from "@k2b/ui/v2";
import { createEffect, on } from "solid-js";

/**
 * Says each new sentence of a Tools screen to assistive technology, through the page's one live region (`announce`).
 * The screen shows the same state in its own place; an empty sentence says nothing.
 */
export const useLiveStatus = (text: () => string | undefined) =>
  createEffect(
    on(
      text,
      (value) => {
        if (value) announce(value);
      },
      { defer: true },
    ),
  );
