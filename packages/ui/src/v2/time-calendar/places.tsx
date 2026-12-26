import { type Accessor, batch, createSignal, For, getOwner, type JSX, runWithOwner, Show, untrack } from "solid-js";
import { insert } from "solid-js/web";

type Place<T> = { element: HTMLDivElement; readonly content: Accessor<T | undefined>; readonly setContent: (content?: T) => void };

export type PlacesOptions<T> = {
  class: string;
  /** How many there are, and how many of them stand before the first picture. */
  count: number;
  before: number;
  /** What the first picture shows; nothing where the size is known already. */
  first: readonly T[];
  /** The number of what stands somewhere, such as the first day of a week, and how far two places are apart in it. */
  numberOf: (content: T) => number;
  apart: number;
  draw: (content: T) => JSX.Element;
};

/**
 * Places below each other that stay while what stands in them comes and goes. The browser snaps to them, so the empty ones
 * are there as well. A week or a year stands alone in its place: were they beside each other, the browser would style all of
 * them again whenever one comes or goes, and that takes several frames.
 *
 * The places are made at once and not by Solid, because the band scrolls to one of them in the same step.
 */
export const createPlaces = <T extends object | number>(options: PlacesOptions<T>) => {
  const owner = getOwner();
  const createContent = (first?: T) => {
    const [content, set] = createSignal(first);
    return { content, setContent: (next?: T) => set(() => next) };
  };
  const contentOf = (place: Place<T>) => (
    <Show when={place.content()} keyed>
      {(content) => options.draw(content)}
    </Show>
  );
  const first = options.first.map((content): Place<T> => ({ element: undefined!, ...createContent(content) }));
  /** Those that have been filled once, and so show whatever their content is. */
  const drawn = new Set<Place<T>>(first);
  let places = first;
  let scroller: HTMLElement | undefined;
  /** The number of the first place. */
  let base = options.first[0] === undefined ? undefined : options.numberOf(options.first[0]) - options.before * options.apart;

  const empty = (): Place<T> => {
    const element = document.createElement("div");
    element.className = options.class;
    element.setAttribute("role", "presentation");
    element.dataset.empty = "";
    return { element, ...createContent() };
  };
  const number = () => {
    places.forEach(({ element }, at) => {
      element.style.gridRow = String(at + 1);
    });
  };
  const fill = (place: Place<T>, content: T | undefined) => {
    if (content !== undefined && !drawn.has(place)) {
      drawn.add(place);
      runWithOwner(owner, () => insert(place.element, contentOf(place)));
    }
    place.element.toggleAttribute("data-empty", content === undefined);
    place.setContent(content);
  };

  return {
    /** The places of the first picture, which the server draws too. */
    first: () => (
      <For each={first}>
        {(place) => (
          <div
            ref={(element) => {
              place.element = element;
            }}
            class={options.class}
            role="presentation"
          >
            {contentOf(place)}
          </div>
        )}
      </For>
    ),
    /** Makes all the others, once the size is known. */
    stand(into: HTMLElement) {
      scroller = into;
      const above = Array.from({ length: options.before }, empty);
      const below = Array.from({ length: options.count - options.before - first.length }, empty);
      places = [...above, ...first, ...below];
      into.prepend(...above.map(({ element }) => element));
      into.append(...below.map(({ element }) => element));
      number();
    },
    /** Puts everything into its place. `next` is the number of the first one. */
    lay(next: number, contents: Iterable<T>) {
      const by = base === undefined ? 0 : (next - base) / options.apart;
      base = next;
      if (by !== 0 && Number.isInteger(by) && Math.abs(by) < options.count) {
        // Only the empty places at one end go to the other, so whatever has the focus keeps it.
        const moved = by > 0 ? places.slice(0, by) : places.slice(by);
        places = by > 0 ? [...places.slice(by), ...moved] : [...moved, ...places.slice(0, by)];
        scroller?.[by > 0 ? "append" : "prepend"](...moved.map(({ element }) => element));
        number();
      }
      const wanted = new Map<number, T>();
      for (const content of contents) wanted.set((options.numberOf(content) - next) / options.apart, content);
      untrack(() =>
        batch(() => {
          places.forEach((place, at) => {
            if (place.content() !== wanted.get(at)) fill(place, wanted.get(at));
          });
        }),
      );
    },
  };
};
