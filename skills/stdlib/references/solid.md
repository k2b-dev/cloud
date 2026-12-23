# SolidJS utilities

Import from `@k2b/stdlib/solid`. Create reactive primitives once inside their
owning component. Keep browser-only setup in `onMount`. Read reactive inputs in
their owner and pass stable accessors to later callbacks. Durations are milliseconds.
`Accessor` and `JSX` come from Solid. Store types come from `solid-js/store`.

## Queries

`query.create` and `query.createInfinite` require a reactive owner.
Read server data through their accessors. Avoid a second mutable copy.
Forward `abortSignal` to the transport. Keep the source with the result so
a stale response cannot appear under a different selection.

```text
query.create: <TSource, TData, TInvalidation = void>(options: QueryOptions<TSource, TData, TInvalidation>) => QueryResult<TData, TInvalidation>
query.createInfinite: <TSource, TPage, TCursor, TInvalidation = void>(options: InfiniteQueryOptions<TSource, TPage, TCursor, TInvalidation>) => InfiniteQueryResult<TPage, TInvalidation>
```

```ts
import { query } from "@k2b/stdlib/solid";

type Rows = { source: string; items: string[] };

function useRows(
  source: () => string,
  initial: Rows,
  read: (key: string, signal: AbortSignal) => Promise<Rows>,
) {
  return query.create({
    source,
    initial: { source: initial.source, data: initial },
    load: (key, { abortSignal }) => read(key, abortSignal),
  });
}
```

- A matching snapshot suppresses the initial request. Comparison defaults to
  `Object.is`. Use stable sources or `isSameSource`. `enabled` defaults to true.
  Preserve a failed SSR read separately and gate the first request until retry.
  Use the same gate for data needed only on interaction.
- `loading` indicates a read without data. `refreshing` keeps previous data.
  Surface `error()` even with rows. Preserve useful rows during retry.
  `refresh()` resolves even on load failure. Check `error()`.
  `invalidate` queues a read and rejects on failure. Handle its promise.
  Paused reads can wait for reactivation. Avoid awaiting a paused dialog's read.
- Source changes, explicit abort and disposal can reject invalidations with
  `AbortError`. After disposal `refresh` resolves and `invalidate` rejects.
  On persisted `pageshow` an enabled active read restarts. A pending load of
  another page is cancelled. Subscription cleanup belongs to the owner.
- Each query has owner-local state without cross-owner deduplication. Loads and
  subscriptions begin on client mount. Invalidations coalesce, but each promise requires
  a successful read started after that invalidation. An invalidation during a read
  requires a follow-up read. Await coverage before acknowledging an event cursor. A
  reactive consumer error reaches Solid without undoing a committed read.
- Infinite queries start with cursor undefined. `initial.pages: []` supplies
  no snapshot. For a loaded empty result supply one empty page.
  Null or undefined ends paging. Each cursor must advance. Repeating the
  requested cursor by `Object.is` fails the read and keeps the previous pages.
  Gate automatic paging on `hasMore()`, idle state and no error. Check `error()`
  after `loadMore()` and offer explicit retry.
- A refresh normally rebuilds the loaded pages. For stable keyset cursors,
  `keepPages` can retain later pages after refreshing the first and possibly
  one more to bridge a changed boundary. Return only held pages to keep.
  Remove duplicates and return null if continuity is uncertain. Retained
  records can be stale. Avoid this option for offset pagination.
- Concurrent `loadMore()` calls share one request. In `keepPages(fresh, held, joined)`,
  `held` excludes the previous first page. `joined` means the last fresh cursor equals
  the previous first page's cursor under `Object.is`. Otherwise verify continuity using
  stable sort keys before retaining pages. Returning `null` discards held pages and
  continues from the fresh cursor.

`QueryCauseType` is local.

