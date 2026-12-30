import { Show } from "solid-js";

/** A person shown as a face: a picture over the initials on their colour. */
export type Face = { id: string; name: string; color?: string; src?: string };

const initials = (name: string) =>
  name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");

/** One face, 22 px, in the head of the details; `live` adds the green dot of someone here now. */
export const FaceMark = (props: { face: Face; live?: boolean }) => (
  <span
    class="nb-av nb-s22"
    classList={{ "nb-live": props.live === true }}
    style={{ "--nb-h": props.face.color }}
    // the initials are drawn, not written: the face is a picture of a name the row says in words
    data-initials={initials(props.face.name)}
    aria-hidden="true"
  >
    <Show when={props.face.src}>
      {(src) => <img src={src()} alt="" loading="lazy" onError={(event) => event.currentTarget.remove()} />}
    </Show>
  </span>
);
