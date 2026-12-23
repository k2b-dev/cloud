import { query } from "@k2b/stdlib/solid";
import { type ActivityEntry, Digest, Text, VirtualList } from "@k2b/ui/v2";
import { createMemo } from "solid-js";
import { invokeCapabilityWithDataSchema } from "../../capabilities/client";
import { type CodePageData, type CodePageReady, type CodePageVersion, coreQuery, VersionListSchema, versionView } from "./data";
import { type PageText, versionStatus, versionTone, withQuery } from "./page-kit";

type HistoryProps = { data: CodePageData; state: CodePageReady; text: PageText; label: string };
type VersionPage = { items: CodePageVersion[]; nextBefore: number | null };

/** The selected version can differ from the one that is running. A link always opens that exact version. */
function versionActivity(version: CodePageVersion, page: HistoryProps): ActivityEntry {
  const t = page.text.t();
  const status = versionStatus(version, page.state.active, t);
  const selected = version.id === page.state.diff?.version.id;
  const tone = versionTone(status.tone);
  return {
    id: version.id,
    actor: version.createdBy?.name,
    person: version.createdBy ? { name: version.createdBy.name } : undefined,
    text: (
      <>
        <strong>{t.versionLine({ version: version.number })}</strong>
        <Text type="meta" tone={tone} muted={!tone}>
          {" · "}
          {status.label}
        </Text>
      </>
    ),
    at: version.createdAt,
    time: page.text.short(version.createdAt),
    place: version.decisionLabel ?? undefined,
    href: withQuery(page.data.href, { tab: "versions", version: version.id }),
    current: selected,
    selected,
  };
}

/** The server owns the first page. Both Code views use the same cursor, saved position and retry. */
export function VersionHistory(props: HistoryProps) {
  const first = (): VersionPage => ({
    items: props.state.versions,
    nextBefore: props.state.moreVersions ? (props.state.versions.at(-1)?.number ?? null) : null,
  });
  const pages = query.createInfinite<CodePageVersion[], VersionPage, number>({
    source: () => props.state.versions,
    initial: { source: props.state.versions, pages: [first()] },
    loadPage: async (_, { cursor, abortSignal }) => {
      if (cursor === undefined) return first();
      const page = await invokeCapabilityWithDataSchema(
        { ...coreQuery("code.version.list", { codeId: props.state.code.id, limit: 20, before: cursor }), signal: abortSignal },
        VersionListSchema,
      );
      if (!page.ok) throw new Error(props.text.t().olderFailed);
      const { items, nextBefore } = page.data.data;
      if (nextBefore !== null && nextBefore >= cursor) throw new Error(props.text.t().olderFailed);
      return { items: items.map((item) => versionView(item, props.state.code.activeVersionId)), nextBefore };
    },
    getNextCursor: (page) => page.nextBefore,
  });
  const versions = createMemo(() => pages.pages().flatMap((page) => page.items));
  return (
    <VirtualList
      label={props.label}
      items={versions()}
      rowKey={(version) => version.id}
      lines={2}
      loadingShape={{ lead: "timeline" }}
      restoreKey={`code-versions:${props.state.code.id}`}
      paging={pages}
      row={(version, index) => (
        <Digest.Event virtual timeline connected={index() + 1 < versions().length} entry={versionActivity(version(), props)} />
      )}
    />
  );
}
