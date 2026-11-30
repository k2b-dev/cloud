import {
  Button,
  CheckboxCard,
  ChoiceList,
  DashboardFrame,
  DataTable,
  DescriptionList,
  MarkdownView,
  NoticeCard,
  ReferenceChip,
  StatCell,
  StatGrid,
  StatusBadge,
  TextInput,
  useLocale,
} from "@k2b/ui";
import {
  type Accessor,
  createContext,
  createMemo,
  createSignal,
  For,
  type JSX,
  Match,
  onCleanup,
  onMount,
  Show,
  Switch,
  sharedConfig,
  useContext,
} from "solid-js";
import { CloudChartBlock, CloudExplorerView } from "#chat-charts";
import { importOnDemand } from "../browser/reload";
import { type DescriptionObject, descriptionObject, descriptionTable } from "../descriptions/description-table";
import { formatDescriptionChange, formatDescriptionNumber } from "../descriptions/format";
import { DetailPanel, StatsPanel } from "./BlockPanels";
import { BlockActions, useBlockFrame } from "./block-actions";
import { blockFileName, figuresCopy, saveBlob, tableCopy, tableCsv, wholeTable } from "./block-copy";
import { BLOCK_PANEL_HEIGHTS, blockChartHeight, blockDescription, blockJson } from "./description";
import { blockWords } from "./messages";
import { blockDataAtPath } from "./path";
import { failedBeforeHydration, retrySource } from "./picture";
import type { Block } from "./schema";
import { SearchToggle } from "./search-toggle";

/**
 * Draws checked, bound blocks with shared components: a capability result in the conversation, the details of an
 * approval, and the search preview. The renderer, never the app, decides depth: frames with a chart or table and cards
 * with an image are islands; key figures, text lists and the options of a choice stay flat. No app code, markup or
 * expression runs here; values come from bound paths.
 */

/** A choice the person can answer once; Cloud owns its state and posts the chosen stable ids. */
export type BlockChoiceState = {
  /** `open` takes a choice; `busy` waits for the turn to end; `answered` and `superseded` are read-only. */
  state: "open" | "busy" | "answered" | "superseded";
  /** The ids chosen, from the stored answer once answered. */
  chosen?: readonly string[];
  /** When it was answered, formatted for the reader. */
  answeredAt?: string;
  submit?: (blockId: string, ids: string[]) => Promise<boolean>;
};

/** The fields of a draft: editable while the card edits, locked while it asks for approval. */
export type BlockDraftState = {
  editable: boolean;
  values: Readonly<Record<string, string>>;
  onChange: (name: string, value: string) => void;
};

export type BlockTreeProps = {
  blocks: readonly Block[];
  /** `result` in the conversation, `review` inside an approval, `preview` in search. */
  host: "result" | "review" | "preview";
  locale: string;
  timeZone: string;
  choice?: BlockChoiceState;
  draft?: BlockDraftState;
};

type Leaf<K extends Block["kind"]> = Extract<Block, { kind: K }>;
type Host = BlockTreeProps["host"];

const text = (value: unknown): string =>
  value === undefined || value === null
    ? ""
    : typeof value === "string"
      ? value
      : typeof value === "number" || typeof value === "boolean"
        ? String(value)
        : "";
const at = (item: unknown, path: readonly string[] | undefined): unknown => (path ? blockDataAtPath(item, path) : undefined);
const items = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);
const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
/** A key-figure or table description as the shared description blocks read it. */
const descriptionSpec = (description: unknown): DescriptionObject => {
  const json = blockJson(description);
  return json !== null && typeof json === "object" && !Array.isArray(json) ? json : {};
};

/** The contract checked every source; only a root-relative path of the answering app reaches the browser. */
const imageSource = (value: unknown): string | undefined => {
  const source = text(value);
  return source.startsWith("/") && !source.startsWith("//") ? source : undefined;
};

const external = (href: string) => href.startsWith("https://");

/** Every block of a tree, sections included, to find what a choice's options are drawn as. */
const flatten = (blocks: readonly Block[]): Block[] =>
  blocks.flatMap((block) => (block.kind === "Section" ? flatten(block.children) : [block]));

/** The one choice of a tree, shared by the cards or the list that draw its options and by its foot. */
type ChoiceModel = {
  block: Leaf<"Choice">;
  state: Accessor<BlockChoiceState["state"]>;
  chosen: Accessor<string[]>;
  readOnly: Accessor<boolean>;
  toggle: (id: string, on: boolean) => void;
  /** Whether the options are drawn by cards elsewhere in the tree. */
  drawnBy: "cards" | "list";
};
const ChoiceContext = createContext<ChoiceModel>();

