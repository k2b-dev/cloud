import { showcaseTemplates } from "../topics/build-results";
import { showcases } from "./components";
import { optionsOf } from "./options";
import Showcase from "./Showcase.island";
import { exampleQuery } from "./shared-links";
import type { Place } from "./showcase";
import { tilesOf } from "./tiles";
import type { Chosen } from "./values";
import { readChoice } from "./values";

export const stagePath = "/en/ui/stage";

const inWindow = (item: { place?: Place }) => item.place === "pane" || item.place === "screen";

/** Whether a picture has to show the whole window: a dialog fills it, and a wide example would lose its sides. */
export const fillsWindow = (item: { place?: Place; opens?: string | true }) =>
  item.opens === true || item.place === "card" || inWindow(item);

/** The live example of one file under `components/`, as the address of the page asks for it. */
export function ComponentShowcase(props: { slug: string; name: string; parts: readonly string[]; url: string }) {
  const item = showcases[props.slug]!;
  return (
    <Showcase
      name={props.name}
      stage={`${stagePath}/${props.slug}`}
      start={item.start}
      variants={item.variants}
      defaults={(item.defaults ?? {}) as Chosen}
      options={optionsOf(props.slug, item, props.parts)}
      template={showcaseTemplates[props.slug]!}
      tiles={tilesOf(props.slug)}
      first={readChoice(item, exampleQuery(props.slug, props.url))}
      height={item.height ?? 300}
      place={item.place ?? "center"}
      screen={item.screen || inWindow(item)}
      whole={fillsWindow(item)}
    />
  );
}
