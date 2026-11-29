import type { JSX } from "solid-js";
import { Avatar } from "./marks";
import type { Person } from "./types";

/** A person's face in the place of a sidebar entry's symbol (`navFace`), as `Nav` item `face`. */
export type NavFace = {
  /** Makes the face (internal: `Nav` calls it where the symbol would stand). */
  render: () => JSX.Element;
};

/**
 * A person's place in the sidebar, such as their mailbox, leads with their face (20 px) instead of a symbol. A part of
 * its own, as `navDrop` and `navTree`: only an app whose sidebar shows people carries the avatar's code.
 */
export const navFace = (person: Person): NavFace => ({ render: () => <Avatar {...person} decorative /> });