function useChoiceModel(blocks: () => readonly Block[], choice: () => BlockChoiceState | undefined): ChoiceModel | undefined {
  const all = createMemo(() => flatten(blocks()));
  const block = () => all().find((node): node is Leaf<"Choice"> => node.kind === "Choice");
  const [picked, setPicked] = createSignal<string[]>([]);
  const found = block();
  if (!found) return undefined;
  const state = () => choice()?.state ?? "superseded";
  return {
    block: found,
    state,
    chosen: () => (state() === "answered" ? [...(choice()?.chosen ?? [])] : picked()),
    readOnly: () => state() !== "open",
    toggle: (id, on) =>
      setPicked((current) =>
        found.mode === "one" ? (on ? [id] : []) : on ? [...new Set([...current, id])] : current.filter((entry) => entry !== id),
      ),
    drawnBy: all().some((node) => node.kind === "Cards" && node.choose === found.id) ? "cards" : "list",
  };
}

function DetailBlock(props: { block: Leaf<"Detail">; host: Host; locale: string }) {
  const words = () => blockWords(props.locale);
  type Row = Leaf<"Detail">["items"][number];
  // A number with a format reads as key figures and tables show it; without one it stays as the app wrote it.
  const value = (value: unknown, format: Row["format"]) =>
    typeof value === "boolean"
      ? value
        ? words().yes
        : words().no
      : typeof value === "number" && format
        ? formatDescriptionNumber(value, format, props.locale)
        : text(value);
  // A changed number reads in one format; when both sides would read alike, both show more digits.
  const shown = (row: Row): [string, string] =>
    typeof row.before === "number" && typeof row.value === "number" && row.format
      ? formatDescriptionChange(row.before, row.value, row.format, props.locale)
      : [value(row.before, row.format), value(row.value, row.format)];
  const list = () => (
    <DescriptionList
      layout="rows"
      size="sm"
      items={props.block.items.map((row) => ({
        term: row.label,
        description:
          row.type === "status" && typeof row.value === "string" && row.states?.[row.value] ? (
            <StatusBadge tone={row.states[row.value]!.tone} label={row.states[row.value]!.label} variant="dot" />
          ) : (
            <span class="cloud-blocks__value">
              <Show when={row.before !== undefined && row.before !== null}>
                <span class="k2b-sr-only">{words().before}:</span>
                <s class="cloud-blocks__before">{shown(row)[0]}</s>
                <i class="ti ti-arrow-right" aria-hidden="true" />
              </Show>
              <strong>{shown(row)[1]}</strong>
            </span>
          ),
      }))}
    />
  );
  // In an approval the details already lie on their own surface, and the search dialog is flat inside: there a
  // detail block is its title and its rows. Elsewhere it is a framed island.
  return (
    <Switch
      fallback={
        <DashboardFrame title={props.block.title} headingLevel={4}>
          {list()}
        </DashboardFrame>
      }
    >
      <Match when={props.host === "review"}>{list()}</Match>
      <Match when={props.host === "preview" || props.host === "result"}>
        <div class="k2-ui">
          <DetailPanel block={props.block} locale={props.locale} />
        </div>
      </Match>
    </Switch>
  );
}

