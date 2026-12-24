import { dates } from "@k2b/stdlib";
import { Button, ButtonLink, Format, IconButton, Illustration, Kbd, Placeholder, ScrollArea } from "@k2b/ui";
import { For, Match, Show, Switch } from "solid-js";
import { Dynamic } from "solid-js/web";
import { SEARCH_APP_RESULT_LIMIT } from "../api/search/schemas";
import {
  type CloudResourceSearchProps,
  createResourceSearch,
  isLinkableCommand,
  itemKey,
  localTimeZone,
  MAX_QUERY_LENGTH,
  rowDate,
  validDate,
  zoneFor,
} from "./resource-search-state";

export type { CloudResourceSearchProps } from "./resource-search-state";

export default function CloudResourceSearch(props: CloudResourceSearchProps) {
  const {
    locale,
    t,
    id,
    input,
    setInput,
    tags,
    setTags,
    scope,
    setScope,
    scopeLabel,
    setCaret,
    setBrowsingTags,
    activeIndex,
    selectIndex,
    tagIndex,
    setTagIndex,
    selectedKey,
    mobileDetails,
    setMobileDetails,
    previewFailed,
    setPreviewFailed,
    refs,
    commandMode,
    commandFor,
    choosingTag,
    textQuery,
    canSearch,
    searchUrl,
    run,
    catalogApps,
    startRun,
    retryApp,
    shownCount,
    loadMore,
    current,
    waiting,
    pendingApps,
    failedApps,
    appName,
    moreApps,
    failureText,
    narrowedApp,
    catalog,
    quickTags,
    suggestions,
    items,
    itemsByKey,
    selectable,
    activeItem,
    selectedItem,
    previewItem,
    showList,
    searching,
    showResults,
    unknownTags,
    noMatches,
    stillSearching,
    focusInput,
    addTag,
    leaveTags,
    onInput,
    chooseItem,
    openNewTab,
    handleKeyDown,
    updateCaret,
    isApp,
    preview,
    blockTree,
    previewView,
    previewForm,
    previewNote,
    previewMetadata,
  } = createResourceSearch(props);
  let backRef: HTMLButtonElement | undefined;

  return (
    <div
      role="group"
      aria-label={props.title ?? t().searchCloudResources}
      class="cloud-resource-search"
      classList={{ "has-results": searching(), "is-picker": props.selectionMode, "shows-details": mobileDetails() && showResults() }}
      onKeyDown={(event) => {
        if (event.target === refs.input) return;
        if (event.key === "Escape") handleKeyDown(event);
        else if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && props.onOpenInNewTab && !props.selectionMode) {
          handleKeyDown(event);
        }
      }}
    >
      <Show when={props.selectionMode}>
        <div class="cloud-resource-search__title">{props.title ?? t().chooseResource}</div>
      </Show>
      <Show when={props.maximize}>
        {(maximize) => (
          <IconButton
            class="cloud-resource-search__maximize"
            label={maximize().on ? t().restore : t().maximize}
            aria-pressed={maximize().on}
            onClick={() => maximize().toggle()}
          >
            <i class={maximize().on ? "ti ti-arrows-diagonal-minimize-2" : "ti ti-arrows-diagonal"} aria-hidden="true" />
          </IconButton>
        )}
      </Show>
      <IconButton class="cloud-resource-search__close" label={t().close} onClick={props.onClose}>
        <i class="ti ti-x" aria-hidden="true" />
      </IconButton>
      <label class="cloud-resource-search__input">
        <Show
          when={commandMode() ? props.commandsLoading : canSearch() && waiting() && !choosingTag()}
          fallback={<i class="ti ti-search" aria-hidden="true" />}
        >
          <i class="ti ti-loader-2 animate-spin" role="status" aria-label={t().loading} />
        </Show>
        <div class="cloud-resource-search__field">
          <Show when={scope()}>
            {(context) => (
              <button
                type="button"
                class="cloud-resource-search__tag max-w-full"
                title={scopeLabel()}
                onClick={() => {
                  setScope(undefined);
                  setTags([]);
                  focusInput();
                }}
                aria-label={t().removeScope({ app: scopeLabel() ?? context().label })}
              >
                <Show when={context().icon}>{(icon) => <i class={`${icon()} shrink-0`} aria-hidden="true" />}</Show>
                <span class="min-w-0 truncate">{scopeLabel()}</span> <i class="ti ti-x shrink-0" aria-hidden="true" />
              </button>
            )}
          </Show>
          <For each={tags()}>
            {(tag) => (
              <button
                type="button"
                class="cloud-resource-search__tag"
                classList={{ "is-unknown": unknownTags().includes(tag) }}
                onClick={() => {
                  setTags((prev) => prev.filter((value) => value !== tag));
                  focusInput();
                }}
                aria-label={t().removeTag({ tag })}
              >
                #{tag}
                <i class="ti ti-x" aria-hidden="true" />
              </button>
            )}
          </For>
          <input
            ref={(element) => (refs.input = element)}
            id={`${id}-input`}
            type="text"
            role="combobox"
            aria-autocomplete="list"
            aria-label={t().searchCloudResources}
            aria-controls={`${id}-options`}
            aria-expanded={choosingTag() ? suggestions().length > 0 : showList()}
            aria-activedescendant={
              choosingTag()
                ? suggestions().length
                  ? `${id}-tag-${tagIndex()}`
                  : undefined
                : showList() && activeIndex() >= 0
                  ? `${id}-result-${activeIndex()}`
                  : undefined
            }
            value={input()}
            onInput={onInput}
            onClick={updateCaret}
            onSelect={updateCaret}
            onKeyUp={updateCaret}
            onKeyDown={handleKeyDown}
            placeholder={
              commandMode()
                ? t().commandPlaceholder
                : tags().length
                  ? ""
                  : (props.placeholder ??
                    (props.selectionMode ? t().pickerPlaceholder : scope() ? t().scopedSearchPlaceholder : t().searchPlaceholder))
            }
            autocomplete="off"
            autocapitalize="off"
            spellcheck={false}
            maxLength={MAX_QUERY_LENGTH}
          />
        </div>
      </label>
      <ScrollArea
        ref={(element) => (refs.body = element)}
        class="cloud-resource-search__body"
        aria-busy={canSearch() && !choosingTag() && (waiting() || pendingApps().length > 0)}
      >
        <Show
          when={choosingTag()}
          fallback={
            <>
              <Show when={props.navigationError}>
                {(message) => (
                  <p role="alert" class="cloud-resource-search__hint">
                    {message()}
                  </p>
                )}
              </Show>
              <Show when={!canSearch() && !commandMode()}>
                <div class="cloud-resource-search__idle">
                  <p>{props.selectionMode ? t().pickerHint : props.searchResources === false ? t().navigationHint : t().startHint}</p>
                  <div class="cloud-resource-search__quick" aria-busy={!catalogApps() && !run().failed}>
                    <Show
                      when={catalogApps() || run().failed}
                      fallback={<For each={[0, 1, 2]}>{() => <span class="cloud-resource-search__tag-skeleton" aria-hidden="true" />}</For>}
                    >
                      <For each={quickTags()}>
                        {(tag) => (
                          <Button variant="subtle" size="sm" onClick={() => addTag(tag.tag)}>
                            #{tag.tag}
                          </Button>
                        )}
                      </For>
                    </Show>
                    <Show when={!catalogApps() || catalog().length > 0}>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          setBrowsingTags(true);
                          focusInput();
                        }}
                      >
                        {t().allTags}
                      </Button>
                    </Show>
                    <Show when={props.onCommand && !props.selectionMode}>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          setInput(">");
                          setCaret(1);
                          focusInput();
                        }}
                      >
                        {t().actions}
                      </Button>
                    </Show>
                  </div>
                </div>
              </Show>
              <Show when={commandMode()}>
                <p class="cloud-resource-search__hint">{t().commandHint}</p>
              </Show>
              <Show when={props.commandsError && commandMode()}>
                <p role="status" class="cloud-resource-search__hint">
                  {t().commandFailed}
                </p>
              </Show>
              <Show when={searching()}>
                <div class="cloud-resource-search__count">{items().length > 0 ? t().resultCount({ count: items().length }) : "\u00a0"}</div>
              </Show>
              <Show when={showList()}>
                <section id={`${id}-options`} role="listbox" aria-label={t().searchCloudResources} class="cloud-resource-search__results">
                  {/* Keyed by result, not object: commands become new objects whenever results stream in, and a row
                      replaced between press and release would swallow the click. */}
                  <For each={items().map(itemKey)}>
                    {(key, index) => {
                      const first = itemsByKey().get(key)!;
                      const item = () => itemsByKey().get(key) ?? first;
                      return (
                        <>
                          <Show
                            when={
                              index() === 0 || items()[index() - 1]?.appId !== item().appId || items()[index() - 1]?.group !== item().group
                            }
                          >
                            <div class="cloud-resource-search__group" role="presentation">
                              {item().group ?? item().appName}
                            </div>
                          </Show>
                          <button
                            type="button"
                            id={`${id}-result-${index()}`}
                            data-result-index={index()}
                            role="option"
                            aria-selected={props.selectionMode ? selectedKey() === itemKey(item()) : activeIndex() === index()}
                            aria-disabled={!selectable(item())}
                            class="cloud-resource-search__result"
                            classList={{
                              "is-active": activeIndex() === index(),
                              "is-selected": props.selectionMode && selectedKey() === itemKey(item()),
                            }}
                            onFocus={() => selectIndex(index())}
                            onMouseEnter={() => {
                              if (!props.selectionMode) selectIndex(index());
                            }}
                            onClick={(event) => {
                              if ((event.metaKey || event.ctrlKey) && props.onOpenInNewTab && !props.selectionMode) {
                                if (selectable(item())) openNewTab(item());
                              } else chooseItem(item());
                            }}
                          >
                            <i class={item().icon ?? item().appIcon} aria-hidden="true" />
                            <span class="cloud-resource-search__result-copy">
                              <span>{item().title}</span>
                              <small>{isApp(item()) ? t().app : (item().context ?? item().preview ?? item().appName)}</small>
                            </span>
                            <Show when={rowDate(item())}>
                              {(entry) => (
                                <time class="cloud-resource-search__result-date" datetime={entry().value}>
                                  {entry().format === "date"
                                    ? dates.formatDate(entry().value, { locale: locale(), timeZone: zoneFor(entry()) })
                                    : dates.formatDateRelative(entry().value, { locale: locale(), timeZone: localTimeZone() })}
                                </time>
                              )}
                            </Show>
                            <Show when={commandFor(item())?.shortcut}>{(shortcut) => <Kbd keys={shortcut()} />}</Show>
                            <Show when={props.selectionMode && selectedKey() === itemKey(item())}>
                              <i class="ti ti-check" aria-hidden="true" />
                            </Show>
                          </button>
                        </>
                      );
                    }}
                  </For>
                </section>
              </Show>
              <Show when={canSearch() && !commandMode() && moreApps().length > 0}>
                <div class="cloud-resource-search__more">
                  <For each={moreApps()}>
                    {(appId) => (
                      <p>
                        <Show
                          when={shownCount(appId) < SEARCH_APP_RESULT_LIMIT}
                          fallback={t().refineForMore({ app: appName(appId), count: shownCount(appId) })}
                        >
                          <Button variant="link" size="xs" onClick={() => loadMore(appId)}>
                            {t().loadMore({ app: appName(appId) })}
                            <i class="ti ti-chevron-down" aria-hidden="true" />
                          </Button>
                        </Show>
                      </p>
                    )}
                  </For>
                </div>
              </Show>
              <Show when={canSearch() && !commandMode() && (pendingApps().length > 0 || failedApps().length > 0)}>
                <div class="cloud-resource-search__status">
                  <Show when={pendingApps().length > 0}>
                    <p>
                      <i class="ti ti-loader-2 motion-safe:animate-spin motion-reduce:animate-none" aria-hidden="true" />
                      {stillSearching()}
                    </p>
                  </Show>
                  <For each={failedApps()}>
                    {(failure) => (
                      <p>
                        {failureText(failure)}
                        <span aria-hidden="true">·</span>
                        <Button variant="text" size="xs" onClick={() => retryApp(failure.appId)}>
                          {t().retry}
                        </Button>
                      </p>
                    )}
                  </For>
                </div>
              </Show>
              {/* Below the rows, so pages and actions already on screen stay where they are. */}
              <Show when={current() && run().failed}>
                <div class="cloud-resource-search__hint" role="status">
                  {t().searchFailed}{" "}
                  <Button variant="text" size="xs" onClick={() => startRun(searchUrl())}>
                    {t().retry}
                  </Button>
                </div>
              </Show>
              <Show when={noMatches()}>
                <p class="cloud-resource-search__hint" role="status">
                  {unknownTags().length
                    ? t().unsupportedTags
                    : !commandMode() && narrowedApp()
                      ? t().appNoMatches({ app: appName(narrowedApp()!), query: textQuery() })
                      : t().noMatches}
                </p>
              </Show>
            </>
          }
        >
          <div class="cloud-resource-search__tag-heading">
            <span>{t().tagSuggestions}</span>
            <Button variant="text" size="xs" onClick={leaveTags}>
              {t().backToSearch}
            </Button>
          </div>
          <Show
            when={suggestions().length > 0}
            fallback={
              <Show
                when={run().failed}
                fallback={<p class="cloud-resource-search__hint">{catalogApps() ? t().noTags : t().loadingTags}</p>}
              >
                <div class="cloud-resource-search__hint" role="status">
                  {t().searchFailed}{" "}
                  <Button variant="text" size="xs" onClick={() => startRun(searchUrl())}>
                    {t().retry}
                  </Button>
                </div>
              </Show>
            }
          >
            <div role="listbox" id={`${id}-options`} aria-label={t().tagSuggestions} class="cloud-resource-search__tags">
              <For each={suggestions()}>
                {(tag, index) => (
                  <button
                    type="button"
                    role="option"
                    id={`${id}-tag-${index()}`}
                    data-tag-index={index()}
                    aria-selected={tagIndex() === index()}
                    class="cloud-resource-search__tag-option"
                    classList={{ "is-active": tagIndex() === index() }}
                    onFocus={() => setTagIndex(index())}
                    onMouseEnter={() => setTagIndex(index())}
                    onClick={() => addTag(tag.tag)}
                  >
                    <i class={tag.appIcon} aria-hidden="true" />
                    <span>
                      <strong>{tag.title}</strong>
                      <small>{tag.description}</small>
                    </span>
                    <code>#{tag.tag}</code>
                  </button>
                )}
              </For>
            </div>
          </Show>
        </Show>
      </ScrollArea>
      <Show when={searching() || (choosingTag() && suggestions().length > 0)}>
        <footer class="cloud-resource-search__footer">
          <Show when={searching()}>
            <Button
              class="cloud-resource-search__details"
              disabled={!previewItem()}
              variant="text"
              size="xs"
              onClick={() => {
                setMobileDetails(true);
                queueMicrotask(() => backRef?.focus());
              }}
            >
              {t().details}
            </Button>
          </Show>
          <Show
            when={props.selectionMode && !choosingTag()}
            fallback={
              <div class="cloud-resource-search__keys">
                <span>↑ ↓ {t().navigate}</span>
                <span>↵ {choosingTag() ? t().select : t().open}</span>
                <Show
                  when={
                    props.onOpenInNewTab &&
                    !props.selectionMode &&
                    !choosingTag() &&
                    (!activeItem() || !commandFor(activeItem()!) || isLinkableCommand(commandFor(activeItem()!)!))
                  }
                >
                  <span>
                    <Kbd keys="mod+enter" /> {t().newTab}
                  </span>
                </Show>
              </div>
            }
          >
            <span class="cloud-resource-search__selection">{selectedItem()?.title ?? t().chooseFirst}</span>
            <Button
              size="sm"
              disabled={!selectedItem() || !selectable(selectedItem()!)}
              onClick={() => {
                const item = selectedItem();
                if (item && selectable(item)) props.onSelect(item);
              }}
            >
              {t().add}
            </Button>
          </Show>
        </footer>
      </Show>
      {/* The pane keeps its place from the first keystroke, so arriving results never pop it in. */}
      <Show when={searching() && !(showResults() && previewItem())}>
        <div class="cloud-resource-search__preview is-empty">
          <Show when={showList()}>
            <Placeholder variant="panel" illustration={<Illustration name="preview" />} description={t().detailsHint} />
          </Show>
        </div>
      </Show>
      <Show when={showResults() && previewItem()}>
        {(item) => (
          <ScrollArea class="cloud-resource-search__preview">
            <Button
              ref={backRef}
              variant="text"
              size="xs"
              class="cloud-resource-search__back"
              onClick={() => {
                setMobileDetails(false);
                focusInput();
              }}
            >
              <i class="ti ti-arrow-left" aria-hidden="true" /> {t().back}
            </Button>
            <div class="cloud-resource-search__preview-app">
              <i class={item().icon ?? item().appIcon} aria-hidden="true" />
              {item().appName}
            </div>
            <h2>{item().title}</h2>
            <Switch>
              <Match when={preview().state === "loading" || (previewView() && !blockTree())}>
                {/* The reader answers within a moment; its room is held so the column does not jump. */}
                <div class="cloud-resource-search__preview-loading" aria-busy="true" />
              </Match>
              <Match when={previewView() && blockTree()}>
                {(tree) => (
                  <>
                    <Show when={previewNote()}>
                      {(note) => (
                        <p class="cloud-blocks__form-note" role="status">
                          <i class="ti ti-circle-check" aria-hidden="true" />
                          {note()}
                        </p>
                      )}
                    </Show>
                    <Dynamic
                      component={tree()}
                      blocks={previewView()!.blocks}
                      host="preview"
                      locale={locale()}
                      timeZone={localTimeZone()}
                      form={previewForm()}
                    />
                  </>
                )}
              </Match>
              <Match when={true}>
                <Show when={item().previewUrl?.startsWith("/") && !previewFailed()}>
                  <img class="cloud-resource-search__image" src={item().previewUrl} alt="" onError={() => setPreviewFailed(true)} />
                </Show>
                <Show when={previewMetadata().length > 0}>
                  <dl>
                    <For each={previewMetadata()}>
                      {(entry) => (
                        <>
                          <dt>{entry.label}</dt>
                          <dd>
                            <Show when={entry.format && validDate(entry.value)} fallback={entry.value}>
                              <Show
                                when={entry.format === "date-time"}
                                fallback={<Format.Date value={entry.value} timeZone={zoneFor(entry)} />}
                              >
                                <Format.DateTime value={entry.value} timeZone={zoneFor(entry)} />
                              </Show>
                            </Show>
                          </dd>
                        </>
                      )}
                    </For>
                  </dl>
                </Show>
                <Show when={item().preview}>
                  <p>{item().preview}</p>
                </Show>
              </Match>
            </Switch>
            <div class="cloud-resource-search__preview-open">
              <ButtonLink href={item().href} variant="secondary" size="sm">
                {t().openInApp({ app: item().appName })}
                <i class="ti ti-corner-down-left" aria-hidden="true" />
              </ButtonLink>
            </div>
          </ScrollArea>
        )}
      </Show>
    </div>
  );
}
