import { type Accessor, batch, createEffect, createSignal, getOwner, onCleanup, onMount, untrack } from "solid-js";
import { onPageRestore } from "./page-restore";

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
  /**
   * With this, a refresh or an invalidation loads only the first page again and keeps the later pages it holds, so a
   * long list costs one or two requests per change. When the first page now ends at another cursor than before (an
   * entry came in on top, or one went), the query also loads one bridge page from that cursor, so no entry falls
   * between the pages. Cursors compare with `Object.is`, so this fits string or number cursors that name the last
   * entry of a page (keyset cursors). Do not use it with offset cursors: an entry pushed past page one shows on neither
   * page. `keepPages` gets the fresh pages (the first, and the bridge if there is one), the held later pages, and
   * `joined`: true when the fresh pages end where the held pages start (no bridge, or a bridge that ends at the first
   * page's old cursor). It returns the held pages to keep, for example without the entries the fresh pages hold now;
   * or `null` when the fresh pages do not reach them, which drops them. Without `joined`, the fresh pages reach the
   * held ones when the bridge's last entry stands, unmoved (the same sort key, or a revision that changes whenever the sort key changes), in one of the held pages;
   * an entry that moved up into that place does not say where the old pages end. The query goes on after the last
   * kept page. Kept pages are what they were when they loaded until they load again: an entry that
   * moved down or changed shows only on a fresh page, and one that went stays. Without the option, a refresh loads as
   * many pages as the query holds. A new source always starts at its first page.
   */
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

const normalizeError = (error: unknown): Error => (error instanceof Error ? error : new Error(String(error)));

const abortError = (message: string): Error => {
  const error = new Error(message);
  error.name = "AbortError";
  return error;
};

const isAbortError = (error: unknown): boolean => error instanceof Error && error.name === "AbortError";

const reasonPriority: Record<QueryCauseType, number> = {
  invalidate: 1,
  refresh: 2,
  source: 3,
};

type PendingInvalidation<TInvalidation> = {
  id: number;
  meta: TInvalidation;
  resolve: () => void;
  reject: (error: Error) => void;
};

type RefreshBatch = {
  promise: Promise<void>;
  resolve: () => void;
};

type ActiveRequest<TInvalidation> = {
  controller: AbortController;
  coveredInvalidationIds: readonly number[];
  refreshBatch: RefreshBatch | null;
  cause: QueryCause<TInvalidation>;
};

type QueryKernelOptions<TSource, TData, TInvalidation> = Omit<QueryOptions<TSource, TData, TInvalidation>, "initial"> & {
  initial?: {
    source: TSource;
    data: () => TData;
  };
  onExternalInterrupt?: () => void;
  captureExternalInterrupt?: () => (() => void) | undefined;
};

type QueryKernel<TSource, TData, TInvalidation> = QueryResult<TData, TInvalidation> & {
  currentSource: () => TSource;
  sourceGeneration: () => number;
  isEnabled: () => boolean;
  isMounted: () => boolean;
  isCanonicalActive: () => boolean;
  peek: () => { hasData: boolean; data: TData | undefined };
  commitExternal: (sourceGeneration: number, update: (current: TData) => TData) => boolean;
  beginExternal: (sourceGeneration: number) => boolean;
  failExternal: (sourceGeneration: number, error: unknown) => void;
};

