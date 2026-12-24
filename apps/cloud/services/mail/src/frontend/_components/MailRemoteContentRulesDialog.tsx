import { isComposingKey } from "@k2b/stdlib/browser";
import { mutation, query } from "@k2b/stdlib/solid";
import { toast } from "@k2b/ui";
import {
  Button,
  Empty,
  Failed,
  Field,
  Illustration,
  Input,
  Loading,
  Notice,
  Row,
  Section,
  Select,
  Text,
  useLocale,
  VirtualList,
} from "@k2b/ui/v2";
import { createMemo, createSignal, onCleanup, Show } from "solid-js";
import { isServer } from "solid-js/web";
import { apiClient } from "../../api/client";
import type { RemoteContentRuleScope } from "../../contracts";
import type { RemoteContentRule } from "../../service/remote-content";
import { readApiError } from "./api-response";
import { mailRetry } from "./mail-failure-text";
import { setRevokedRuleIds } from "./mail-revoked-image-rules";
import { mailSettingsMessages } from "./mail-settings-messages";

export default function MailImageSettings(props: { mailboxId: string }) {
  const locale = useLocale();
  const messages = createMemo(() => mailSettingsMessages.resolve([locale()]).t);
  const [scope, setScope] = createSignal<RemoteContentRuleScope>("sender");
  const [value, setValue] = createSignal("");

  const rules = query.create<string, RemoteContentRule[]>({
    enabled: () => !isServer,
    source: () => props.mailboxId,
    load: async (mailboxId, { abortSignal }) => {
      const response = await apiClient.mailboxes[":mailboxId"]["remote-content-rules"].$get(
        { param: { mailboxId } },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(await readApiError(response, messages().failedLoadRemoteImagePreferences));
      return response.json();
    },
  });

  const create = mutation.create<RemoteContentRule, void>({
    mutation: async (_input, { abortSignal }) => {
      const response = await apiClient.mailboxes[":mailboxId"]["remote-content-rules"].$post(
        {
          param: { mailboxId: props.mailboxId },
          json: { scope: scope(), value: value().trim() },
        },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(await readApiError(response, messages().failedSaveRemoteImagePreference));
      return response.json();
    },
    onSuccess: () => {
      setValue("");
      toast.success(messages().remoteImagePreferenceSaved);
      void rules.invalidate().catch(() => undefined);
    },
  });
  const remove = mutation.keyed<string, void, void>((ruleId) => ({
    mutation: async (_, { abortSignal }) => {
      const response = await apiClient.mailboxes[":mailboxId"]["remote-content-rules"][":ruleId"].$delete(
        { param: { mailboxId: props.mailboxId, ruleId } },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(await readApiError(response, messages().failedRemoveRemoteImagePreference));
    },
    onSuccess: () => {
      setRevokedRuleIds((ids) => new Set([...ids, ruleId]));
      void rules.invalidate().catch(() => undefined);
    },
    onError: (error) => toast.error(error.message),
  }));
  onCleanup(() => create.abort());
  const label = () => (scope() === "sender" ? messages().emailAddress : messages().domain);
  return (
    <>
      <Text muted>{messages().remoteImagesSubtitle}</Text>
      <Show
        when={rules.data()}
        fallback={
          <Show when={rules.error()} fallback={<Loading rows={3} />}>
            {(error) => (
              <Failed
                title={messages().remoteImagesFailedTitle}
                titleLevel={4}
                {...mailRetry(locale(), error().message, messages().failedLoadRemoteImagePreferences)}
                onRetry={() => void rules.refresh()}
              />
            )}
          </Show>
        }
      >
        {(current) => (
          <>
            <Show when={rules.error()}>
              <Notice tone="warn" primary={{ label: messages().retry, onClick: () => void rules.refresh() }}>
                {messages().remoteImagePreferencesStale}
              </Notice>
            </Show>
            <Show
              when={current().length}
              fallback={
                <Empty
                  illustration={<Illustration name="welcome" />}
                  title={messages().noAutomaticImageLoadingTitle}
                  titleLevel={4}
                  text={messages().noAutomaticImageLoading}
                />
              }
            >
              <VirtualList
                items={current()}
                label={messages().remoteImages}
                rowKey={(rule) => rule.id}
                lines={2}
                row={(rule) => (
                  <Row
                    icon={rule().scope === "sender" ? "user" : "world"}
                    lines={[rule().value, rule().scope === "sender" ? messages().sender : messages().domain]}
                    end={
                      <Button
                        danger
                        label={messages().removeValue({ value: rule().value })}
                        busy={remove(rule().id).loading()}
                        disabled={!!rules.error()}
                        onClick={() => void remove(rule().id).mutate()}
                      >
                        {messages().remove}
                      </Button>
                    }
                  />
                )}
              />
            </Show>
            <Section title={messages().alwaysLoadImages} summary={messages().remoteImagesPrivacy}>
              <Field label={messages().match}>
                <Select
                  disabled={create.loading()}
                  value={scope()}
                  onChange={(v) => setScope(v === "domain" ? "domain" : "sender")}
                  options={[
                    { value: "sender", label: messages().sender },
                    { value: "domain", label: messages().domain },
                  ]}
                />
              </Field>
              <Field label={label()} required>
                <Input
                  disabled={create.loading()}
                  value={value()}
                  onInput={setValue}
                  maxLength={320}
                  placeholder={scope() === "sender" ? "name@example.com" : "example.com"}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && !isComposingKey(event) && !create.loading() && value().trim() && !rules.error())
                      void create.mutate();
                  }}
                />
              </Field>
              <Button
                icon="plus"
                variant="primary"
                disabled={!value().trim() || !!rules.error()}
                mutation={create}
                action={() => create.mutate()}
              >
                {messages().add}
              </Button>
            </Section>
          </>
        )}
      </Show>
    </>
  );
}
