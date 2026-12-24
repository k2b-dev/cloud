import { Avatar } from "@k2b/ui/v2";
import { showcase } from "../showcase";

const people = [
  { name: "Lea Brandt" },
  { name: "Jonas Roth" },
  { name: "Mira Solberg" },
  { name: "Clara Vogel" },
  { name: "Henrik Falk" },
  { name: "Tom Oswald" },
  { name: "Ada Winter" },
];

export default showcase(Avatar.Stack, {
  lead: "Shows a group of people in the space of a few faces.",
  start: { people: 7, max: 3, whole: false },
  options: [
    { name: "people", label: "People", min: 1, max: 7 },
    { name: "max", label: "Faces shown", min: 1, max: 5 },
    { name: "whole", label: "240 people in all" },
  ],
  variants: {
    "Three and the rest": {},
    "Everyone fits": { people: 3 },
    "Five faces": { max: 5 },
    "Large total": { whole: true },
  },
  defaults: { max: 3 },
  height: 200,
  example: (p) =>
    p.whole ? (
      <Avatar.Stack people={people.slice(0, p.people)} max={p.max} total={240} label="Lea Brandt, Jonas Roth and 238 others" />
    ) : (
      <Avatar.Stack people={people.slice(0, p.people)} max={p.max} />
    ),
});