function CardsBlock(props: { block: Leaf<"Cards">; locale: string }) {
  const words = () => blockWords(props.locale);
  const choice = useContext(ChoiceContext);
  const list = createMemo(() => items(props.block.items));
  const media = () => props.block.card.image !== undefined;
  const choosing = () => (choice && props.block.choose === choice.block.id ? choice : undefined);
  const name = `cloud-choice-${props.block.choose ?? "cards"}`;
  return (
    <section class="cloud-blocks__cards" data-media={media() ? "" : undefined} aria-label={props.block.title}>
      <h4 class="cloud-blocks__title">
        {props.block.title}
        <span class="cloud-blocks__count">{list().length}</span>
      </h4>
      <Show when={list().length > 0} fallback={<p class="cloud-blocks__empty">{props.block.empty ?? words().emptyCards}</p>}>
        <ul class="cloud-blocks__card-list" role={choosing() ? (choosing()!.block.mode === "one" ? "radiogroup" : "group") : undefined}>
          <For each={list()}>
            {(item) => {
              const id = () => text(at(item, props.block.card.id));
              const title = () => text(at(item, props.block.card.title));
              const href = () => {
                const target = text(at(item, props.block.card.href));
                return external(target) || imageSource(target) ? target : undefined;
              };
              const image = () => imageSource(at(item, props.block.card.image));
              const selected = () => choosing()?.chosen().includes(id()) ?? false;
              const body = () => (
                <>
                  <Show when={image()}>
                    {(src) => (
                      <img
                        class="cloud-blocks__card-image"
                        src={src()}
                        alt={text(at(item, props.block.card.imageAlt)) || title()}
                        loading="lazy"
                      />
                    )}
                  </Show>
                  <div class="cloud-blocks__card-body">
                    <Show when={items(at(item, props.block.card.badges)).length > 0}>
                      <span class="cloud-blocks__badges">
                        <For each={items(at(item, props.block.card.badges)).slice(0, 3)}>
                          {(badge) => <span class="cloud-blocks__badge">{text(badge)}</span>}
                        </For>
                      </span>
                    </Show>
                    <strong class="cloud-blocks__card-title">{title()}</strong>
                    <Show when={text(at(item, props.block.card.subtitle))}>
                      {(subtitle) => <span class="cloud-blocks__card-subtitle">{subtitle()}</span>}
                    </Show>
                    <Show when={text(at(item, props.block.card.rating))}>
                      {(rating) => (
                        <span class="cloud-blocks__rating">
                          <svg class="cloud-blocks__star" viewBox="0 0 24 24" aria-hidden="true">
                            <path d="M12 17.75l-6.172 3.245l1.179 -6.873l-5 -4.867l6.9 -1l3.086 -6.253l3.086 6.253l6.9 1l-5 4.867l1.179 6.873z" />
                          </svg>
                          {rating()}
                        </span>
                      )}
                    </Show>
                    <Show when={(props.block.card.facts ?? []).length > 0 || text(at(item, props.block.card.price))}>
                      <dl class="cloud-blocks__facts">
                        <For each={props.block.card.facts ?? []}>
                          {(fact) => (
                            <div>
                              <dt>{fact.label}</dt>
                              <dd>{text(at(item, fact.value))}</dd>
                            </div>
                          )}
                        </For>
                        <Show when={text(at(item, props.block.card.price))}>
                          {(price) => (
                            <div>
                              <dd class="cloud-blocks__price">{price()}</dd>
                            </div>
                          )}
                        </Show>
                      </dl>
                    </Show>
                    <Show when={href()}>
                      {(link) => (
                        <a
                          class="cloud-blocks__card-link"
                          href={link()}
                          target={external(link()) ? "_blank" : undefined}
                          rel="noopener noreferrer"
                        >
                          {external(link()) ? new URL(link()).hostname : title()}
                          <i class="ti ti-arrow-up-right" aria-hidden="true" />
                        </a>
                      )}
                    </Show>
                  </div>
                </>
              );
              return (
                <li class="cloud-blocks__card" data-island={image() ? "" : undefined} data-selected={selected() ? "" : undefined}>
                  <Show when={choosing()} fallback={body()}>
                    {(model) => (
                      // A card that is an option is one label: the whole card chooses, the mark shows the choice.
                      <label class="cloud-blocks__card-choice" data-disabled={model().readOnly() ? "" : undefined}>
                        <input
                          class="k2b-sr-only"
                          type={model().block.mode === "one" ? "radio" : "checkbox"}
                          name={name}
                          value={id()}
                          checked={selected()}
                          disabled={model().readOnly()}
                          onChange={(event) => model().toggle(id(), event.currentTarget.checked)}
                        />
                        <span class="cloud-blocks__mark" data-mode={model().block.mode} aria-hidden="true">
                          <i class="ti ti-check" />
                        </span>
                        {body()}
                      </label>
                    )}
                  </Show>
                </li>
              );
            }}
          </For>
        </ul>
      </Show>
    </section>
  );
}

/**
 * An `<img>` cannot read a 202 with `Retry-After`, so a picture that is still being drawn fails like a missing one. It is
 * tried again a fixed few times, a little later and under a fresh address, before the stand-in shows.
 */
const IMAGE_RETRIES = 2;
const IMAGE_RETRY_DELAY_MS = 2_000;

/**
 * One source of a picture, from its first try to its stand-in. While a later try waits, the place keeps its muted
 * ground; the stand-in follows only once every try has failed. Unmounting, or a new source, ends a waiting try.
 */
