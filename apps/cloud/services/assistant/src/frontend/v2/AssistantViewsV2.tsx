import type { codeProjectPane } from "@k2b/cloud/ssr/code-project";
import { useLocale } from "@k2b/ui";
import { type Action, Canvas, Pane } from "@k2b/ui/v2";
import { type ComponentProps, type JSX, onCleanup, onMount, Show } from "solid-js";
import { AppsContent, CodeProjectContent, PrefsContent, ProjectContent } from "#assistant-views";
import { assistantMessages } from "../messages";

/**
 * The views that take the chat's place. Their panes come with the page, since a pane tells the frame its width, its way
 * back and what it shows; what stands in them loads by itself once the chat works, or at once when its address is open.
 */

/** Loads the code of the views once the page is there and idle, one after the other. */
export const loadViewsAhead = (loads: readonly (() => Promise<void>)[]) =>
  onMount(() => {
    let gone = false;
    onCleanup(() => {
      gone = true;
    });
    const idle = () =>
      new Promise<void>((resolve) => {
        // WebKit has no requestIdleCallback.
        if (typeof requestIdleCallback === "function") requestIdleCallback(() => resolve());
        else setTimeout(resolve, 200);
      });
    const run = async () => {
      for (const load of loads) {
        await idle();
        if (gone) return;
        await load();
      }
    };
    if (document.readyState === "complete") void run();
    else window.addEventListener("load", () => void run(), { once: true });
  });

/** The person's applications, with the way back to the chat where no sidebar leads there (the side panel). */
export const AppsView = (
  props: ComponentProps<typeof AppsContent> & {
    back?: Action;
    /** Stands in front of the panel's tabs, which stay mounted behind it. */
    detail?: boolean;
    /** The side panel's row of "New chat" and "All chats" under the view, as under the chat. */
    end?: JSX.Element;
  },
) => {
  const locale = useLocale();
  const label = () => assistantMessages.resolve([locale()]).t.myCode;
  return (
    <Pane label={label()} detail={props.detail} back={props.back} wideBack={Boolean(props.back)}>
      {/* Outside the drawing: a pane of the panel takes its height from the canvas right in it. */}
      <Canvas label={label()} height="fill">
        <div class="cp">
          <AppsContent {...props} />
        </div>
      </Canvas>
      <Show when={props.end} keyed>
        {(end) => (
          <Canvas label={label()}>
            {/* Quiet buttons with a padding of their own: their symbols stand on the pane's text edge. */}
            <div style={{ padding: "8px 0" }}>{end}</div>
          </Canvas>
        )}
      </Show>
    </Pane>
  );
};

/**
 * One personal Code. On the phone the sidebar is out of sight: the way back to the list stands above the project's own
 * head; a run opened by its address is a page of its own, whose way back leads to the runs (`pane`, from the server).
 */
export const CodeProjectView = (props: {
  data: ComponentProps<typeof CodeProjectContent>["data"];
  pane?: ReturnType<typeof codeProjectPane>;
}) => {
  const locale = useLocale();
  const label = () => props.data.owner.title || assistantMessages.resolve([locale()]).t.myCode;
  return (
    // Without a Code to show (no access, Core cannot answer) the page has no head, so the way back names the Code itself.
    <Pane label={label()} back={props.pane?.back} detail={props.pane?.detail} ownHead={props.data.state.kind === "ready"}>
      <CodeProjectContent data={props.data} label={label()} />
    </Pane>
  );
};

/** Gustav's settings. */
export const PrefsView = (props: ComponentProps<typeof PrefsContent>) => {
  const locale = useLocale();
  return (
    <Pane label={assistantMessages.resolve([locale()]).t.personalize}>
      <PrefsContent {...props} />
    </Pane>
  );
};

/** The open Project. */
export const ProjectView = (props: ComponentProps<typeof ProjectContent>) => (
  <>
    <Pane label={props.settingsOf ? props.text("Project settings") : props.props.project.name}>
      <ProjectContent {...props} />
    </Pane>
    {props.lightboxView()}
  </>
);
