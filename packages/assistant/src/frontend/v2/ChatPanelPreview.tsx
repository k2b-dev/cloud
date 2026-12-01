import { CLOUD_AI_VIEW_SUFFIX, isAiViewPath } from "@k2b/cloud/ai/browser";
import type { ConversationFileSource } from "@k2b/cloud/ai/solid";
import { CloudViewFile } from "@k2b/cloud/ai/ui";
import { FileView } from "@k2b/ui";
import { Show } from "solid-js";
import type { ChatPanelUnfold } from "./chat-panel-model";

/** Lines of a document the unfolded row shows; "Open large" shows all of it. */
const PREVIEW_LINES = 12;

/**
 * A file unfolded under its row in the chat's panel (mockup v2-assistant-panel-tabs v24, `.inline`): a view drawn as in
 * the chat, an image as itself, any other file as the start of its preview. The panel loads it only once a row unfolds.
 */
export default function ChatPanelPreview(props: { file: ChatPanelUnfold; source: ConversationFileSource }) {
  const href = () => props.source.downloadHref?.(props.file.path) ?? undefined;
  const view = () => props.file.view && isAiViewPath(props.file.path) && props.file.path.endsWith(CLOUD_AI_VIEW_SUFFIX);
  return (
    <Show
      when={view() && href()}
      fallback={
        <Show
          when={props.file.image && href()}
          fallback={
            <FileView
              file={{ path: props.file.path }}
              load={() => props.source.read(props.file.path)}
              previewLines={PREVIEW_LINES}
              headingScale="compact"
              downloadHref={href()}
            />
          }
        >
          {(src) => <img class="gv-inline__img" src={src()} alt={props.file.name} loading="lazy" />}
        </Show>
      }
    >
      {(url) => <CloudViewFile path={props.file.path} url={url()} />}
    </Show>
  );
}
