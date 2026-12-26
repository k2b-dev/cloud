import { createMemo, createSignal } from "solid-js";

/** The strip stands beside the bar with the zoom when it can show a few pictures there, in pixels. */
const least = 180;

type Room = { left: number; right: number; width: number };

/** Where the strip has room: beside the bar with the zoom, or behind the name of the picture. */
export const createStripRoom = () => {
  /** What is taken at both sides, as measured last. It stays while a picture is opened, so that the strip does not jump. */
  const [taken, setTaken] = createSignal<Room>(
    { left: 0, right: 0, width: 0 },
    { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) },
  );
  const beside = createMemo(() => taken().width - taken().left - taken().right >= least);
  return { beside, measure: setTaken, taken };
};
export type StripRoom = ReturnType<typeof createStripRoom>;
