import type { fileIcons } from "@k2b/stdlib";
import { Icon } from "@k2b/ui/v2";
import { createSignal, createUniqueId, type JSX, onMount, Show } from "solid-js";

/** What stands before the name: a picture or the first frame of a video, else the sign of the thing on its tint. */
export type ResourceArt = {
  icon: string;
  /** The kind of file, which gives the sign its colour; a link and a Cloud resource stay neutral. */
  kind?: ReturnType<typeof fileIcons.getFileCategory>;
  image?: string;
  video?: string;
};

/**
 * One thing that belongs to the item: a file, a link or a Cloud resource, all drawn alike (mockup werkstatt v6,
 * `aufgabe`). A press opens it; what takes it away stands at the end.
 */
export default function ResourceRow(props: {
  art: ResourceArt;
  name: string;
  meta?: string;
  failed?: boolean;
  /** Where it leads; `external` opens beside this page. Without an address `onOpen` shows it here. */
  href?: string;
  external?: boolean;
  onOpen?: () => void;
  end?: JSX.Element;
}) {
  // A press target says the name, and what stands under it as its description: "Plan.pdf", then "PDF · 12 KB".
  const id = createUniqueId();
  const described = () => (props.meta ? `${id}-meta` : undefined);
  // A video in the server's markup would start a load that the page cuts off as it comes alive.
  const [alive, setAlive] = createSignal(false);
  onMount(() => setAlive(true));
  const body = () => (
    <>
      <span class="it-art" data-kind={props.art.kind}>
        <Icon name={props.art.icon} />
        <Show when={props.art.image}>
          {/* The sign lies under the picture and shows while it loads and when it fails. */}
          {(image) => <img src={image()} alt="" loading="lazy" decoding="async" onError={(event) => event.currentTarget.remove()} />}
        </Show>
        <Show when={alive() && props.art.video}>
          {(video) => <video src={`${video()}#t=0.1`} muted playsinline preload="metadata" tabIndex={-1} aria-hidden="true" />}
        </Show>
      </span>
      <span class="it-rtext">
        <span id={`${id}-name`} class="it-rname">
          {props.name}
        </span>
        <Show when={props.meta}>
          <span id={`${id}-meta`} class="it-rmeta" classList={{ "it-failed": props.failed }}>
            {props.meta}
          </span>
        </Show>
      </span>
    </>
  );
  return (
    <li class="it-rrow" data-port="">
      <Show
        when={props.href}
        fallback={
          <Show when={props.onOpen} fallback={<span class="it-rmain">{body()}</span>}>
            <button
              type="button"
              class="it-rmain"
              aria-labelledby={`${id}-name`}
              aria-describedby={described()}
              onClick={() => props.onOpen?.()}
            >
              {body()}
            </button>
          </Show>
        }
      >
        {(href) => (
          <a
            class="it-rmain"
            aria-labelledby={`${id}-name`}
            aria-describedby={described()}
            href={href()}
            target={props.external ? "_blank" : undefined}
            rel={props.external ? "noreferrer" : undefined}
          >
            {body()}
          </a>
        )}
      </Show>
      {props.end}
    </li>
  );
}
