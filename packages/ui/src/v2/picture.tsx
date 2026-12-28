import { For, type JSX, Show } from "solid-js";
import { Icon } from "./icon";
import { Avatar, custom } from "./marks";
import type { Person } from "./types";

/**
 * The shapes a picture of a choice is drawn from (`Choice` with `cards`, `TileButton`). They bring their size, their
 * line and their colour from the tokens and stand beside each other in the order they are written, so a picture needs
 * no CSS. A picture is decoration: the card hides it from a screen reader, and its words say the same.
 */

/** One actor: another system on a plain ground, or an application or a feature in its colour. */
const Sign = (props: {
  /** A Tabler icon, such as `server-2`. */
  icon: string;
  /** The colour of what stands there: `var(--k2-app)` for this application, or a token of the data palette. */
  color?: string;
  /** A small shape on its corner: what it holds or what guards it, such as a `Picture.Value` or a `Picture.Seal`. */
  corner?: JSX.Element;
}) => (
  <span class="k2-pic-sign" data-color={props.color ? "" : undefined} style={custom({ "--k2-c": props.color })}>
    <Icon name={props.icon} />
    <Show when={props.corner}>{(corner) => <span class="k2-pic-corner">{corner()}</span>}</Show>
  </span>
);

/** An arrow. The dot at its start says who takes the first step. */
const Arrow = (props: {
  /** The side that takes the first step: the arrow leaves there and points to the other side. */
  from: "left" | "right";
  /** What travels along it, such as a `Picture.Value` or a `Picture.Sheet`. */
  children?: JSX.Element;
}) => (
  <span class="k2-pic-arrow" data-from={props.from}>
    <svg viewBox="0 0 9 16" aria-hidden="true">
      <path d="M1 2l7 6-7 6" />
    </svg>
    <Show when={props.children}>{(thing) => <span class="k2-pic-carried">{thing()}</span>}</Show>
  </span>
);

/** Room between two things that nothing passes; `dotted` when one still reaches the other. */
const Gap = (props: { dotted?: boolean }) => <span class="k2-pic-gap" data-dotted={props.dotted ? "" : undefined} />;

/** Several signs or days that belong together: close to each other, and signs a step smaller. */
const Row = (props: { children: JSX.Element }) => <span class="k2-pic-row">{props.children}</span>;

/** Faces of the people it is about; without `people` two unknown ones. */
const Faces = (props: { people?: readonly Person[] }) => (
  <span class="k2-pic-faces">
    <For each={props.people ?? [undefined, undefined]}>
      {(person) =>
        person ? (
          <Avatar {...person} decorative />
        ) : (
          <span class="k2-pic-unknown">
            <Icon name="user" />
          </span>
        )
      }
    </For>
  </span>
);

/** The room people talk in, with what is inside: `Picture.Faces`, or a `Mark` and `Picture.Lines`. */
const Bubble = (props: { children: JSX.Element }) => (
  <span class="k2-pic-bubble">
    {props.children}
    <svg viewBox="0 0 14 10" aria-hidden="true">
      <path d="M1 0C1 5 0 8-3 9.5 4 10 9 7 11 0" class="k2-pic-paper" />
    </svg>
  </span>
);

/** Three lines of writing. */
const Lines = () => (
  <svg class="k2-pic-lines" viewBox="0 0 50 21" aria-hidden="true">
    <path d="M1.5 1.5h47M1.5 10.5h37M1.5 19.5h26" class="k2-pic-quiet" />
  </svg>
);

/** A sheet: one document or its content. */
const Sheet = () => (
  <svg class="k2-pic-sheet" viewBox="0 0 24 30" aria-hidden="true">
    <path d="M3.5 1h11.6L23 8.9V26a3 3 0 0 1-3 3H4a3 3 0 0 1-3-3V3.5A2.5 2.5 0 0 1 3.5 1Z" class="k2-pic-paper" />
    <path d="M15 1v5.5A2.5 2.5 0 0 0 17.5 9H23M6.5 15h11M6.5 19h11M6.5 23h6" class="k2-pic-edge" />
  </svg>
);

