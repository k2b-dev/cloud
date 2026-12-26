import { For } from "solid-js";
import { render } from "solid-js/web";
import { SegmentedControl as V1 } from "../src/actions/SegmentedControl";
import { SegmentedControl as V2 } from "../src/v2";

// The widest choices that applications show on a phone, each in the room it has there at 390 px. `share` is the control: its
// words do not fit, which is why that dialog has a Select.

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

type Place = {
  name: string;
  library: "v1" | "v2";
  room: number;
  en: string[];
  de: string[];
  icons?: string[];
  compact?: boolean;
  wide?: boolean;
};
const places: Place[] = [
  {
    name: "venue sign-up",
    library: "v2",
    room: 358,
    en: ["Shift slots", "Free time"],
    de: ["Schichtplätze", "Freier Zeitraum"],
    icons: ["calendar-event", "clock-plus"],
  },
  {
    name: "appearance",
    library: "v2",
    room: 358,
    en: ["Light", "Dark", "System"],
    de: ["Hell", "Dunkel", "System"],
    icons: ["sun", "moon", "device-desktop"],
    compact: true,
    wide: true,
  },
  {
    name: "app views",
    library: "v2",
    room: 358,
    en: ["1 h", "6 h", "24 h", "7 days", "30 days"],
    de: ["1 h", "6 h", "24 h", "7 Tage", "30 Tage"],
  },
  {
    name: "new folder",
    library: "v1",
    room: 356,
    en: ["Separates folders", "Part of the name"],
    de: ["Als Trennzeichen", "Als Teil des Namens"],
    compact: true,
    wide: true,
  },
  {
    name: "my tasks",
    library: "v1",
    room: 358,
    en: ["For me 128", "Today 12", "Upcoming 128"],
    de: ["Für mich 128", "Heute 12", "Anstehend 128"],
    wide: true,
  },
  {
    name: "mail appointment",
    library: "v1",
    room: 332,
    en: ["Existing event", "New event"],
    de: ["Vorhandener Termin", "Neuer Termin"],
    icons: ["calendar", "calendar-plus"],
  },
  {
    name: "share",
    library: "v1",
    room: 332,
    en: ["1 day", "7 days", "30 days", "90 days", "No expiry"],
    de: ["1 Tag", "7 Tage", "30 Tage", "90 Tage", "Ohne Ablaufdatum"],
  },
];

const One = (props: { place: Place }) => {
  const words = document.documentElement.lang === "de" ? props.place.de : props.place.en;
  const icon = (at: number) => props.place.icons?.[at];
  return (
    <div
      class={props.place.library === "v1" ? "k2b-ui" : "k2-ui"}
      data-place={props.place.name}
      style={{ width: `${props.place.room}px`, "font-family": "var(--k2b-font-sans)" }}
    >
      {props.place.library === "v1" ? (
        <V1
          ariaLabel={props.place.name}
          value={words[0] ?? ""}
          onValueChange={() => {}}
          options={words.map((label, at) => ({ value: label, label, icon: icon(at) && `ti ti-${icon(at)}` }))}
          size={props.place.compact ? "sm" : "md"}
          stretch={props.place.wide}
        />
      ) : (
        <V2
          label={props.place.name}
          value={words[0] ?? ""}
          options={words.map((label, at) => ({ value: label, label, icon: icon(at) }))}
          compact={props.place.compact}
          wide={props.place.wide}
        />
      )}
    </div>
  );
};

const root = document.getElementById("root");
if (!root) throw new Error("segmented words: #root is missing");
render(() => <For each={places}>{(place) => <One place={place} />}</For>, root);
window.__k2Mounted = true;
