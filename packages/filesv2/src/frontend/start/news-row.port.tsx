import { Avatar, Icon } from "@k2b/ui/v2";
import { For, Show } from "solid-js";
import { previewSource } from "../preview-client";
import { filesUrl } from "../urls";
import { entrySign, pictureOf } from "../v2/entry-sign";
import type { StartMessages } from "./start-messages";
import type { StartNews } from "./start-model";

// PORT (styled by `styles/start.port.css`, placed inside a `Canvas`): one line of what changed, as "Zuletzt" lists it
// beside the person's own things and a folder beside its things: who did what to which thing, with the pictures of an
// upload of several files.

const parentOf = (path: string) => path.split("/").slice(0, -1).join("/");
/** A file opens beside its folder; a folder opens itself. */
const entryHref = (baseId: string, entry: { path: string; directory: boolean }) =>
  entry.directory ? filesUrl(baseId, entry.path) : filesUrl(baseId, parentOf(entry.path), null, entry.path);

/** Pictures in the strip of an upload line; "+n" counts the rest. */
const STRIP = 3;

export function NewsRow(props: { item: StartNews; t: StartMessages; time: string }) {
  const who = () =>
    props.item.actor.kind === "visitor"
      ? props.t.visitor
      : props.item.actor.kind === "user"
        ? (props.item.actor.name ?? props.t.someone)
        : props.t.system;
  const upload = props.item.upload;
  const words = upload
    ? [
        props.t.uploadedMany({ count: upload.files.length, photos: upload.files.every((file) => previewSource(file) === "image") }),
        props.t.uploadedManyAfter,
      ]
    : [props.t.did(props.item.action), props.t.didAfter(props.item.action)];
  const pictures = upload?.files.flatMap((file) => {
    const src = pictureOf(upload.baseId, file, "small");
    return src ? [{ file, src }] : [];
  });
  const rest = upload && pictures ? upload.files.length - Math.min(pictures.length, STRIP) : 0;
  return (
    <li class="fz-news" data-v2="Row" data-port>
      <Show
        when={props.item.actor.kind === "user"}
        fallback={
          <span class="fz-sys">
            <Icon name={props.item.actor.kind === "visitor" ? "world" : "folders"} />
          </span>
        }
      >
        <Avatar name={who()} decorative />
      </Show>
      <span class="fz-say">
        <b>{who()}</b> {words[0]}{" "}
        <Show when={props.item.target} fallback={<span>{props.item.name}</span>}>
          {(target) => (
            <a class="fz-ref" href={entryHref(target().baseId, { path: target().path, directory: props.item.directory })}>
              {props.item.name}
            </a>
          )}
        </Show>
        <Show when={words[1]}>{(after) => <> {after()}</>}</Show>
        <Show when={pictures && pictures.length > 0}>
          <span class="fz-strip">
            <For each={pictures!.slice(0, STRIP)}>
              {(picture) => (
                <a class="fz-pic" href={entryHref(upload!.baseId, picture.file)} aria-label={picture.file.name}>
                  <Icon name={entrySign(picture.file).icon} color={entrySign(picture.file).color} />
                  <img src={picture.src} alt="" loading="lazy" decoding="async" />
                </a>
              )}
            </For>
            <Show when={rest > 0}>
              <span class="fz-pic fz-rest" role="img" aria-label={props.t.morePictures(rest)}>
                {`+${rest}`}
              </span>
            </Show>
          </span>
        </Show>
      </span>
      <time class="fz-time" datetime={props.item.time}>
        {props.time}
      </time>
    </li>
  );
}
