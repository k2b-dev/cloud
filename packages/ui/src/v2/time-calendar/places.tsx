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
 * are there as well. A week stands alone in its place: were weeks beside each other, the browser would lay out all places
 * again whenever one of them comes or goes.
 *
 * Only the places that hold something are made at once, because hundreds of empty ones cost a good part of the frame in
 * which a view opens. `complete` makes these.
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
  let places: (Place<T> | undefined)[] = [];
  let scroller: HTMLElement | undefined;
  let complete = false;
  /** The number of the first place. */
  let base = options.first[0] === undefined ? undefined : options.numberOf(options.first[0]) - options.before * options.apart;

  const number = (place: Place<T>, at: number) => {
    place.element.style.gridRow = String(at + 1);
  };
  const empty = (at: number): Place<T> => {
    const element = document.createElement("div");
    element.className = options.class;
    element.setAttribute("role", "presentation");
    element.dataset.empty = "";
    const place = { element, ...createContent() };
    number(place, at);
    return place;
  };
  const fill = (place: Place<T>, content: T | undefined) => {
    if (content !== undefined && !drawn.has(place)) {
      drawn.add(place);
      runWithOwner(owner, () => insert(place.element, contentOf(place)));
    }
    place.element.toggleAttribute("data-empty", content === undefined);
    place.setContent(content);
  };
  /** Makes those of the places that are missing, in the order in which they stand below each other. */
  const make = (isWanted: (at: number) => boolean) => {
    let next: HTMLElement | null = null;
    let missing: HTMLElement[] = [];
    const add = () => {
      if (missing.length > 0) scroller?.insertBefore(asFragment(missing.reverse()), next);
      missing = [];
    };
    for (let at = options.count - 1; at >= 0; at--) {
      const place = places[at];
      if (place) {
        add();
        next = place.element;
      } else if (isWanted(at)) {
        places[at] = empty(at);
        missing.push(places[at]!.element);
      }
    }
    add();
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
    /** The size is known, and from here on every place has its row. */
    stand(into: HTMLElement) {
      scroller = into;
      places = Array.from({ length: options.count }, (_, at) => first[at - options.before]);
      for (const [at, place] of places.entries()) if (place) number(place, at);
    },
    isComplete: () => complete,
    /** Makes the empty places too. Until then the browser snaps only to the others, and rolls no further than they go. */
    complete() {
      if (complete) return;
      complete = true;
      make(() => true);
    },
    /** Whatever is far from the picture keeps its place, but the browser neither lays it out nor paints it. */
    skip(isFar: (content: T) => boolean) {
      for (const place of drawn) {
        const content = untrack(place.content);
        place.element.toggleAttribute("data-far", content !== undefined && isFar(content));
      }
    },
    /** Puts everything into its place. `next` is the number of the first one. */
    lay(next: number, contents: Iterable<T>) {
      const by = base === undefined ? 0 : (next - base) / options.apart;
      base = next;
      if (by !== 0 && Number.isInteger(by) && Math.abs(by) < options.count) {
        // Only the places at one end go to the other, and they are empty, so whatever has the focus keeps it.
        const moved = by > 0 ? places.slice(0, by) : places.slice(by);
        places = by > 0 ? [...places.slice(by), ...moved] : [...moved, ...places.slice(0, by)];
        const elements = asFragment(moved.flatMap((place) => place?.element ?? []));
        if (by > 0) scroller?.append(elements);
        else scroller?.prepend(elements);
        for (const [at, place] of places.entries()) if (place) number(place, at);
      }
      const wanted = new Map<number, T>();
      for (const content of contents) wanted.set((options.numberOf(content) - next) / options.apart, content);
      untrack(() =>
        batch(() => {
          make((at) => wanted.has(at));
          for (const [at, place] of places.entries()) if (place && place.content() !== wanted.get(at)) fill(place, wanted.get(at));
        }),
      );
    },
  };
};

const asFragment = (elements: readonly HTMLElement[]) => {
  const fragment = document.createDocumentFragment();
  fragment.append(...elements);
  return fragment;
};
