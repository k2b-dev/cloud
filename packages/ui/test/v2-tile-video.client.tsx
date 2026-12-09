import { render } from "solid-js/web";
import { Pane, Tiles, Workspace } from "../src/v2";

// Media tiles whose videos have no picture of their own (`Tile` `video`, Spaces task attachments): one the browser
// plays, one it cannot read, and a photo beside them. Each tile counts its presses.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2VideoTilePresses?: Record<string, number>;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("tile video: #root is missing");
window.__k2VideoTilePresses = {};
const press = (key: string) => () => {
  const presses = window.__k2VideoTilePresses ?? {};
  presses[key] = (presses[key] ?? 0) + 1;
  window.__k2VideoTilePresses = presses;
};
render(
  () => (
    <Workspace>
      <Pane label="Anhänge">
        <Tiles
          variant="media"
          label="Anhänge"
          items={[
            {
              key: "reel",
              icon: "player-play",
              title: "Rundgang Halle B.webm",
              meta: "1,2 MB",
              video: "/media/reel.webm",
              kind: "WEBM",
              onOpen: press("reel"),
            },
            {
              key: "broken",
              icon: "player-play",
              title: "Kaputt.mov",
              meta: "24 B",
              video: "/media/broken.mov",
              kind: "MOV",
              onOpen: press("broken"),
            },
            { key: "photo", icon: "photo", title: "Rampe.png", meta: "2 KB", image: "/media/photo.svg", onOpen: press("photo") },
          ]}
        />
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
