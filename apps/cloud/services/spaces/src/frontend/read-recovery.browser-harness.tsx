import { LocaleProvider } from "@k2b/ui";
import { Canvas, Pane, Workspace } from "@k2b/ui/v2";
import { render } from "solid-js/web";
import { ResourceShortIdSchema, type SpaceComment } from "@/contracts";

const spaceId = ResourceShortIdSchema.parse("Space1");
const state = document.documentElement.dataset.state;
const { spaceScreenProps, SPACE_DATES, SPACE_NOW, SPACE_USER } = await import("./[id]/_components/workspace/space-screen.fixture");
const { default: History } = await import("./[id]/_components/detail/ItemHistorySection.port");
const { default: Comments } = await import("./[id]/_components/detail/CommentsSection.port");
const { useItemComments } = await import("./[id]/_components/detail/use-item-comments");
const { WormholesSection } = await import("./[id]/_components/edit/WormholesSection");
const { default: Calendar } = await import("./[id]/_components/workspace/SpacesCalendarRoute");
const href = "/app/spaces/Space1?view=calendar&cv=day&cd=2026-10-15";
const fixture = spaceScreenProps(href).state;
if (fixture.kind !== "ok") throw new Error("Expected calendar fixture");
const comment: SpaceComment = {
  id: "Comm01",
  itemId: "Item01",
  recurrenceId: null,
  userId: SPACE_USER,
  userName: "Robin Example",
  userAvatarHash: null,
  content: "Keep the delivery notes together.",
  createdAt: "2026-10-15T07:00:00.000Z",
  updatedAt: "2026-10-15T07:00:00.000Z",
  canEdit: false,
  canDelete: false,
};
const initialComments = { items: [comment], page: 1, perPage: 20, total: 1, hasNext: false };

function CommentsFixture() {
  const comments = useItemComments({
    spaceId,
    itemId: () => "Item01",
    target: () => ({ itemId: "Item01", recurrenceId: null }),
    initialPage: initialComments,
    retryToast: () => undefined,
  });
  return (
    <Comments
      spaceId={spaceId}
      itemId="Item01"
      itemTitle="Count stock"
      recurrenceId={null}
      comments={comments.page().items}
      total={comments.page().total}
      loading={comments.query.loading()}
      hasMore={comments.query.hasMore()}
      loadingMore={comments.query.loadingMore()}
      refreshing={comments.query.refreshing()}
      loadingRows={comments.query.pages().at(-1)?.items.length ?? 1}
      loaded={comments.query.pages().length > 0}
      loadError={comments.query.error()?.message}
      onLoadMore={() => comments.query.loadMore()}
      onRetry={comments.retry}
      currentUserId={SPACE_USER}
      onUpdate={comments.refresh}
      dateConfig={SPACE_DATES}
      canWrite={false}
    />
  );
}

render(
  () => (
    <LocaleProvider locale="en">
      <Workspace>
        {state === "calendar" ? (
          <Calendar
            space={fixture.space}
            baseUrl={href}
            columns={fixture.space.columns}
            tags={fixture.space.tags}
            initialState={{
              view: fixture.calendarView,
              date: fixture.calendarDate,
              filter: fixture.calendarFilter,
              range: fixture.calendarRange,
              items: fixture.calendarItems,
              tray: fixture.calendarTray,
            }}
            place={{ step: "day", from: fixture.calendarDate, date: fixture.calendarDate }}
            now={SPACE_NOW}
            selectedItemId=""
            dateConfig={SPACE_DATES}
            canWrite={false}
            currentUserId={SPACE_USER}
          />
        ) : (
          <Pane label="Item">
            <Canvas label="Item">
              {state === "history" ? (
                <History
                  spaceId={spaceId}
                  itemId="Item01"
                  first={{
                    rows: [
                      {
                        id: "Hist01",
                        at: "2026-10-15T07:00:00.000Z",
                        icon: "ti ti-check",
                        sentence: "Robin completed the task",
                        summary: "Completed task",
                        details: [],
                        by: "Robin",
                        count: 2,
                      },
                    ],
                    nextCursor: null,
                  }}
                  now={Date.parse(SPACE_NOW)}
                  dateConfig={SPACE_DATES}
                />
              ) : state === "comments" ? (
                <CommentsFixture />
              ) : (
                <WormholesSection
                  spaceId={spaceId}
                  initialDestinations={[]}
                  onDirtyChange={() => undefined}
                  initialWormholes={[
                    {
                      id: "Wormh1",
                      sourceSpaceId: spaceId,
                      color: "#6366f1",
                      rank: "1024",
                      createdAt: "2026-10-15T07:00:00.000Z",
                      updatedAt: "2026-10-15T07:00:00.000Z",
                      target: {
                        spaceId: "Space2",
                        spaceName: "Support",
                        spaceColor: "#22c55e",
                        columnId: "Col002",
                        columnName: "Open",
                        columnIsDone: false,
                      },
                    },
                  ]}
                />
              )}
            </Canvas>
          </Pane>
        )}
      </Workspace>
    </LocaleProvider>
  ),
  document.getElementById("root")!,
);
document.body.dataset.ready = "true";
