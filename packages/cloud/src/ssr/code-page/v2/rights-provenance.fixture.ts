import type { CodeReadModelRight } from "../../../contracts/code-read-model";
import { codePageFixture } from "../code-page.fixture";
import type { CodePageData } from "../data";

/** Fictional evidence from the same immutable version decisions the canonical projection reads. */
export function codeRightsProvenanceFixture(locale: "de" | "en" = "de", revoked = false): CodePageData {
  const data = codePageFixture("overview", locale);
  if (data.state.kind !== "ready" || !data.state.words?.current?.mayDo.rights) throw new Error("Missing rights fixture");
  const model = data.state.words.current;
  const v4 = { id: model.versionId, number: model.number, at: model.submittedAt };
  const v3 = { ...v4, id: "00000000-0000-4000-8000-000100000003", number: 3, at: "2026-10-15T09:00:00.000Z" };
  const granted = { version: v4, at: "2026-10-28T09:10:00.000Z", by: { name: "Ben Schulz" } };
  const rights: CodeReadModelRight[] = model.mayDo.rights!.items.map((right) => ({
    ...right,
    granted,
    revoked: revoked ? { version: v4, at: "2026-10-29T14:00:00.000Z", by: { name: "Jana Probe" } } : null,
    policy: right.operation === "spaces.task.create" ? "admin" : "automatic",
  }));
  rights.push({
    ...rights[1]!,
    operation: "mail.conversation.move",
    title: locale === "de" ? "Unterhaltungen verschieben" : "Move conversations",
    introduced: v3,
    granted: { version: v3, at: "2026-10-15T09:10:00.000Z", by: { name: "Ben Schulz" } },
    revoked: { version: v3, at: "2026-10-27T14:00:00.000Z", by: { name: "Jana Probe" } },
    removedIn: v4,
  });
  return {
    ...data,
    tab: "rights",
    state: {
      ...data.state,
      targets:
        data.state.targets?.map((row) => (row.target.own ? { ...row, operations: ["mail.conversation.list", ...row.operations] } : row)) ??
        null,
      operationLabels: Object.fromEntries(
        rights.map((right) => [
          right.operation,
          { title: right.title, app: right.targetLabel.split(" · ")[0]!, ...(right.kind ? { kind: right.kind } : {}) },
        ]),
      ),
      words: { ...data.state.words, current: { ...model, mayDo: { ...model.mayDo, rights: { items: rights, more: 0, moreText: null } } } },
    },
  };
}
