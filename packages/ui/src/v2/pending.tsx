import { createMemo, For, Show } from "solid-js";
import { Row, type RowProps } from "./content";
import { custom } from "./marks";
import { Section, type SectionProps } from "./structure";

/** One kind of work. The app supplies the words, including formatted amounts and deadlines. */
export type PendingItem = Pick<RowProps, "mark" | "href" | "onNavigate" | "onOpen" | "end"> & {
  label: string;
  /** A hint without a count starts directly beside its mark. */
  count?: number | string;
  detail?: string;
  amount?: string;
  due?: { label: string; tone?: "warn" | "bad" };
};

export type PendingProps = Pick<SectionProps, "title" | "level" | "actions"> & {
  items: readonly PendingItem[];
};

/**
 * Work that needs attention above a list. It scrolls with the content and is absent when there is no work.
 * Three or more kinds of work read down two columns from 760 px of section width.
 */
export const Pending = (props: PendingProps) => {
  const digits = createMemo(() => props.items.reduce((max, item) => Math.max(max, String(item.count ?? "").length), 0));
  return (
    <Show when={props.items.length}>
      <Section title={props.title} level={props.level} actions={props.actions}>
        <div
          class="k2-pending"
          data-k2-part="Pending"
          data-columns={props.items.length >= 3 ? 2 : 1}
          style={custom({ "--k2-pending-rows": String(Math.ceil(props.items.length / 2)), "--k2-pending-count": `${digits()}ch` })}
        >
          <For each={props.items}>
            {(item) => (
              <div class="k2-pending-item" title={[item.label, item.detail].filter(Boolean).join(" · ")}>
                <Row
                  mark={item.mark}
                  href={item.href}
                  onNavigate={item.onNavigate}
                  onOpen={item.onOpen}
                  lines={[
                    <span class="k2-pending-title">
                      <Show when={item.count !== undefined}>
                        <span class="k2-pending-count">{item.count}</span>{" "}
                      </Show>
                      <span class="k2-pending-label">{item.label}</span>
                    </span>,
                  ]}
                  meta={item.detail}
                  time={
                    item.amount || item.due ? (
                      <span class="k2-pending-info">
                        <Show when={item.amount}>
                          <span>{item.amount}</span>
                        </Show>
                        <Show when={item.due}>{(due) => <span data-due={due().tone ?? ""}>{due().label}</span>}</Show>
                      </span>
                    ) : undefined
                  }
                  end={item.end}
                />
              </div>
            )}
          </For>
        </div>
      </Section>
    </Show>
  );
};