function BlockPicture(props: { src: string; alt?: string }) {
  // Only a server-drawn picture can fail before its error listener exists; one this code draws reports its own error.
  const hydrating = Boolean(sharedConfig.context);
  const [attempt, setAttempt] = createSignal(0);
  const [phase, setPhase] = createSignal<"loading" | "waiting" | "failed">("loading");
  let timer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(timer));
  const fail = () => {
    if (phase() !== "loading") return;
    if (attempt() >= IMAGE_RETRIES) return setPhase("failed");
    setPhase("waiting");
    timer = setTimeout(() => {
      setAttempt((count) => count + 1);
      setPhase("loading");
    }, IMAGE_RETRY_DELAY_MS);
  };
  return (
    <Switch>
      <Match when={phase() === "loading"}>
        <img
          ref={(image) =>
            // A picture that failed before hydration never fires its error event.
            onMount(() => {
              if (hydrating && attempt() === 0) void failedBeforeHydration(image).then((failed) => failed && attempt() === 0 && fail());
            })
          }
          src={retrySource(props.src, attempt())}
          alt={props.alt}
          loading="lazy"
          data-retry={attempt() ? "" : undefined}
          onError={fail}
        />
      </Match>
      <Match when={phase() === "waiting"}>
        <div class="cloud-blocks__image-wait" role="img" aria-label={props.alt} aria-busy="true" />
      </Match>
      <Match when={phase() === "failed"}>
        <div class="cloud-blocks__image-missing" role="img" aria-label={props.alt}>
          <i class="ti ti-photo-off" aria-hidden="true" />
        </div>
      </Match>
    </Switch>
  );
}

/**
 * A picture holds its place while it loads, on its muted ground. One that cannot be shown, because it is missing or the
 * reader may no longer see it, leaves that place with a quiet symbol and its text alternative instead of a broken image.
 */
function ImageBlock(props: { block: Leaf<"Image"> }) {
  return (
    <Show when={imageSource(props.block.src)}>
      {(src) => (
        <figure
          class="cloud-blocks__image"
          data-ratio={props.block.ratio ? "" : undefined}
          style={props.block.ratio ? { "--cloud-blocks-image-ratio": String(props.block.ratio) } : undefined}
        >
          {/* One place for the picture, its wait, and its stand-in; keyed: every source starts with its own tries. */}
          <div class="cloud-blocks__image-place">
            <Show when={src()} keyed>
              {(source) => <BlockPicture src={source} alt={props.block.alt} />}
            </Show>
          </div>
          <Show when={props.block.caption}>{(caption) => <figcaption>{caption()}</figcaption>}</Show>
        </figure>
      )}
    </Show>
  );
}

function ChoiceBlock(props: { block: Leaf<"Choice">; locale: string; choice?: BlockChoiceState }) {
  const words = () => blockWords(props.locale);
  const model = useContext(ChoiceContext);
  const [sending, setSending] = createSignal(false);
  const [failed, setFailed] = createSignal(false);
  const options = createMemo(() =>
    items(props.block.options).map((option) => ({
      id: text(at(option, props.block.option.id)),
      title: text(at(option, props.block.option.title)),
      subtitle: text(at(option, props.block.option.subtitle)) || undefined,
    })),
  );
  const state = () => model?.state() ?? "superseded";
  const chosen = () => model?.chosen() ?? [];
  const readOnly = () => (model?.readOnly() ?? true) || sending();
  const titleId = `cloud-choice-${props.block.id}`;
  const submit = async () => {
    if (readOnly() || chosen().length === 0 || !props.choice?.submit) return;
    setSending(true);
    setFailed(false);
    const accepted = await props.choice.submit(props.block.id, chosen()).catch(() => false);
    setSending(false);
    if (!accepted) setFailed(true);
  };
  return (
    <section class="cloud-blocks__choice" data-state={state()} aria-labelledby={titleId}>
      <p class="cloud-blocks__question" id={titleId}>
        {props.block.title}
      </p>
      <Show when={props.block.description}>{(description) => <p class="cloud-blocks__hint">{description()}</p>}</Show>
      <Show when={model?.drawnBy === "list"}>
        <Switch>
          <Match when={props.block.mode === "one"}>
            <ChoiceList
              aria-label={props.block.title}
              value={chosen()[0] ?? null}
              disabled={readOnly()}
              options={options().map((option) => ({
                value: option.id,
                label: option.title,
                description: option.subtitle,
                disabled: readOnly() && !chosen().includes(option.id),
              }))}
              onValueChange={(value) => model?.toggle(value, true)}
            />
          </Match>
          <Match when={props.block.mode === "many"}>
            <div class="cloud-blocks__checks" role="group" aria-labelledby={titleId}>
              <For each={options()}>
                {(option) => (
                  <CheckboxCard
                    label={option.title}
                    description={option.subtitle}
                    value={chosen().includes(option.id)}
                    disabled={readOnly()}
                    onValueChange={(on) => model?.toggle(option.id, on)}
                  />
                )}
              </For>
            </div>
          </Match>
        </Switch>
      </Show>
      <div class="cloud-blocks__choice-foot">
        <Switch>
          <Match when={state() === "answered"}>
            <span class="cloud-blocks__choice-state" data-tone="done">
              <i class="ti ti-circle-check" aria-hidden="true" />
              {words().chosenByYou({ time: props.choice?.answeredAt })}
            </span>
          </Match>
          <Match when={state() === "superseded"}>
            <span class="cloud-blocks__choice-state">
              <i class="ti ti-history" aria-hidden="true" />
              {words().superseded}
            </span>
          </Match>
          <Match when={state() === "busy"}>
            <span class="cloud-blocks__choice-state">
              <i class="ti ti-clock" aria-hidden="true" />
              {words().busy}
            </span>
          </Match>
          <Match when={state() === "open"}>
            <span class="cloud-blocks__choice-state" role={failed() ? "alert" : undefined} data-tone={failed() ? "error" : undefined}>
              {failed() ? words().choiceFailed : words().chosenCount({ count: chosen().length })}
            </span>
          </Match>
        </Switch>
        <Show when={state() === "open" || state() === "busy"}>
          <Button
            variant="secondary"
            disabled={state() !== "open" || chosen().length === 0}
            loading={sending()}
            onClick={() => void submit()}
          >
            {props.block.submit}
          </Button>
        </Show>
      </div>
    </section>
  );
}

