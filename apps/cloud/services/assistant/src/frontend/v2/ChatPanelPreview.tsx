import { CLOUD_AI_VIEW_SUFFIX, isAiViewPath } from "@k2b/cloud/ai/browser";
import type { ConversationFileSource } from "@k2b/cloud/ai/solid";
import { CloudViewFile } from "@k2b/cloud/ai/ui";
import { Placeholder, useLocale } from "@k2b/ui";
import { createResource, Match, Show, Switch } from "solid-js";
import { AssistantFilePreview } from "../AssistantFilePreview";
import { chatPanelMessages } from "./chat-panel-messages";
import { type ChatPanelUnfold, readMailFile } from "./chat-panel-model";

const textOf = (content: { encoding: "utf8" | "base64"; content: string }) =>
  content.encoding === "utf8" ? content.content : new TextDecoder().decode(Uint8Array.from(atob(content.content), (c) => c.charCodeAt(0)));

/** A mail Gustav wrote, as the mockup's `.mailv`: to whom, its subject and its text. Sending it waits for #4809. */
function MailPreview(props: { file: ChatPanelUnfold; source: ConversationFileSource }) {
  const locale = useLocale();
  const t = () => chatPanelMessages.resolve([locale()]).t;
  const [mail, { refetch }] = createResource(
    () => props.file.path,
    async (path) => readMailFile(textOf(await props.source.read(path))),
  );
  return (
    <Show
      when={!mail.error && mail()}
      fallback={
        mail.error ? (
          <Placeholder
            state="error"
            variant="inline"
            description={t().previewFailed}
            inlineAction={{ label: t().retry, onClick: () => void refetch() }}
          />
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

/** An unfolded result uses the same viewer as its workspace tab. Views and mail keep their domain renderers. */
export default function ChatPanelPreview(props: { file: ChatPanelUnfold; source: ConversationFileSource }) {
  const href = () => props.source.downloadHref?.(props.file.path) ?? undefined;
  const view = () => props.file.view && isAiViewPath(props.file.path) && props.file.path.endsWith(CLOUD_AI_VIEW_SUFFIX);
  return (
    <Switch
      fallback={
        <div class="gv-inline__file">
          <AssistantFilePreview source={props.source} path={props.file.path} name={props.file.name} />
        </div>
      }
    >
      <Match when={view() && href()}>{(url) => <CloudViewFile path={props.file.path} url={url()} />}</Match>
      <Match when={props.file.mail}>
        <MailPreview file={props.file} source={props.source} />
      </Match>
    </Switch>
  );
}
