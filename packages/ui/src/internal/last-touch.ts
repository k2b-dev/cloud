let touch = false;
let noting = false;

/** Starts to note what a person last used on the page. A control that asks `touchedLast` calls it when it mounts. */
export const noteTouch = () => {
  if (noting || typeof document === "undefined") return;
  noting = true;
  document.addEventListener(
    "pointerdown",
    (event) => {
      touch = event.pointerType === "touch";
    },
    { capture: true, passive: true },
  );
  document.addEventListener(
    "keydown",
    () => {
      touch = false;
    },
    true,
  );
};

/**
 * Whether a finger did the last thing on the page. A list that opens then leaves its search alone: focusing it would
 * bring up the on-screen keyboard. Not every browser says so on the click itself, so it is noted on the way down.
 */
export const touchedLast = () => touch;