/**
 * Code a block loads after the first frame, once per page: `undefined` while it loads, `null` when it could not load
 * (Try again loads it again). The server's render and the first browser frame always show the waiting state.
 */
const onDemand = <T,>(importer: () => Promise<T>) => {
  let pending: Promise<T | undefined> | undefined;
  return () => {
    const [code, setCode] = createSignal<T | null>();
    let disposed = false;
    onCleanup(() => {
      disposed = true;
    });
    const load = () => {
      setCode(undefined);
      pending ??= importOnDemand(importer);
      void pending.then((loaded) => {
        if (loaded === undefined) pending = undefined;
        if (!disposed) setCode(() => loaded ?? null);
      });
    };
    onMount(load);
    return [code, load] as const;
  };
};
const useTableCode = onDemand(() => import("../descriptions/description-blocks"));
const useStatsCode = onDemand(() => import("../descriptions/description-stats"));

/**
 * Key figures stand flat side by side, without tiles (capability views, Gustav v12). Their formatting loads on demand. Until then each tile waits in its own place at its own size, the
 * tile's loading state, so the figures arrive without moving anything.
 */
function StatsLeaf(props: { spec: DescriptionObject }) {
  const [code, load] = useStatsCode();
  const tiles = () => (Array.isArray(props.spec.items) ? props.spec.items : []).filter(descriptionObject);
  return (
    <Show
      when={code()}
      fallback={
        <StatGrid columns={Math.min(6, Math.max(1, tiles().length)) as 1 | 2 | 3 | 4 | 5 | 6} surface="flat">
          <For each={tiles()}>
            {(item) => (
              <StatCell
                label={text(item.label)}
                icon={typeof item.icon === "string" ? item.icon : undefined}
                value={text(item.value)}
                sub={isObject(item.compare) ? undefined : text(item.note) || undefined}
                delta={isObject(item.delta) && typeof item.delta.value === "number" ? { value: item.delta.value } : undefined}
                compare={isObject(item.compare) ? { label: text(item.compare.label), value: text(item.compare.value) } : undefined}
                trend={(Array.isArray(item.trend) ? item.trend : []).filter((value): value is number => typeof value === "number")}
                status={code() === null ? "error" : "loading"}
                onRetry={code() === null ? load : undefined}
              />
            )}
          </For>
        </StatGrid>
      }
    >
      {(loaded) => {
        const Stats = loaded().StatsBlock;
        return <Stats spec={props.spec} state="ready" surface="flat" />;
      }}
    </Show>
  );
}

/**
 * Key figures stay flat, without a frame or a head (v12). In a chat answer Copy and Maximize stand at the end of their
 * row, quiet until pointed at or focused on a computer, always on touch; their room is always kept.
 */
