import { AGENT_THREAD_FILTERS, type AgentThread, agentThreadGroupKey } from "@k2b/cloud/contracts/agent-threads";
import { type Action, Canvas, Empty, Illustration, Input, Loading, Notice, Pane, Tabs, VirtualList } from "@k2b/ui/v2";
import { createMemo, Show } from "solid-js";
import { ThreadRow, ThreadRowLoading, ThreadsHead } from "./agent-threads.port";
import { AGENT_THREADS_ID, type AgentThreadsState } from "./agent-threads-state";
import { threadsHref } from "./thread-place";
import { groupWords, type ThreadClock } from "./thread-words";

const ROW_HEIGHT = 34;

/**
 * The list of an agent's threads as a `Pane`, from `createAgentThreads`. `home` is the way out for somebody who cannot open
 * the agent, such as their own agent.
 */
export const AgentThreads = (props: { list: AgentThreadsState; home?: Action }) => {
  // The state lives as long as its list, so it is read once.
  const list = props.list;
  const { t, overview } = list;
  let field: HTMLInputElement | HTMLTextAreaElement | undefined;
  const clock = (): ThreadClock => ({
    locale: list.locale(),
    timeZone: list.options.timeZone,
    today: overview()?.today ?? "",
  });
  const hasThreads = () => {
    const counts = overview()?.counts;
    return !!counts && counts.all + counts.archived > 0;
  };
  const filters = () =>
    AGENT_THREAD_FILTERS.map((filter) => ({ filter, count: overview()?.counts[filter] ?? 0 }))
      .filter(({ filter, count }) => count > 0 || filter === "all" || filter === list.filter())
      .map(({ filter, count }) => ({
        label: t()[filter],
        count,
        current: filter === list.filter(),
        href: threadsHref(list.options.path, { filter, search: list.shown().search }, list.options.open()),
        onNavigate: () => list.choose(filter),
      }));
  const anyOpen = createMemo(() => list.threads().some(({ group }) => group !== "ended" && group !== "pinned"));
  const group = (thread: AgentThread) => {
    const key = agentThreadGroupKey(thread);
    const label = groupWords(thread, t(), clock(), { personal: overview()?.personal ?? false, anyOpen: anyOpen() });
    return { key, label, count: list.groups()[key] };
  };
  const clearSearch = () => {
    list.choose(list.filter(), "");
    field?.focus();
  };

  return (
    <Pane label={t().threads}>
      <Canvas label={t().threads} sticky>
        <div class="at" id={AGENT_THREADS_ID}>
          <Show
            when={!list.gone()}
            fallback={<Empty fill illustration={<Illustration name="lock" />} text={t().gone} action={props.home} />}
          >
            <div class="at-room">
              <Show when={overview()}>{(now) => <ThreadsHead overview={now()} t={t()} clock={clock()} />}</Show>
              <Show when={hasThreads()}>
                <div class="at-bar">
                  <div class="at-filters">
                    <Tabs label={t().filters} items={filters()} />
                  </div>
                  <div class="at-search">
                    <Input
                      ref={(element) => (field = element)}
                      type="search"
                      icon="search"
                      variant="subtle"
                      label={t().search}
                      placeholder={t().searchShort}
                      value={list.text()}
                      onInput={list.search}
                    />
                  </div>
                </div>
              </Show>
              <Show when={list.failure()}>
                {(failure) => (
                  <Notice tone="bad" title={t().loadFailed} actions={[{ label: t().retry, onClick: list.retry }]}>
                    {failure().text}
                    <Show when={overview()}> {t().kept}</Show>
                  </Notice>
                )}
              </Show>
              <Show
                when={list.threads().length > 0}
                fallback={
                  <Show when={overview()} fallback={<Show when={!list.failure()}>{<Loading rows={8} lines={1} />}</Show>}>
                    <Show when={hasThreads() && !list.replacing()}>
                      <Show
                        when={list.shown().search}
                        fallback={
                          <Empty
                            illustration={<Illustration name="filter" />}
                            text={t().noneInFilter}
                            inlineAction={{ label: t().showAll, onClick: () => list.choose("all") }}
                          />
                        }
                      >
                        {(search) => (
                          <Empty
                            illustration={<Illustration name="search" />}
                            text={t().noMatch({ search: search() })}
                            inlineAction={{ label: t().clearSearch, onClick: clearSearch }}
                          />
                        )}
                      </Show>
                    </Show>
                  </Show>
                }
              >
                <div class="at-list" aria-busy={list.replacing() ? "true" : undefined}>
                  <VirtualList
                    ref={list.rowsRef}
                    label={t().threads}
                    items={list.threads()}
                    rowKey={(thread) => thread.id}
                    rowHeight={ROW_HEIGHT}
                    group={group}
                    paging={list.paging}
                    loadingRow={() => <ThreadRowLoading />}
                    restoreKey={`agent-threads:${list.options.agentId}:${threadsHref("", list.shown())}`}
                    row={(thread) => (
                      <ThreadRow
                        thread={thread()}
                        {...list.openRow(thread().id)}
                        current={thread().id === list.options.open()}
                        t={t()}
                        clock={clock()}
                      />
                    )}
                  />
                </div>
              </Show>
            </div>
          </Show>
        </div>
      </Canvas>
    </Pane>
  );
};