```text
type QueryCauseType = "source" | "refresh" | "invalidate";
type QueryCause<TInvalidation> = {
  type: QueryCauseType;
  invalidations: readonly TInvalidation[];
};
type QueryLoadContext<TInvalidation> = {
  abortSignal: AbortSignal;
  cause: QueryCause<TInvalidation>;
};
type QueryInvalidate<TInvalidation> = [TInvalidation] extends [void]
  ? (meta?: TInvalidation) => Promise<void>
  : (meta: TInvalidation) => Promise<void>;
type QuerySubscription<TInvalidation> = (controls: { invalidate: QueryInvalidate<TInvalidation> }) => void | (() => void);
type QueryInitial<TSource, TData> = {
  source: TSource;
  data: TData;
};
type QueryOptions<TSource, TData, TInvalidation = void> = {
  source: Accessor<TSource>;
  load: (source: TSource, context: QueryLoadContext<TInvalidation>) => Promise<TData>;
  initial?: QueryInitial<TSource, TData>;
  enabled?: Accessor<boolean>;
  isSameSource?: (left: TSource, right: TSource) => boolean;
  subscribe?: QuerySubscription<TInvalidation>;
};
type QueryResult<TData, TInvalidation = void> = {
  data: Accessor<TData | undefined>;
  error: Accessor<Error | null>;
  loading: Accessor<boolean>;
  refreshing: Accessor<boolean>;
  stale: Accessor<boolean>;
  refresh: () => Promise<void>;
  invalidate: QueryInvalidate<TInvalidation>;
  abort: () => void;
};
type InfiniteQueryCause<TInvalidation> = QueryCause<TInvalidation> | { type: "load-more"; invalidations: readonly [] };
type InfiniteQueryLoadContext<TCursor, TInvalidation> = {
  cursor: TCursor | undefined;
  abortSignal: AbortSignal;
  cause: InfiniteQueryCause<TInvalidation>;
};
type InfiniteQueryInitial<TSource, TPage> = {
  source: TSource;
  pages: readonly TPage[];
};
type InfiniteQueryOptions<TSource, TPage, TCursor, TInvalidation = void> = {
  source: Accessor<TSource>;
  loadPage: (source: TSource, context: InfiniteQueryLoadContext<TCursor, TInvalidation>) => Promise<TPage>;
  getNextCursor: (page: TPage) => TCursor | null | undefined;
  initial?: InfiniteQueryInitial<TSource, TPage>;
  enabled?: Accessor<boolean>;
  isSameSource?: (left: TSource, right: TSource) => boolean;
  subscribe?: QuerySubscription<TInvalidation>;
  keepPages?: (fresh: readonly TPage[], held: readonly TPage[], joined: boolean) => readonly TPage[] | null;
};
type InfiniteQueryResult<TPage, TInvalidation = void> = {
  pages: Accessor<readonly TPage[]>;
  error: Accessor<Error | null>;
  loading: Accessor<boolean>;
  refreshing: Accessor<boolean>;
  loadingMore: Accessor<boolean>;
  stale: Accessor<boolean>;
  hasMore: Accessor<boolean>;
  loadMore: () => Promise<void>;
  refresh: () => Promise<void>;
  invalidate: QueryInvalidate<TInvalidation>;
  abort: () => void;
};
```

## Mutations

Create one controller per independent action. Create `mutation.keyed` once in
the list and look up a stable key in each row. This keeps running work across
row remounts. Unused keys can be released once idle.

```text
mutation.create: <T, V, C = unknown>(options: MutationOptions<T, V, C>) => MutationResult<T, V, C>
mutation.keyed: <K, T, V, C = unknown>(options: (key: K) => MutationOptions<T, V, C>) => ((key: K) => MutationResult<T, V, C>)
```

- Check the response in `mutation`. Throw a safe error on refusal and forward
  `ctx.abortSignal`. `onBefore` can return a context or a promise. Completion
  hooks return void. A throwing hook or reactive reader can reject the call.
  Await the outcome and check for `"success"`. Report a failed refresh separately from a saved write.
- `status()` starts idle. `pending` covers `onBefore` and `loading` the mutation.
  Data starts at `initialData` or null. `settledAt()` starts null and advances
  monotonically in milliseconds using `now` (default `Date.now`).
  `concurrency` defaults to `"drop"` while busy. With `"replace"` an older call
  can finish as `"superseded"`. Its underlying work can still run.
