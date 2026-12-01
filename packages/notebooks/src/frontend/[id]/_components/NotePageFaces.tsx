import { Avatar, type Person } from "@k2b/ui/v2";

/** The other people here, as one v2 avatar stack in the note's pill. */
export function PageFaces(props: { people: readonly Person[] }) {
  return <Avatar.Stack people={props.people} max={3} />;
}