const createKernel = <TSource, TData, TInvalidation = void>(
  options: QueryKernelOptions<TSource, TData, TInvalidation>,
): QueryKernel<TSource, TData, TInvalidation> => {
  if (!getOwner()) {
    throw new Error("query.create() must be called inside a SolidJS reactive owner");
  }

  const sameSource = options.isSameSource ?? Object.is;
  // Creation reads the start state without subscribing a surrounding computation; the effect below tracks changes.
  const { initialSource, initialMatches, initialData, initiallyEnabled } = untrack(() => {
    const source = options.source();
    const matches = options.initial !== undefined && sameSource(options.initial.source, source);
    return {
      initialSource: source,
      initialMatches: matches,
      initialData: matches ? options.initial?.data() : undefined,
      initiallyEnabled: options.enabled?.() ?? true,
    };
  });

  const [data, setData] = createSignal<TData | undefined>(initialData);
  const [error, setError] = createSignal<Error | null>(null);
  const [loading, setLoading] = createSignal(!initialMatches && initiallyEnabled);
  const [refreshing, setRefreshing] = createSignal(false);
  const [stale, setStale] = createSignal(false);

  let disposed = false;
  let mounted = false;
  let currentSource = initialSource;
  let currentSourceGeneration = 0;
  let currentEnabled = initiallyEnabled;
  let hasData = initialMatches;
  let hasCommittedCurrentSource = initialMatches;
  let failedWithLastGoodData = false;
  let nextInvalidationId = 0;
  let activeRequest: ActiveRequest<TInvalidation> | null = null;
  let refreshBatch: RefreshBatch | null = null;
  let queuedReason: QueryCauseType | null = initialMatches ? null : "source";
  let loadScheduled = false;
  const invalidations = new Map<number, PendingInvalidation<TInvalidation>>();

  const writeData = (value: TData) => setData(() => value);

  const syncStale = () => {
    setStale((hasData && !hasCommittedCurrentSource) || invalidations.size > 0 || failedWithLastGoodData);
  };

  const resolveRefreshBatch = (batch: RefreshBatch | null) => {
    if (!batch || refreshBatch !== batch) return;
    refreshBatch = null;
    batch.resolve();
  };

  const rejectInvalidations = (ids: Iterable<number>, rejection: Error) => {
    for (const id of ids) {
      const pending = invalidations.get(id);
      if (!pending) continue;
      invalidations.delete(id);
      pending.reject(rejection);
    }
  };

  const resolveInvalidations = (ids: Iterable<number>) => {
    for (const id of ids) {
      const pending = invalidations.get(id);
      if (!pending) continue;
      invalidations.delete(id);
      pending.resolve();
    }
  };

  const rejectAllInvalidations = (rejection: Error) => {
    rejectInvalidations([...invalidations.keys()], rejection);
  };

  const cancelActive = (rejectCovered: boolean, message: string) => {
    const request = activeRequest;
    if (!request) return;
    activeRequest = null;
    request.controller.abort();
    if (rejectCovered) {
      rejectInvalidations(request.coveredInvalidationIds, abortError(message));
      resolveRefreshBatch(request.refreshBatch);
      failedWithLastGoodData ||= hasData && request.coveredInvalidationIds.length > 0;
    }
    batch(() => {
      // An abort listener may have started a replacement synchronously.
      if (!activeRequest) {
        setLoading(false);
        setRefreshing(false);
      }
      if (rejectCovered) syncStale();
    });
  };

  const mergeQueuedReason = (reason: QueryCauseType) => {
    if (!queuedReason || reasonPriority[reason] > reasonPriority[queuedReason]) {
      queuedReason = reason;
    }
  };

  const scheduleQueuedLoad = () => {
    if (disposed || !mounted || !currentEnabled || activeRequest || loadScheduled || !queuedReason) {
      return;
    }
    loadScheduled = true;
    queueMicrotask(() => {
      loadScheduled = false;
      if (disposed || !mounted || !currentEnabled || activeRequest || !queuedReason) {
        return;
      }
      const reason = queuedReason;
      queuedReason = null;
      startCanonical(reason);
    });
  };

  const queueLoad = (reason: QueryCauseType) => {
    mergeQueuedReason(reason);
    scheduleQueuedLoad();
  };

  const finishRequest = (request: ActiveRequest<TInvalidation>) => {
    if (activeRequest !== request) return;
    activeRequest = null;
    scheduleQueuedLoad();
    batch(() => {
      setLoading(false);
      setRefreshing(false);
      syncStale();
    });
  };

  const startCanonical = (reason: QueryCauseType) => {
    if (disposed || !currentEnabled) {
      queueLoad(reason);
      return;
    }

    const source = currentSource;
    const coveredInvalidations = [...invalidations.values()];
    const coveredRefreshBatch = refreshBatch;
    const controller = new AbortController();
    const request: ActiveRequest<TInvalidation> = {
      controller,
      coveredInvalidationIds: coveredInvalidations.map((pending) => pending.id),
      refreshBatch: coveredRefreshBatch,
      cause: {
        type: reason,
        invalidations: coveredInvalidations.map((pending) => pending.meta),
      },
    };

    const run = async () => {
      let result: TData;
      try {
        result = await options.load(source, {
          abortSignal: controller.signal,
          cause: request.cause,
        });
      } catch (caught) {
        if (activeRequest !== request) return;
        if (controller.signal.aborted || isAbortError(caught)) {
          rejectInvalidations(request.coveredInvalidationIds, abortError("Query request was aborted"));
          resolveRefreshBatch(request.refreshBatch);
          failedWithLastGoodData ||= hasData && request.coveredInvalidationIds.length > 0;
          finishRequest(request);
          return;
        }
        const normalized = normalizeError(caught);
        rejectInvalidations(request.coveredInvalidationIds, normalized);
        resolveRefreshBatch(request.refreshBatch);
        failedWithLastGoodData = hasData;
        batch(() => {
          setError(normalized);
          finishRequest(request);
        });
        return;
      }
      if (activeRequest !== request || controller.signal.aborted) return;

      // Update internal state before signals: computations that read the data
      // run during the batch, and an error they throw belongs to the consumer.
      hasData = true;
      hasCommittedCurrentSource = true;
      failedWithLastGoodData = false;
      resolveInvalidations(request.coveredInvalidationIds);
      resolveRefreshBatch(request.refreshBatch);
      batch(() => {
        writeData(result);
        finishRequest(request);
      });
    };

    // Internal state changes inside a batch apply immediately; computations
    // reading the signals run when it ends. Start the load even if one throws.
    let started = false;
    try {
      batch(() => {
        cancelActive(false, "Query request was superseded");
        options.onExternalInterrupt?.();
        // An abort listener that just ran may have disposed the owner: it starts nothing more.
        if (disposed) return;
        activeRequest = request;
        started = true;
        setError(null);
        setLoading(!hasData);
        setRefreshing(hasData);
      });
    } finally {
      // A computation that reacted at the end of the batch may have paused or disposed the query: that request is over.
      if (started && activeRequest === request) void run();
    }
  };

  const invalidateImplementation = (meta?: TInvalidation): Promise<void> => {
    if (disposed) {
      return Promise.reject(abortError("Query owner was disposed"));
    }
    const id = ++nextInvalidationId;
    const promise = new Promise<void>((resolve, reject) => {
      invalidations.set(id, {
        id,
        meta: meta as TInvalidation,
        resolve,
        reject,
      });
    });
    queueLoad("invalidate");
    syncStale();
    return promise;
  };
  const invalidate = invalidateImplementation as QueryInvalidate<TInvalidation>;

  const refresh = (): Promise<void> => {
    if (disposed) return Promise.resolve();
    if (refreshBatch) {
      return refreshBatch.promise;
    }

    let resolve!: () => void;
    const promise = new Promise<void>((nextResolve) => {
      resolve = nextResolve;
    });
    refreshBatch = {
      promise,
      resolve,
    };

    if (mounted && currentEnabled) {
      queuedReason = null;
      startCanonical("refresh");
    } else {
      queueLoad("refresh");
    }
    return promise;
  };

  const abort = () => {
    batch(() => {
      queuedReason = null;
      cancelActive(true, "Query request was aborted");
      rejectAllInvalidations(abortError("Query request was aborted"));
      resolveRefreshBatch(refreshBatch);
      setLoading(false);
      setRefreshing(false);
      syncStale();
    });
  };

  createEffect(() => {
    const nextSource = options.source();
    const nextEnabled = options.enabled?.() ?? true;
    const sourceChanged = !sameSource(currentSource, nextSource);
    currentSource = nextSource;

    if (sourceChanged) {
      currentSourceGeneration += 1;
      queuedReason = null;
      options.onExternalInterrupt?.();
      cancelActive(false, "Query source changed");
      rejectAllInvalidations(abortError("Query source changed"));
      resolveRefreshBatch(refreshBatch);
      hasCommittedCurrentSource = false;
      failedWithLastGoodData = false;
      setError(null);
      syncStale();
      mergeQueuedReason("source");
    }

    if (currentEnabled !== nextEnabled) {
      currentEnabled = nextEnabled;
      if (!nextEnabled) {
        const interruptedReason = activeRequest?.cause.type;
        options.onExternalInterrupt?.();
        cancelActive(false, "Query was paused");
        if (interruptedReason) mergeQueuedReason(interruptedReason);
        if (invalidations.size > 0) mergeQueuedReason("invalidate");
        if (refreshBatch) mergeQueuedReason("refresh");
      }
    }

    scheduleQueuedLoad();
  });

  let subscriptionCleanup: void | (() => void);
  let restoreCleanup: (() => void) | undefined;
  onMount(() => {
    mounted = true;
    restoreCleanup = onPageRestore(() => {
      if (disposed || !currentEnabled) return;
      const request = activeRequest;
      const interruptExternal = options.captureExternalInterrupt?.();
      return () => {
        if (disposed || !currentEnabled) return;
        interruptExternal?.();
        if (!request || activeRequest !== request) return;
        batch(() => {
          mergeQueuedReason(request.cause.type);
          cancelActive(false, "Query page was restored");
          // An abort handler can dispose, explicitly abort, or start a new
          // refresh. Preserve that choice and capture coverage afterward.
          if (disposed || !currentEnabled || activeRequest || !queuedReason) return;
          const reason = queuedReason;
          queuedReason = null;
          startCanonical(reason);
        });
      };
    });
    subscriptionCleanup = options.subscribe?.({ invalidate });
    scheduleQueuedLoad();
  });

  onCleanup(() => {
    disposed = true;
    restoreCleanup?.();
    queuedReason = null;
    options.onExternalInterrupt?.();
    cancelActive(false, "Query owner was disposed");
    rejectAllInvalidations(abortError("Query owner was disposed"));
    resolveRefreshBatch(refreshBatch);
    if (typeof subscriptionCleanup === "function") subscriptionCleanup();
  });

  return {
    data,
    error,
    loading,
    refreshing,
    stale,
    refresh,
    invalidate,
    abort,
    currentSource: () => currentSource,
    sourceGeneration: () => currentSourceGeneration,
    isEnabled: () => currentEnabled,
    isMounted: () => mounted,
    isCanonicalActive: () => activeRequest !== null,
    peek: () => ({ hasData, data: data() }),
    commitExternal: (sourceGeneration, update) => {
      if (disposed || activeRequest || sourceGeneration !== currentSourceGeneration || !currentEnabled || !hasData) {
        return false;
      }
      writeData(update(data() as TData));
      setError(null);
      return true;
    },
    beginExternal: (sourceGeneration) => {
      if (disposed || activeRequest || sourceGeneration !== currentSourceGeneration || !currentEnabled) {
        return false;
      }
      setError(null);
      return true;
    },
    failExternal: (sourceGeneration, caught) => {
      if (disposed || activeRequest || sourceGeneration !== currentSourceGeneration || isAbortError(caught)) {
        return;
      }
      setError(normalizeError(caught));
    },
  };
};