- A dropped call runs no hooks, including `onFinally`. Release a busy flag set before
  `mutate()` in the caller's `finally`. Use separate keyed mutations for independent
  rows. `onSuccess` runs after success is committed. If it throws, the promise rejects
  while `status()` remains `"success"` and `onError` does not run. Reconcile before
  repeating the write.
- `cancel()` in `onBefore` resolves `"aborted"` and runs only `onFinally(undefined)`.
  Explicit `abort()` frees the slot immediately, even when the underlying work ignores
  its signal. A mutation throwing `AbortError` routes to `onAbort`.
- In `onBefore` use `cancel()` to stop and check `signal` after waiting.
  `retry()` reuses the last runnable variables and context and skips `onBefore`.
  With no runnable call it resolves `"dropped"`. Capture `failure()` or the
  `onError` run for the specific failure. Its retry repeats `onBefore` if that
  hook failed. Variables are held by reference. Pass an immutable confirmed
  intent. For a form save, read and validate the current draft on each attempt.
  Retry only when repeating the operation is safe.
- `abortOnCleanup` defaults to false. Set it for work owned solely by the component.
  Disposal then aborts work, suppresses later updates and drops new calls.
  `onFinally` still runs. Restoring a page from the back-forward cache aborts
  in-flight mutations. Reconcile uncertain server outcomes before repeating them.

```ts
import { mutation } from "@k2b/stdlib/solid";

function useRemovals(remove: (id: string, signal: AbortSignal) => Promise<void>) {
  return mutation.keyed((id: string) => ({
    mutation: (_: void, { abortSignal }) => remove(id, abortSignal),
  }));
}
```

```text
type MutationStatus = "idle" | "pending" | "loading" | "success" | "error" | "aborted";
type MutationConcurrency = "drop" | "replace";
type MutationOutcome = "success" | "error" | "aborted" | "dropped" | "superseded";
type MutationRun = {
  retry: () => Promise<MutationOutcome>;
};
type MutationResult<T, V, C = unknown> = {
  data: Accessor<T | null>;
  error: Accessor<Error | null>;
  failure: Accessor<MutationRun | null>;
  loading: Accessor<boolean>;
  status: Accessor<MutationStatus>;
  settledAt: Accessor<number | null>;
  mutate: (vars: V) => Promise<MutationOutcome>;
  abort: () => void;
  retry: () => Promise<MutationOutcome>;
};
type MutationOptions<T, V, C = unknown> = {
  initialData?: T;
  concurrency?: MutationConcurrency;
  now?: () => number;
  abortOnCleanup?: boolean;
  mutation: (vars: V, ctx: C & { abortSignal: AbortSignal }) => Promise<T>;
  onBefore?: (vars: V, control: { cancel: () => never; signal: AbortSignal }) => C | Promise<C>;
  onSuccess?: (data: T, ctx?: C & { abortSignal: AbortSignal }) => void;
  onError?: (error: Error, ctx: (C & { abortSignal: AbortSignal }) | undefined, run: MutationRun) => void;
  onAbort?: (ctx?: C & { abortSignal: AbortSignal }) => void;
  onFinally?: (ctx?: C & { abortSignal: AbortSignal }) => void;
};
```

## Optimistic changes

Use reversible field patches over server snapshots. Render with `apply` or `item`.
The latest change owns each field. Failures roll back the affected values and
call `onError`. Offer the captured retry. Successful values remain until confirmed
by a snapshot or revision, with `ttlMs` defaulting to 30000. Comparison defaults
to structural equality and the clock to `Date.now`.

Actions for one key run in submission order. A successful action can replace patched
fields with server values. Before settlement, `cancel()` removes that change and aborts
its signal without calling `onError`. After settlement it has no effect.

```text
optimistic.create: <T extends object>(options: OptimisticOptions<T>) => Optimistic<T>
```