/** A measured value. */
const Value = () => (
  <svg class="k2-pic-value" viewBox="0 0 24 24" aria-hidden="true">
    <rect x="1" y="1" width="22" height="22" rx="6" class="k2-pic-paper" />
    <path d="M7.5 16.5v-3M12 16.5v-9M16.5 16.5v-6" class="k2-pic-bars" />
  </svg>
);

/** A small round sign for the corner of another: a clock, or a shield with its `tone`. */
const Seal = (props: { icon: string; tone?: "ok" | "warn" }) => (
  <span class="k2-pic-seal">
    <Icon name={props.icon} tone={props.tone} />
  </span>
);

/** The own house: what stands in it stays there. */
const House = (props: { children: JSX.Element }) => (
  <span class="k2-pic-house">
    <svg viewBox="0 0 84 78" aria-hidden="true">
      <path d="M8 32 42 3 76 32V70a6 6 0 0 1-6 6H14a6 6 0 0 1-6-6Z" class="k2-pic-ground" />
      <path d="M8 32V70a6 6 0 0 0 6 6H70a6 6 0 0 0 6-6V32M2.5 36 39 4.5a4.6 4.6 0 0 1 6 0L81.5 36" class="k2-pic-wall" />
    </svg>
    <span class="k2-pic-inside">{props.children}</span>
  </span>
);

/** A page, and what lies on it in the colour of the application: a window in its middle or a banner at its top. */
const Page = (props: { shows: "window" | "banner" }) => (
  <svg class="k2-pic-page" viewBox="0 0 132 84" aria-hidden="true">
    <rect x="1" y="1" width="130" height="82" rx="8" class="k2-pic-paper" />
    <Show
      when={props.shows === "window"}
      fallback={
        <>
          <path d="M12 41h34M12 55h108M12 69h70" class="k2-pic-faint" />
          <rect x="8" y="8" width="116" height="19" rx="6" class="k2-pic-app" />
          <path d="M17 17.5h52M111 14.5l6 6M117 14.5l-6 6" class="k2-pic-app-line" />
        </>
      }
    >
      <path d="M12 15h34M12 29h108M12 41h108M12 55h108M12 69h70" class="k2-pic-faint" />
      <rect x="33" y="17" width="66" height="50" rx="7" class="k2-pic-app" />
      <path d="M43 29h28M43 38h44M43 45h36" class="k2-pic-app-line" />
      <rect x="71" y="52" width="18" height="8" rx="4" class="k2-pic-app-fill" />
    </Show>
  </svg>
);

/** A page on a phone that a person scrolls. */
const Phone = () => (
  <svg class="k2-pic-phone" viewBox="0 0 52 88" aria-hidden="true">
    <rect x="1" y="1" width="50" height="86" rx="10" class="k2-pic-paper" />
    <rect x="8" y="10" width="36" height="20" rx="4" class="k2-pic-app-block" />
    <path d="M9.5 40h29M9.5 49h22M9.5 60h29M9.5 69h22" class="k2-pic-edge" />
    <path d="M46 14v20" class="k2-pic-scroll" />
  </svg>
);

/** A dark display on a wall, with a code to scan. */
const Monitor = () => (
  <svg class="k2-pic-monitor" viewBox="0 0 132 88" aria-hidden="true">
    <path d="M59 0h14v8H59z" class="k2-pic-mount" />
    <rect x="1" y="7" width="130" height="78" rx="8" class="k2-pic-screen" />
    <path d="M14 24h46" class="k2-pic-screen-title" />
    <path d="M14 41h52M14 53h42M14 65h52" class="k2-pic-screen-line" />
    <rect x="90" y="43" width="29" height="29" rx="4" class="k2-pic-code-ground" />
    <path d="M95 48h7v7h-7zM107 48h7v7h-7zM95 60h7v7h-7zM108.5 61.5h.01M112.5 65.5h.01" class="k2-pic-code" />
  </svg>
);

/** One day of a series, on a sheet of a calendar. Coloured means: this one changes. */
const Day = (props: {
  /** What tells it from the others: its day, such as "10", or its month, such as "Dec". */
  text: string;
  /** `this`: the day a person took hold of. `included`: it changes along with it. Neither: it stays. */
  state?: "this" | "included";
  /** The change deletes them. */
  tone?: "bad";
}) => (
  <svg class="k2-pic-day" data-state={props.state} data-tone={props.tone} viewBox="0 0 36 40" aria-hidden="true">
    <rect x="1" y="1" width="34" height="38" rx="7" />
    <path d="M1 12.5h34" />
    <text x="18" y="30.5" text-anchor="middle" data-long={props.text.length > 2 ? "" : undefined}>
      {props.text}
    </text>
  </svg>
);

