import type { DateContext } from "@k2b/stdlib";
import { Dialog, Digest, Empty, Failed, Icon, Illustration, openDialog, Section } from "@k2b/ui/v2";
import { For, Show } from "solid-js";
import type { MailActivityEvent } from "../../service/collaboration";
import { conversationActivityDays } from "./mail-activity-presentation";
import { mailRetry } from "./mail-failure-text";
import { mailReaderMessages } from "./mail-reader-messages";

/** "…" → "Show activity": what happened to the conversation as the shared timeline, newest first. */
export const openMailActivityDialog = (options: {
  activity: readonly MailActivityEvent[];
  unavailable: boolean;
  onRetry: () => void;
  dateConfig: DateContext;
  locale: string;
}): Promise<unknown> => {
  const t = mailReaderMessages.resolve([options.locale]).t;
  const days = conversationActivityDays(options.activity, options.locale, options.dateConfig, new Date());
  return openDialog<void>(
    (close) => (
      <Dialog
        wide
        open
        onOpenChange={(open) => {
          if (!open) close();
        }}
        title={t.activityTitle}
        foot={null}
      >
        <Show
          when={!options.unavailable}
          fallback={
            <Failed
              title={t.activityUnavailableTitle}
              titleLevel={3}
              {...mailRetry(options.locale)}
              onRetry={() => {
                close();
                options.onRetry();
              }}
            />
          }
        >
          <For
            each={days}
            fallback={<Empty illustration={<Illustration name="welcome" />} title={t.noActivityTitle} titleLevel={3} text={t.noActivity} />}
          >
            {([day, entries]) => (
              <Section title={day}>
                <Digest
                  timeline
                  label={day}
                  activity={entries.map((entry) => ({
                    id: entry.id,
                    at: entry.at,
                    time: entry.times[0]!.time,
                    actor: entry.actor,
                    person: entry.avatar.kind === "person" ? { name: entry.avatar.name, image: entry.avatar.src } : undefined,
                    icon: entry.avatar.kind === "service" ? "robot" : entry.avatar.kind === "deleted" ? "user-off" : "settings",
                    end: (
                      <Icon
                        name={entry.icon.replace(/^ti ti-/, "")}
                        tone={entry.tone === "danger" ? "bad" : undefined}
                        label={entry.iconLabel}
                      />
                    ),
                    text: entry.text,
                    count: entry.times.length,
                    detail:
                      entry.times.length > 1
                        ? () => <Digest timeline label={entry.text} activity={entry.times.map((time) => ({ ...time, text: entry.text }))} />
                        : undefined,
                  }))}
                />
              </Section>
            )}
          </For>
        </Show>
      </Dialog>
    ),
    options.locale,
  );
};