```text
type OptimisticOutcome = "saved" | "failed" | "cancelled";
type OptimisticChange = {
  readonly done: Promise<OptimisticOutcome>;
  cancel: () => void;
};
type OptimisticFailure<T> = {
  key: string;
  patch: Partial<T>;
  retry: () => OptimisticChange;
};
type OptimisticOptions<T> = {
  key: (item: T) => string;
  onError: (error: Error, failure: OptimisticFailure<T>) => void;
  revision?: (item: Partial<T>) => number | undefined;
  ttlMs?: number;
  now?: () => number;
  equals?: (snapshot: unknown, change: unknown) => boolean;
};
type Optimistic<T> = {
  change: (key: string, patch: Partial<T>, action: (signal: AbortSignal) => Promise<Partial<T> | void>) => OptimisticChange;
  apply: (items: readonly T[]) => T[];
  item: (item: T) => T;
  pending: (key: string) => boolean;
};
```

## Timers and clipboard

`trigger` cancels a pending debounce and runs with the arguments supplied now.
Omit the interval options object to start and execute immediately.
When passing an object, set both flags explicitly. Missing flags are falsy.
For countdowns, compare the clock with an absolute deadline on every tick.

```text
clipboard.create: (timeout?: number) => { copy: (text: string) => Promise<void>; wasCopied: Accessor<boolean> }
clipboard.createWriter: <T>(options: ClipboardWriterOptions<T>) => ClipboardWriter<T>
timed.debounce: <T extends (...args: any[]) => any>(callback: T, delay: number) => { debouncedFn: (...args: Parameters<T>) => void; trigger: (...args: Parameters<T>) => void; cancel: () => void; isPending: () => boolean }
timed.interval: (callback: () => void, delay: number, options?: { autoStart?: boolean; executeImmediately?: boolean }) => { start: () => void; stop: () => void; execute: () => void; isRunning: () => boolean }
```

Both clipboard timers default to 2000 ms. `create` logs write failures.
For visible errors use `createWriter`. Its `copy` returns false on write failure.
Only the latest call updates feedback.

```text
type ClipboardWriterOptions<T> = {
  write: (value: T) => Promise<void>;
  copiedFor?: number;
};
type ClipboardWriter<T> = {
  copy: (value: T) => Promise<boolean>;
  wasCopied: Accessor<boolean>;
  error: Accessor<Error | null>;
};
```

## Hotkeys and events

Use combinations like `"mod+s"`. Duplicates are ignored. Text inputs skip
shortcuts unless `inInput: true` or Ctrl, Meta or Alt is held. Dispose manually
outside a Solid owner. `HotkeyConfig` is local.

```text
a11y.clickOrEnter: (fn: (e: MouseEvent | KeyboardEvent) => void) => { onClick: JSX.EventHandler<HTMLElement, MouseEvent>; onKeyDown: JSX.EventHandler<HTMLElement, KeyboardEvent> }
clickOutside.create: (callback: () => void) => ((el: HTMLElement) => void)
dropzone.create: (options: DropzoneOptions) => { isDragging: () => boolean; invalidDrag: Accessor<boolean>; handlers: DropzoneHandlers }
hotkeys.create: (config?: HotkeyConfig) => { entries: Accessor<RegisteredHotkeyMeta[]>; dispose: () => void }
hotkeys.entries: () => RegisteredHotkeyMeta[]
```

```text
type PrettyKeyPart = {
  key: string;
  ariaLabel: string;
};
type HotkeyDefinition = {
  label: string;
  run: () => void | Promise<void>;
  desc?: string;
  inInput?: true;
};
type HotkeyMap = Record<string, HotkeyDefinition>;
type RegisteredHotkeyMeta = {
  keys: string;
  keysPretty: PrettyKeyPart[];
  label: string;
  desc?: string;
};
type HotkeyConfig = HotkeyMap | (() => HotkeyMap | Promise<HotkeyMap>);
```

```text
type DropzoneOptions = {
  onDrop?: (files: File[]) => void;
  accept?: string;
};
type DropzoneHandlers = {
  onDragEnter: JSX.EventHandler<HTMLElement, DragEvent>;
  onDragLeave: JSX.EventHandler<HTMLElement, DragEvent>;
  onDragOver: JSX.EventHandler<HTMLElement, DragEvent>;
  onDrop: JSX.EventHandler<HTMLElement, DragEvent>;
};
```