const fileSigns = {
  kept: "M10 24h16M10 30h11",
  new: "M18 22v11M12.5 27.5h11",
  replaced: "M12 27.5a6 6 0 0 1 10.5-4M24 27.5a6 6 0 0 1-10.5 4M22.8 19.5v4.2h-4.2M13.2 35.5v-4.2h4.2",
};
/** A file: grey when it stays as it is, in the colour of the application when it is new or replaced. */
const File = (props: { state?: "new" | "replaced" }) => (
  <svg class="k2-pic-file" data-state={props.state} viewBox="0 0 36 44" aria-hidden="true">
    <path d="M5.5 1.5h17L34.5 13V38a4.5 4.5 0 0 1-4.5 4.5H6A4.5 4.5 0 0 1 1.5 38V6a4.5 4.5 0 0 1 4-4.5Z" />
    <path d="M22.5 1.5V9a4 4 0 0 0 4 4h8" />
    <path d={fileSigns[props.state ?? "kept"]} />
  </svg>
);

type Tone = "zinc" | "blue" | "emerald" | "violet" | "amber";
const views = {
  list: () => (
    <For
      each={
        [
          ["zinc", 56],
          ["zinc", 44],
          ["emerald", 50],
        ] satisfies [Tone, number][]
      }
    >
      {([tone, width], index) => (
        <>
          <circle cx="17" cy={21 + index() * 19} r="4" data-tone={tone} />
          <path d={`M28 ${21 + index() * 19}h${width}`} class="k2-pic-faint" />
        </>
      )}
    </For>
  ),
  board: () => (
    <For
      each={
        [
          ["zinc", [22, 37, 52]],
          ["blue", [22, 37]],
          ["emerald", [22]],
        ] satisfies [Tone, number[]][]
      }
    >
      {([tone, cards], index) => (
        <>
          <rect x={10 + index() * 31} y="12" width="26" height="4" rx="2" data-tone={tone} />
          <For each={cards}>{(y) => <rect x={11 + index() * 31} y={y} width="24" height="11" rx="3" class="k2-pic-card" />}</For>
        </>
      )}
    </For>
  ),
  calendar: () => (
    <>
      <path d="M1 21h108M28 21v55M55 21v55M82 21v55M1 48h108" class="k2-pic-grid" />
      <path d="M12 11h30" class="k2-pic-faint" />
      <rect x="32" y="27" width="46" height="8" rx="3" data-tone="violet" />
      <rect x="86" y="54" width="18" height="8" rx="3" data-tone="blue" />
      <rect x="5" y="54" width="18" height="8" rx="3" data-tone="violet" />
    </>
  ),
  table: () => (
    <>
      <path d="M1 20h108M1 34h108M1 48h108M1 62h108M62 1v75" class="k2-pic-grid" />
      <path d="M12 11h24M72 11h20" class="k2-pic-faint" />
      <path d="M12 27h38M12 41h30M12 55h36M12 69h26" class="k2-pic-quiet" />
      <For each={["zinc", "blue", "amber", "emerald"] satisfies Tone[]}>
        {(tone, index) => <rect x="71" y={23.5 + index() * 14} width="26" height="7" rx="3.5" data-tone={tone} />}
      </For>
    </>
  ),
};
/** The same work in one of its views. */
const View = (props: { kind: "list" | "board" | "calendar" | "table" }) => (
  <svg class="k2-pic-view" viewBox="0 0 110 77" aria-hidden="true">
    <rect x="1" y="1" width="108" height="75" rx="7" class="k2-pic-paper" />
    {views[props.kind]()}
  </svg>
);

/** The shapes of a picture above a choice, such as `<><Picture.Sign icon="server-2" /><Picture.Arrow from="left" /></>`. */
export const Picture = {
  Sign,
  Arrow,
  Gap,
  Row,
  Faces,
  Bubble,
  Lines,
  Sheet,
  Value,
  Seal,
  House,
  Page,
  Phone,
  Monitor,
  Day,
  File,
  View,
};