const create = <TSource, TData, TInvalidation = void>(
  options: QueryOptions<TSource, TData, TInvalidation>,
): QueryResult<TData, TInvalidation> => {
  const kernel = createKernel({
    ...options,
    initial: options.initial
      ? {
          source: options.initial.source,
          data: () => options.initial!.data,
        }
      : undefined,
  });
  return {
    data: kernel.data,
    error: kernel.error,
    loading: kernel.loading,
    refreshing: kernel.refreshing,
    stale: kernel.stale,
    refresh: kernel.refresh,
    invalidate: kernel.invalidate,
    abort: kernel.abort,
  };
};

type InfiniteSnapshot<TPage, TCursor> = {
  pages: readonly TPage[];
  nextCursor: TCursor | undefined;
};

const normalizedCursor = <TCursor>(cursor: TCursor | null | undefined): TCursor | undefined => (cursor == null ? undefined : cursor);

/**
 * The cursor after `page`. A page that returns the cursor it was loaded with would load itself again forever, so it
 * fails instead: the query keeps its last-good pages and shows the error.
 */
const nextCursorAfter = <TPage, TCursor>(
  getNextCursor: (page: TPage) => TCursor | null | undefined,
  page: TPage,
  requested: TCursor | undefined,
): TCursor | undefined => {
  const next = normalizedCursor(getNextCursor(page));
  if (next !== undefined && Object.is(next, requested)) {
    throw new Error("Infinite query page did not advance its cursor");
  }
  return next;
};