`clickOutside.create` returns a ref for an element and listens for document
`mousedown`. Spread `dropzone.create({}).handlers` onto the target. An accept
filter passes only matching files. The named `clickOrEnter` aliases
`a11y.clickOrEnter`. It stops propagation and handles Enter and Space.
Prefer native buttons. Guard text composition with `isComposingKey` from
`@k2b/stdlib/browser` before acting on Enter.

## Drag and drop

Attach the returned `draggable` and `droppable` directives with accessors.
Use stable unique IDs. Defaults are 6 px activation distance and 120 ms touch
delay. Both require nonnegative finite numbers. Keyboard and focus support
are on by default. Space or Enter starts and drops, arrows move and Escape cancels.
Check `over` and `intent` before committing.

```text
dnd.create: <TDragMeta, TDropMeta, TIntent>(options?: DndCreateOptions<TDragMeta, TDropMeta, TIntent>) => DndController<TDragMeta, TDropMeta, TIntent>
```

```text
type DndId = string;
type DndPointer = {
  x: number;
  y: number;
};
type DndDraggableConfig<TDragMeta> = {
  id: DndId;
  meta: TDragMeta;
  disabled?: boolean;
  focusable?: boolean;
  keyboard?: boolean;
  handleSelector?: string;
  touchAction?: string;
};
type DndDroppableConfig<TDropMeta> = {
  id: DndId;
  meta: TDropMeta;
  disabled?: boolean;
};
type DndDraggableSnapshot<TDragMeta> = {
  id: DndId;
  meta: TDragMeta;
  element: HTMLElement;
  rect: DOMRectReadOnly;
};
type DndDroppableSnapshot<TDropMeta> = {
  id: DndId;
  meta: TDropMeta;
  element: HTMLElement;
  rect: DOMRectReadOnly;
  center: DndPointer;
  containsPointer: boolean;
  distance: number;
};
type DndCollisionContext<TDragMeta, TDropMeta, TIntent> = {
  active: DndDraggableSnapshot<TDragMeta>;
  pointer: DndPointer;
  droppables: DndDroppableSnapshot<TDropMeta>[];
  previousOverId: DndId | null;
  previousIntent: TIntent | null;
};
type DndBuildIntentContext<TDragMeta, TDropMeta, TIntent> = {
  active: DndDraggableSnapshot<TDragMeta>;
  over: DndDroppableSnapshot<TDropMeta> | null;
  pointer: DndPointer;
  previousIntent: TIntent | null;
};
type DndEventContext<TDragMeta, TDropMeta, TIntent> = {
  mode: "pointer" | "keyboard";
  active: DndDraggableSnapshot<TDragMeta>;
  over: DndDroppableSnapshot<TDropMeta> | null;
  intent: TIntent | null;
  pointer: DndPointer;
};
type DndCreateOptions<TDragMeta, TDropMeta, TIntent> = {
  activationDistance?: number;
  touchActivationDelayMs?: number;
  collisionDetector?: (ctx: DndCollisionContext<TDragMeta, TDropMeta, TIntent>) => DndId | null;
  buildIntent?: (ctx: DndBuildIntentContext<TDragMeta, TDropMeta, TIntent>) => TIntent | null;
  isSameIntent?: (a: TIntent | null, b: TIntent | null) => boolean;
  onDragStart?: (ctx: DndEventContext<TDragMeta, TDropMeta, TIntent>) => void;
  onDragOver?: (ctx: DndEventContext<TDragMeta, TDropMeta, TIntent>) => void;
  onDrop?: (ctx: DndEventContext<TDragMeta, TDropMeta, TIntent>) => void;
  onCancel?: (ctx: DndEventContext<TDragMeta, TDropMeta, TIntent>) => void;
  announcements?: {
    dragStart?: (active: DndDraggableSnapshot<TDragMeta>) => string;
    dragOver?: (active: DndDraggableSnapshot<TDragMeta>, over: DndDroppableSnapshot<TDropMeta> | null) => string;
    drop?: (active: DndDraggableSnapshot<TDragMeta>, over: DndDroppableSnapshot<TDropMeta> | null) => string;
    cancel?: (active: DndDraggableSnapshot<TDragMeta>) => string;
  };
};
type DndController<TDragMeta, TDropMeta, TIntent> = {
  draggable: (el: HTMLElement, accessor: Accessor<DndDraggableConfig<TDragMeta>>) => void;
  droppable: (el: HTMLElement, accessor: Accessor<DndDroppableConfig<TDropMeta>>) => void;
  activeId: Accessor<DndId | null>;
  overId: Accessor<DndId | null>;
  intent: Accessor<TIntent | null>;
  isDragging: Accessor<boolean>;
  cancel: () => void;
  destroy: () => void;
};
```