function FiguresRow(props: { spec: DescriptionObject }) {
  const frame = useBlockFrame();
  const locale = useLocale();
  let row: HTMLDivElement | undefined;
  // What the reader sees: each figure's name and its shown value.
  const figures = () =>
    Array.from(row?.querySelectorAll(".k2b-stat-cell") ?? []).map((cell) => ({
      label: cell.querySelector(".k2b-stat-cell__label")?.textContent?.trim() ?? "",
      value: cell.querySelector(".k2b-stat-cell__value")?.textContent?.trim() ?? "",
    }));
  return (
    <Show when={frame} fallback={<StatsLeaf spec={props.spec} />}>
      <div ref={row} class="cloud-block-figures">
        <StatsLeaf spec={props.spec} />
        <BlockActions
          kind="figures"
          quiet
          name={blockWords(locale()).kindFigures}
          copy={() => figuresCopy(figures())}
          content={() => <FiguresRow spec={props.spec} />}
        />
      </div>
    </Show>
  );
}

/** Key figures as one framed strip, with Copy beside them in a chat answer as the tiles had. */
function FiguresPanel(props: { block: Leaf<"Stats">; locale: string }) {
  const frame = useBlockFrame();
  let strip: HTMLDivElement | undefined;
  // What the reader sees: each figure's name and its shown value.
  const figures = () =>
    Array.from(strip?.querySelectorAll(".cb-stat") ?? []).map((cell) => ({
      label: cell.querySelector(".l")?.textContent?.trim() ?? "",
      value: cell.querySelector(".v")?.textContent?.trim() ?? "",
    }));
  return (
    <div ref={strip} class="k2-ui cloud-block-figures">
      <StatsPanel block={props.block} locale={props.locale} />
      <Show when={frame}>
        <BlockActions
          kind="figures"
          quiet
          name={blockWords(props.locale).kindFigures}
          copy={() => figuresCopy(figures())}
          content={() => <FiguresPanel {...props} />}
        />
      </Show>
    </div>
  );
}

/**
 * A table: its search, sorting and grouping load on demand, as Gustav's tables do. Until then, and when the code cannot
 * load, the same frame holds the same room, with a hidden copy of every row, so the table arrives without moving
 * anything.
 */
function TableLeaf(props: { block: Leaf<"Table">; spec: DescriptionObject; locale: string }) {
  const words = () => blockWords(props.locale);
  // In a chat answer the head carries Copy and Maximize; a page outside a chat keeps its head as it was.
  const frame = useBlockFrame();
  const actions = () =>
    frame ? (
      <BlockActions
        kind="table"
        name={props.block.title}
        copy={(root) => {
          const shown = wholeTable(root);
          return tableCopy(shown.columns, shown.rows);
        }}
        download={(root) => {
          const shown = wholeTable(root);
          saveBlob(tableCsv(shown.columns, shown.rows), blockFileName(props.block.title, "csv"));
        }}
        content={() => <TableLeaf {...props} />}
      />
    ) : undefined;
  // A searchable table in a chat answer says under it what the search finds, and its search folds into a sign on a phone.
  const counted = () => frame !== undefined && props.block.search === true;
  const footer = (counts: { query: string; shown: number; total: number }) =>
    counts.query ? words().matches({ count: counts.shown }) : words().rowCount({ count: counts.total });
  const [code, load] = useTableCode();
  const height = () => (items(props.block.rows).length > 8 ? BLOCK_PANEL_HEIGHTS.md : 0);
  // The contract checked every row target: a path of the answering app, a Cloud open link, or https.
  const links = createMemo(() => ({
    hrefs: items(props.block.rows).map((row) => (props.block.rowHref ? text(at(row, props.block.rowHref)) || undefined : undefined)),
    header: words().link,
    label: words().open,
  }));
  const table = createMemo(() => descriptionTable(props.spec, links()));
  return (
    <Show
      when={code()}
      fallback={
        <DashboardFrame
          title={props.block.title}
          subtitle={props.block.subtitle}
          headingLevel={4}
          state={code() === null ? "error" : "loading"}
          onRetry={code() === null ? load : undefined}
          height={height() ? `${height()}px` : undefined}
          footer={counted() ? footer({ query: "", shown: 0, total: items(props.block.rows).length }) : undefined}
          class={counted() ? "cloud-table-frame" : undefined}
          tools={
            <>
              <Show when={props.block.search}>
                <Show when={counted()}>
                  <SearchToggle label={words().searchTable} disabled />
                </Show>
                <TextInput
                  class={counted() ? "cloud-table-search" : undefined}
                  type="search"
                  icon="ti ti-search"
                  aria-label={props.block.title}
                  placeholder={words().search}
                  value=""
                  disabled
                />
              </Show>
              {actions()}
            </>
          }
          reserve={
            <DataTable
              ariaLabel={props.block.title}
              surface="plain"
              rows={table().rows}
              columns={table().columns}
              renderCell={table().renderCell}
              footer={table().footer}
            />
          }
        />
      }
    >
      {(loaded) => {
        const Table = loaded().TableBlock;
        return (
          <Table
            spec={props.spec}
            state="ready"
            title={props.block.title}
            subtitle={props.block.subtitle}
            height={height()}
            headingLevel={4}
            empty={props.block.empty}
            rowLinks={links()}
            actions={actions()}
            {...(counted() ? { footer, compactSearch: true } : {})}
          />
        );
      }}
    </Show>
  );
}

