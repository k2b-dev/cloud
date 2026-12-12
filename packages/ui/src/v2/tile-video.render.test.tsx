import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";

// A media tile's video (`Tile` `video`) is named in the browser only: a video in the server's markup starts a load that
// the island's own render cuts off and repeats (and in WebKit on Linux stopping it can freeze the page). The server
// draws the symbol and the type, which the frame later covers.

const root = mkdtempSync(resolve(tmpdir(), "k2b-ui-tile-video-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { Tiles } = await import("./index");

test("the server draws a video tile's symbol and type, and no address of its video", () => {
  const html = renderToString(() =>
    createComponent(Tiles, {
      variant: "media",
      items: [{ icon: "player-play", title: "Rundgang.webm", video: "/media/reel.webm", kind: "WEBM", onOpen: () => undefined }],
    }),
  );
  expect(html).toContain("<video");
  expect(html).not.toContain("/media/reel.webm");
  expect(html).toContain("ti-player-play");
  expect(html).toContain(">WEBM<");
  expect(html).toMatch(/ data-preview[ =>]/);
});

test("flat media tiles say so on their grid; media tiles without it and cards do not", () => {
  const tiles = (variant: "media" | "card", flat?: boolean) =>
    renderToString(() => createComponent(Tiles, { variant, flat, items: [{ icon: "photo", title: "Halle.jpg" }] }));
  expect(tiles("media", true)).toContain('data-flat=""');
  expect(tiles("media")).not.toContain("data-flat");
  expect(tiles("card", true)).not.toContain("data-flat");
});

test("a media tile of a name alone has no empty quiet line under it", () => {
  const tile = (meta?: string) =>
    renderToString(() => createComponent(Tiles, { variant: "media", items: [{ icon: "photo", title: "Halle.jpg", meta }] }));
  expect(tile()).not.toContain("k2-tile-line");
  expect(tile("2.4 MB")).toContain("k2-tile-line");
});
