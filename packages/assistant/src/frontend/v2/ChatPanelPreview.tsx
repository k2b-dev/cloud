import { CLOUD_AI_VIEW_SUFFIX, isAiViewPath } from "@k2b/cloud/ai/browser";
import type { ConversationFileSource } from "@k2b/cloud/ai/solid";
import { CloudViewFile } from "@k2b/cloud/ai/ui";
import { FileView, useLocale } from "@k2b/ui";
import { createResource, Match, Show, Switch } from "solid-js";
import { chatPanelMessages } from "./chat-panel-messages";
import { type ChatPanelUnfold, readMailFile } from "./chat-panel-model";

/** Lines of a document the unfolded row shows; "Open large" shows all of it. */
const PREVIEW_LINES = 12;

const textOf = (content: { encoding: "utf8" | "base64"; content: string }) =>
  content.encoding === "utf8" ? content.content : new TextDecoder().decode(Uint8Array.from(atob(content.content), (c) => c.charCodeAt(0)));

/** A mail Gustav wrote, as the mockup's `.mailv`: to whom, its subject and its text. Sending it waits for #4809. */
function MailPreview(props: { file: ChatPanelUnfold; source: ConversationFileSource }) {
  const locale = useLocale();
  const t = () => chatPanelMessages.resolve([locale()]).t;
  const [mail] = createResource(
    () => props.file.path,
    async (path) => readMailFile(textOf(await props.source.read(path))),
  );
  return (
    <Show
      when={!mail.error && mail()}
      fallback={
        mail.error ? (
          <p class="gv-hint" role="alert">
            {t().previewFailed}
          </p>
        ) : (
          <span class="gv-inline__wait" aria-hidden="true" />
        )
      }
    >
      {(shown) => (
        <div class="gv-mailv">
          <div class="gv-mailv__f">
            <span>{t().mailTo}</span>
            {shown().to}
          </div>
          <div class="gv-mailv__f">
            <span>{t().mailSubject}</span>
            {shown().subject}
          </div>
          <div class="gv-mailv__bd">{shown().body}</div>
        </div>
      )}
    </Show>
  );
}

/**
 * A file unfolded under its row in the chat's panel (mockup v2-assistant-panel-tabs v24, `.inline`): a view drawn as in
 * the chat, an image as itself, a mail as a mail, any other file as the start of its preview. The panel loads it only
 * once a row unfolds.
 */
export default function ChatPanelPreview(props: { file: ChatPanelUnfold; source: ConversationFileSource }) {
  const href = () => props.source.downloadHref?.(props.file.path) ?? undefined;
  const view = () => props.file.view && isAiViewPath(props.file.path) && props.file.path.endsWith(CLOUD_AI_VIEW_SUFFIX);
  return (
    <Switch
      fallback={
        <FileView
          file={{ path: props.file.path }}
          load={() => props.source.read(props.file.path)}
          previewLines={PREVIEW_LINES}
          headingScale="compact"
        />
      }
    >
      <Match when={view() && href()}>{(url) => <CloudViewFile path={props.file.path} url={url()} />}</Match>
      <Match when={props.file.image && href()}>
        {(src) => <img class="gv-inline__img" src={src()} alt={props.file.name} loading="lazy" />}
      </Match>
      <Match when={props.file.mail}>
        <MailPreview file={props.file} source={props.source} />
      </Match>
    </Switch>
  );
}