const textLines = (value: string) =>
  Math.min(
    14,
    Math.max(
      3,
      value.split("\n").reduce((lines, line) => lines + Math.max(1, Math.ceil(line.length / 80)), 0),
    ),
  );

function DraftBlock(props: { block: Leaf<"Draft">; draft?: BlockDraftState }) {
  const value = (name: string, fallback: unknown) => props.draft?.values[name] ?? text(fallback);
  const editable = () => props.draft?.editable === true;
  return (
    <div class="cloud-blocks__draft" data-editable={editable() ? "" : undefined}>
      <For each={props.block.context ?? []}>
        {(row) => (
          <div class="cloud-blocks__context">
            <span class="cloud-blocks__context-label">{row.label}</span>
            <Show when={Array.isArray(row.value) ? row.value : undefined} fallback={<span>{text(row.value)}</span>}>
              {(people) => (
                <For each={people()}>
                  {(person) => (
                    <span>
                      <ReferenceChip kind="person" name={person.name ?? person.address ?? ""} />
                      <Show when={person.name && person.address}>{(address) => <span> {address()}</span>}</Show>
                    </span>
                  )}
                </For>
              )}
            </Show>
          </div>
        )}
      </For>
      <For each={props.block.fields}>
        {(field) => (
          <div class="cloud-blocks__field" data-field={field.name}>
            <TextInput
              label={field.label}
              value={
                field.type === "select"
                  ? (field.options?.find((option) => option.value === value(field.name, field.value))?.label ??
                    value(field.name, field.value))
                  : value(field.name, field.value)
              }
              multiline={field.type === "textarea"}
              // A draft shows its whole text where it fits: about one line per 80 characters, from 3 to 14 lines.
              lines={field.type === "textarea" ? textLines(value(field.name, field.value)) : undefined}
              readOnly={!editable() || field.type === "select" ? true : undefined}
              required={field.required}
              onValueChange={(next) => props.draft?.onChange(field.name, next)}
            />
          </div>
        )}
      </For>
    </div>
  );
}

const WIDTH_SPANS = { third: "2", half: "3", twoThirds: "4", full: "6" } as const;
const widthOf = (block: Block): string | undefined => ("width" in block && block.width ? WIDTH_SPANS[block.width] : undefined);

