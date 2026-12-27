import { Choice, Mark, Picture } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { showcase } from "../showcase";

const people = [{ name: "Lea Brandt" }, { name: "Jonas Roth" }];

/** Two pictures of one question each: the same scene, and only the difference changes. */
const scenes = {
  direction: () => [
    {
      value: "send",
      label: "Your system sends",
      meta: "A program reports as soon as there is something.",
      picture: (
        <>
          <Picture.Sign icon="server-2" />
          <Picture.Arrow from="left">
            <Picture.Value />
          </Picture.Arrow>
          <Picture.Sign icon="chart-bar" color="var(--k2-app)" />
        </>
      ),
    },
    {
      value: "fetch",
      label: "The app fetches",
      meta: "It asks an address at regular intervals.",
      picture: (
        <>
          <Picture.Sign icon="server-2" corner={<Picture.Value />} />
          <Picture.Arrow from="right" />
          <Picture.Sign icon="chart-bar" color="var(--k2-app)" corner={<Picture.Seal icon="clock" />} />
        </>
      ),
    },
  ],
  audience: () => [
    {
      value: "chat",
      label: "Chat",
      meta: "Only its members see it.",
      picture: (
        <>
          <Picture.Bubble>
            <Picture.Faces people={people} />
          </Picture.Bubble>
          <Picture.Gap />
          <Picture.Faces />
        </>
      ),
    },
    {
      value: "channel",
      label: "Channel",
      meta: "Others find it and read everything.",
      picture: (
        <>
          <Picture.Bubble>
            <Mark icon="speakerphone" color="var(--k2-app)" />
            <Picture.Lines />
          </Picture.Bubble>
          <Picture.Gap dotted />
          <Picture.Faces people={people} />
        </>
      ),
    },
  ],
  reach: () => [
    {
      value: "private",
      label: "Private",
      meta: "Everything stays on your own servers.",
      picture: (
        <Picture.House>
          <Picture.Sign icon="server-2" />
        </Picture.House>
      ),
    },
    {
      value: "hosted",
      label: "Hosted",
      meta: "Requests go outside.",
      picture: (
        <>
          <Picture.House>
            <Picture.Sheet />
          </Picture.House>
          <Picture.Arrow from="left" />
          <Picture.Sign icon="server-2" corner={<Picture.Seal icon="shield-check" tone="ok" />} />
        </>
      ),
    },
  ],
  place: () => [
    { value: "window", label: "Announcement", meta: "Opens once as a window.", picture: <Picture.Page shows="window" /> },
    { value: "banner", label: "Banner", meta: "Stays at the top until it is closed.", picture: <Picture.Page shows="banner" /> },
  ],
  device: () => [
    { value: "guests", label: "For guests", meta: "To read and scroll.", picture: <Picture.Phone /> },
    { value: "monitor", label: "For a monitor", meta: "Fills the screen and does not scroll.", picture: <Picture.Monitor /> },
  ],
  files: () => [
    {
      value: "new",
      label: "Only the new one",
      meta: "The one that exists stays as it is.",
      picture: (
        <Picture.Row>
          <Picture.File />
          <Picture.File state="new" />
        </Picture.Row>
      ),
    },
    {
      value: "all",
      label: "Both",
      meta: "The one that exists is replaced.",
      picture: (
        <Picture.Row>
          <Picture.File state="replaced" />
          <Picture.File state="new" />
        </Picture.Row>
      ),
    },
  ],
  view: () => [
    { value: "list", label: "Empty", meta: "A list.", picture: <Picture.View kind="list" /> },
    { value: "board", label: "Tasks", meta: "A board.", picture: <Picture.View kind="board" /> },
    { value: "calendar", label: "Calendar", meta: "For dates.", picture: <Picture.View kind="calendar" /> },
    { value: "table", label: "Project", meta: "A table.", picture: <Picture.View kind="table" /> },
  ],
};

export default showcase(Picture.Sign, {
  lead: "Shapes for the picture above a choice: who, which way and what changes.",
  start: { scene: "direction" },
  options: [
    {
      name: "scene",
      values: {
        direction: "Which way data goes",
        audience: "Who sees something",
        reach: "What stays inside",
        place: "Where something appears",
        device: "On which device",
        files: "What is replaced",
        view: "Which view",
      },
    },
  ],
  variants: {
    "Which way": {},
    "Who sees it": { scene: "audience" },
    "What stays inside": { scene: "reach" },
    "Where it appears": { scene: "place" },
    "On which device": { scene: "device" },
    "What is replaced": { scene: "files" },
    "Which view": { scene: "view" },
  },
  place: "card",
  height: 420,
  example: (p) => {
    const [value, setValue] = createSignal("");
    return (
      <Choice
        name="picture"
        label="What fits?"
        cards
        options={
          p.scene === "direction"
            ? scenes.direction()
            : p.scene === "audience"
              ? scenes.audience()
              : p.scene === "reach"
                ? scenes.reach()
                : p.scene === "place"
                  ? scenes.place()
                  : p.scene === "device"
                    ? scenes.device()
                    : p.scene === "files"
                      ? scenes.files()
                      : scenes.view()
        }
        value={value()}
        onChange={setValue}
      />
    );
  },
});