## Detail panels

Share `paramName` and `eventName` across the panel and list. Initialize both
from the same URL. `setUrlParam` pushes by default and writes empty state
even on replace. `createPanel` handles selection and popstate. `createList`
listens for selection events only. Reconcile list selection on traversal.
`shouldHandleClick` checks prevention, button, modifiers and the supplied
anchor's explicit target. For full native target handling use `linkClick`
from `@k2b/ssr/nav` in SSR applications.

```text
detailPanel.setUrlParam: (paramName: string, value: string | null, mode?: "push" | "replace") => void
detailPanel.getUrlParam: (paramName: string) => string | null
detailPanel.dispatch: <T>(eventName: string, item: T | null, itemKey: string | null) => void
detailPanel.select: <T>(paramName: string, eventName: string, item: T | null, itemKey: string | null) => void
detailPanel.shouldHandleClick: (event: MouseEvent, anchor?: HTMLAnchorElement | null) => boolean
detailPanel.createPanel: <T>(options: DetailPanelOptions<T>) => DetailPanelController<T>
detailPanel.createList: <T>(options: { paramName: string; eventName: string; initialKey: string | null }) => { selectedKey: Accessor<string | null>; select: (item: T, key: string) => void; deselect: () => void }
```

```text
type DetailSelectPayload<T> = {
  item: T | null;
  itemKey: string | null;
};
type DetailPanelOptions<T> = {
  paramName: string;
  eventName: string;
  initialItem: T | null;
  initialKey: string | null;
  items: T[];
  getItemKey: (item: T) => string;
};
type DetailPanelController<T> = {
  item: Accessor<T | null>;
  itemKey: Accessor<string | null>;
};
```

## Browser storage

Use `localStore` in the browser. The default storage is localStorage with JSON.
`create` restores records with a matching `_key` or falls back to the default.
`query` returns matching records and a reload function. Filter keys to your own
namespace. Cross-tab notifications use BroadcastChannel when available.
The storage helper types below are local.

Reserve `_key` for the storage helper. Never use it as an application field. The helper
supplies the storage key there and checks it during restoration.

```text
localStore.create: <T extends Record<string, any>>(key: string, defaultValue: T, options?: CreateLocalStoreOptions) => CreateLocalStoreResult<T>
localStore.query: <T extends Record<string, any>>(keysFilter?: KeyFilter, options?: LocalStoreQueryOptions<T> & { serializer?: Serializer }) => CreateLocalStoreQueryResult<T>
localStore.remove: (key: string, storage?: Storage) => void
localStore.modify: <T extends Record<string, any>>(key: string, value: T | ((prev?: T) => T), options?: { storage?: Storage; serializer?: Serializer }) => void
localStore.exists: (key: string, storage?: Storage) => boolean
localStore.read: <T extends Record<string, any>>(key: string, options?: { storage?: Storage; serializer?: Serializer }) => T | null
```

```text
type StoreItem<T> = T & { _key: string };
type Serializer = {
  serialize: (value: any) => string;
  deserialize: (raw: string) => any;
};
type LocalStoreQueryOptions<T extends Record<string, any>> = {
  storage?: Storage;
  enhanceRecord?: (item: StoreItem<T>) => StoreItem<T>;
};
type CreateLocalStoreOptions = {
  storage?: Storage;
  serializer?: Serializer;
};
type CreateLocalStoreResult<T extends Record<string, any>> = [Store<StoreItem<T>>, SetStoreFunction<StoreItem<T>>];
type CreateLocalStoreQueryResult<T extends Record<string, any>> = [Store<StoreItem<T>[]>, () => void];
type KeyFilter = (key: string) => boolean;
```