function Leaf(props: { block: Block; host: Host; locale: string; timeZone: string; choice?: BlockChoiceState; draft?: BlockDraftState }) {
  const words = () => blockWords(props.locale);
  const block = props.block;
  switch (block.kind) {
    case "Section":
      return (
        <section class="cloud-blocks__section" aria-label={block.title}>
          <h4 class="cloud-blocks__title">
            <Show when={block.icon}>{(icon) => <i class={icon()} aria-hidden="true" />}</Show>
            {block.title}
          </h4>
          <Show when={block.description}>{(description) => <p class="cloud-blocks__hint">{description()}</p>}</Show>
          <Blocks {...props} blocks={block.children} />
        </section>
      );
    case "Text":
      return block.format === "markdown" ? (
        <MarkdownView class="cloud-blocks__markdown" markdown={block.text} allowImages={false} headingScale="compact" />
      ) : (
        // Paragraphs part at a blank line and stand a little apart, as in the approved search preview; a single line
        // break stays in its paragraph.
        <div class="cloud-blocks__paragraphs">
          <For each={block.text.split(/\n\s*\n/)}>{(paragraph) => <p class="cloud-blocks__text">{paragraph}</p>}</For>
        </div>
      );
    case "Heading":
      return <h4 class="cloud-blocks__title">{block.text}</h4>;
    case "Notice":
      return <NoticeCard tone={block.tone} title={block.title} detail={block.text} />;
    case "Link":
      return (
        <a class="cloud-blocks__link" href={block.href} target={external(block.href) ? "_blank" : undefined} rel="noopener noreferrer">
          {block.label}
        </a>
      );
    case "Detail":
      return <DetailBlock block={block} host={props.host} locale={props.locale} />;
    case "Cards":
      return <CardsBlock block={block} locale={props.locale} />;
    case "Image":
      return <ImageBlock block={block} />;
    case "Choice":
      return <ChoiceBlock block={block} locale={props.locale} choice={props.choice} />;
    case "Draft":
      return <DraftBlock block={block} draft={props.draft} />;
    case "Stats":
      // The search preview draws its figures as one framed strip (cloud-dev/v2-global-search v9); a conversation and an
      // approval keep their flat row of figures, each with its sign (approved as "Kennzahlen flach", v12).
      return props.host === "preview" ? (
        <FiguresPanel block={block} locale={props.locale} />
      ) : (
        <FiguresRow spec={descriptionSpec(blockDescription(block, words(), props.timeZone))} />
      );
    case "Table":
      return <TableLeaf block={block} spec={descriptionSpec(blockDescription(block, words(), props.timeZone))} locale={props.locale} />;
    case "Explorer":
      // An explorer draws as Gustav's does: its charts load on demand, and its first frame already holds its size.
      return (
        <CloudExplorerView
          summary={{
            view: "explorer",
            title: block.title,
            ...(block.subtitle ? { subtitle: block.subtitle } : {}),
            rows: block.rows.length,
            columns: block.columns.length,
            views: block.views.map(({ id, label, kind }) => ({ id, label, kind })),
            step: block.controls?.step !== undefined,
            filter: block.controls?.filter !== undefined,
            compare: block.controls?.compare ?? false,
          }}
          input={block}
        />
      );
    case "Chart":
      // A chart draws as Gustav's charts do: its code loads on demand, and the server's drawing holds its place. Like a
      // table it stands in a frame, so the islands of one view match.
      return (
        <Show
          when={block.description}
          fallback={
            <DashboardFrame
              title={block.title}
              headingLevel={4}
              state="empty"
              empty={block.empty}
              height={`${blockChartHeight(block)}px`}
            />
          }
        >
          {(description) => (
            <DashboardFrame>
              <CloudChartBlock args={description()} completed />
            </DashboardFrame>
          )}
        </Show>
      );
    default:
      // Forms, buttons and actions belong to Code pages; the contract keeps them out of every other host.
      return null;
  }
}

/**
 * One level of blocks on a six-column grid: a block's width is its share of the row, a narrow host gives every block
 * the whole row. In an approval an image beside its details stands as one row, as the thumbnail of what changes.
 */
function Blocks(props: {
  blocks: readonly Block[];
  host: Host;
  locale: string;
  timeZone: string;
  choice?: BlockChoiceState;
  draft?: BlockDraftState;
}) {
  const groups = createMemo(() => {
    const result: Block[][] = [];
    props.blocks.forEach((block, index) => {
      const previous = props.blocks[index - 1];
      if (props.host === "review" && block.kind === "Detail" && previous?.kind === "Image") result.at(-1)!.push(block);
      else result.push([block]);
    });
    return result;
  });
  return (
    <div class="cloud-blocks" data-host={props.host}>
      <For each={groups()}>
        {(group) => (
          <div
            class="cloud-blocks__cell"
            data-span={widthOf(group[0]!)}
            data-kind={group[0]!.kind}
            data-media-row={group.length > 1 ? "" : undefined}
          >
            <For each={group}>
              {(block) => (
                <Leaf
                  block={block}
                  host={props.host}
                  locale={props.locale}
                  timeZone={props.timeZone}
                  choice={props.choice}
                  draft={props.draft}
                />
              )}
            </For>
          </div>
        )}
      </For>
    </div>
  );
}

/** The blocks of one view in reading order, without a hull of their own. */
export function BlockTree(props: BlockTreeProps): JSX.Element {
  const choice = useChoiceModel(
    () => props.blocks,
    () => props.choice,
  );
  return (
    <ChoiceContext.Provider value={choice}>
      <Blocks
        blocks={props.blocks}
        host={props.host}
        locale={props.locale}
        timeZone={props.timeZone}
        choice={props.choice}
        draft={props.draft}
      />
    </ChoiceContext.Provider>
  );
}