const createInfinite = <TSource, TPage, TCursor, TInvalidation = void>(
  options: InfiniteQueryOptions<TSource, TPage, TCursor, TInvalidation>,
): InfiniteQueryResult<TPage, TInvalidation> => {
  let cancelLoadMore = () => {};
  let kernel!: QueryKernel<TSource, InfiniteSnapshot<TPage, TCursor>, TInvalidation>;

  // Zero initial pages carry no first page, so the query loads it like without initial data. Read once, untracked:
  // a getter on `initial` must not subscribe a surrounding computation.
  const initial = untrack(() => {
    const given = options.initial;
    if (!given || given.pages.length === 0) return undefined;
    const pages = [...given.pages];
    return {
      source: given.source,
      data: (): InfiniteSnapshot<TPage, TCursor> => ({
        pages,
        nextCursor: normalizedCursor(options.getNextCursor(pages.at(-1)!)),
      }),
    };
  });

  kernel = createKernel<TSource, InfiniteSnapshot<TPage, TCursor>, TInvalidation>({
    source: options.source,
    initial,
    enabled: options.enabled,
    isSameSource: options.isSameSource,
    subscribe: options.subscribe,
    onExternalInterrupt: () => cancelLoadMore(),
    captureExternalInterrupt: () => {
      const request = activeLoadMore;
      if (!request) return;
      return () => {
        if (activeLoadMore === request) cancelLoadMore();
      };
    },
    load: async (source, context) => {
      const current = kernel.peek();
      const held = context.cause.type !== "source" && current.hasData ? current.data! : undefined;
      if (options.keepPages && held && held.pages.length > 1) {
        const load = (cursor: TCursor | undefined) =>
          options.loadPage(source, { cursor, abortSignal: context.abortSignal, cause: context.cause });
        const fresh = [await load(undefined)];
        let next = nextCursorAfter(options.getNextCursor, fresh[0]!, undefined);
        // a first page that ends the list ends it
        if (next === undefined) return { pages: fresh, nextCursor: undefined };
        // the held second page starts where the first page ended when it loaded; a first page that ends elsewhere now
        // needs the entries from its new end on, or one would fall between the pages
        const seam = normalizedCursor(options.getNextCursor(held.pages[0]!));
        if (!Object.is(next, seam)) {
          const bridge = await load(next);
          fresh.push(bridge);
          next = nextCursorAfter(options.getNextCursor, bridge, next);
          if (next === undefined) return { pages: fresh, nextCursor: undefined };
        }
        // a bridge that ends at the first page's old cursor ends where the held pages start
        const kept = options.keepPages(fresh, held.pages.slice(1), Object.is(next, seam));
        if (kept === null || kept.length === 0) return { pages: fresh, nextCursor: next };
        return { pages: [...fresh, ...kept], nextCursor: normalizedCursor(options.getNextCursor(kept.at(-1)!)) };
      }
      const targetPageCount = context.cause.type === "source" ? 1 : Math.max(current.hasData ? current.data!.pages.length : 0, 1);
      const pages: TPage[] = [];
      let cursor: TCursor | undefined;

      for (let index = 0; index < targetPageCount; index++) {
        const page = await options.loadPage(source, {
          cursor,
          abortSignal: context.abortSignal,
          cause: context.cause,
        });
        cursor = nextCursorAfter(options.getNextCursor, page, cursor);
        pages.push(page);
        if (cursor === undefined) break;
      }

      return { pages, nextCursor: cursor };
    },
  });

  const emptyPages: readonly TPage[] = [];
  const [loadingMore, setLoadingMore] = createSignal(false);
  let activeLoadMore: {
    controller: AbortController;
    promise: Promise<void>;
    resolve: () => void;
  } | null = null;

  cancelLoadMore = () => {
    const request = activeLoadMore;
    if (!request) return;
    activeLoadMore = null;
    request.controller.abort();
    request.resolve();
    setLoadingMore(activeLoadMore !== null);
  };

  const loadMore = (): Promise<void> => {
    if (activeLoadMore) return activeLoadMore.promise;
    const snapshot = kernel.peek();
    if (
      !snapshot.hasData ||
      snapshot.data?.nextCursor === undefined ||
      kernel.isCanonicalActive() ||
      !kernel.isMounted() ||
      !kernel.isEnabled()
    ) {
      return Promise.resolve();
    }

    const sourceGeneration = kernel.sourceGeneration();
    const source = kernel.currentSource();
    const cursor = snapshot.data.nextCursor;
    const controller = new AbortController();
    let resolve!: () => void;
    const promise = new Promise<void>((nextResolve) => {
      resolve = nextResolve;
    });
    const request = { controller, promise, resolve };
    activeLoadMore = request;

    // Settle the request before the batch so a consumer error thrown by a
    // computation reading pages() cannot leave loadMore() pending.
    const settle = (write: () => void) => {
      activeLoadMore = null;
      resolve();
      batch(() => {
        write();
        setLoadingMore(false);
      });
    };

    const run = async () => {
      let page: TPage;
      let nextCursor: TCursor | undefined;
      try {
        page = await options.loadPage(source, {
          cursor,
          abortSignal: controller.signal,
          cause: { type: "load-more", invalidations: [] },
        });
        if (activeLoadMore !== request || controller.signal.aborted) return;
        nextCursor = nextCursorAfter(options.getNextCursor, page, cursor);
      } catch (caught) {
        if (activeLoadMore !== request || controller.signal.aborted) return;
        settle(() => kernel.failExternal(sourceGeneration, caught));
        return;
      }
      settle(() =>
        kernel.commitExternal(sourceGeneration, (current) => ({
          pages: [...current.pages, page],
          nextCursor,
        })),
      );
    };

    // Clearing the error and setting loadingMore() is one step, and the request is active before either, so a
    // computation that reacts to the cleared error sees this load and joins it instead of starting another.
    // Start the page load even if such a computation throws.
    let started = false;
    try {
      batch(() => {
        started = kernel.beginExternal(sourceGeneration);
        if (started) setLoadingMore(true);
      });
    } finally {
      if (started) {
        void run();
      } else if (activeLoadMore === request) {
        activeLoadMore = null;
        resolve();
      }
    }

    return promise;
  };

  return {
    pages: () => kernel.data()?.pages ?? emptyPages,
    error: kernel.error,
    loading: kernel.loading,
    refreshing: kernel.refreshing,
    stale: kernel.stale,
    refresh: kernel.refresh,
    invalidate: kernel.invalidate,
    abort: () =>
      batch(() => {
        cancelLoadMore();
        kernel.abort();
      }),
    loadingMore,
    hasMore: () => kernel.data()?.nextCursor !== undefined,
    loadMore,
  };
};

export const query = {
  create,
  createInfinite,
} as const;

export type {
  InfiniteQueryCause,
  InfiniteQueryInitial,
  InfiniteQueryLoadContext,
  InfiniteQueryOptions,
  InfiniteQueryResult,
  QueryCause,
  QueryInitial,
  QueryInvalidate,
  QueryLoadContext,
  QueryOptions,
  QueryResult,
  QuerySubscription,
};
