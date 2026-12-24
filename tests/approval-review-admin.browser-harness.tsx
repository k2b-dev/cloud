import { LocaleProvider } from "@k2b/ui";
import { Bar, Canvas, Pane, Tabs } from "@k2b/ui/v2";
import { render } from "solid-js/web";
import { AutomationTitle } from "../apps/cloud/services/core/src/pages/admin/code/automations.port";
import { createCodeReview, ReviewDialog } from "../apps/cloud/services/core/src/pages/admin/code/review";
import { codeReviewMessages } from "../apps/cloud/services/core/src/pages/admin/code/review-messages";
import { ReviewSections } from "../apps/cloud/services/core/src/pages/admin/code/review-page.port";

// The cross-package browser fixture belongs to the repository, never to the Cloud platform. The review stands as
// Administration › Code › Freigaben opens it on v2: the question as its head, its views, the sections and the decisions at
// its foot (mockup cloud-dev/code-admin v13). A review page for administrators, not an inline approval card.
function Review() {
  const r = codeReviewMessages.resolve(["de"]).t;
  const review = createCodeReview({
    codeId: "c_review",
    versionId: "11111111-1111-4111-8111-111111111111",
    number: 5,
    title: "Eingänge ordnen",
    viewerId: "22222222-2222-4222-8222-222222222222",
    dateConfig: { locale: "de", timeZone: "Europe/Berlin" },
    tab: "overview",
    authorUserId: "33333333-3333-4333-8333-333333333333",
    recipient: "Lea Muster",
    scope: "Lea Muster, persönlich",
    submittedAt: "2026-12-15T12:00:00Z",
    secrets: [],
    activationState: null,
    state: "active",
    access: [],
    pages: [],
    internet: [],
    personal: true,
    query: { sec: "approvals" },
    next: "chat",
    binding: {
      codeId: "c_review",
      versionId: "11111111-1111-4111-8111-111111111111",
      sourceHash: "a".repeat(64),
      bundleHash: "b".repeat(64),
      manifestHash: "c".repeat(64),
      comparisonVersionId: null,
      comparisonSourceHash: null,
      comparisonBundleHash: null,
    },
    status: "pending",
    canApprove: true,
    own: false,
    soleAdminNotice: null,
    staleComparison: false,
    newer: null,
    reasonPolicy: r.policyLine({ policy: r.policyDefault }),
    why: [{ row: "silent_shared", source: "default", groups: [] }],
    runsAs: "Lea Muster, persönlich",
    ai: false,
    readModel: {
      versionId: "11111111-1111-4111-8111-111111111111",
      number: 5,
      submittedAt: "2026-12-15T12:00:00Z",
      locale: "de",
      description: { state: "visible", text: "Sie ordnet neue Eingänge.", modelLabel: "KI-Erklärung" },
      assurance: "Cloud prüft Zugriffe und Auslöser, nicht das Verhalten.",
      mayDo: { items: [{ text: "Aufgaben anlegen" }], more: 0, moreText: null },
      timing: { items: [], more: 0, moreText: null },
      changes: {
        state: "changed",
        text: "gegenüber Version 4",
        rows: { items: [], more: 0, moreText: null },
        assurance: "Geprüfte Zugriffe",
      },
      examples: { state: "none", passed: 0, total: 0, summary: "Keine Beispiele", explanation: "", items: [] },
      notices: { items: [], more: 0, moreText: null },
    },
    explanation: "Sie ordnet neue Eingänge.",
    activeVersion: 4,
    comparison: null,
    files: [],
    decision: null,
    previous: null,
    comments: [],
    commentsNext: null,
    commentsTotal: 0,
    listHref: "/admin/code?sec=approvals",
  });
  return (
    <div class="k2-ui">
      <Pane
        detail
        label={r.headTitle({ title: review.props.title, n: review.props.number })}
        ownHead
        head={
          <Canvas label={r.headTitle({ title: review.props.title, n: review.props.number })}>
            <AutomationTitle
              title={review.props.title}
              state={review.props.state}
              scope={review.props.scope}
              back={review.props.listHref}
            />
          </Canvas>
        }
        status={<Bar start={<Tabs label={r.tabsLabel} items={review.tabs()} />} />}
      >
        <Canvas label={r.headTitle({ title: review.props.title, n: review.props.number })}>
          <ReviewSections review={review} />
        </Canvas>
      </Pane>
      <ReviewDialog review={review} />
    </div>
  );
}

const root = document.createElement("main");
root.className = "scene scene--review-admin";
document.body.append(root);
render(
  () => (
    <LocaleProvider locale="de">
      <Review />
    </LocaleProvider>
  ),
  root,
);
