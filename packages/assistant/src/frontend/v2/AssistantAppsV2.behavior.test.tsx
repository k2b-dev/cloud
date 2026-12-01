import { afterAll, beforeAll, expect, setSystemTime, test } from "bun:test";
import { render } from "solid-js/web";
import { createDomTestHarness } from "../../../../ui/test/dom";

// Gustav › Code without Code (mockup cloud-dev/code-projekte v21 `#empty`): an example sentence starts a chat with
// Gustav and hands its words over; the create action starts one without words.
const bootstrap = createDomTestHarness();
const fixtures = await import("../code-overview.fixture");
const { default: CodeList } = await import("./AssistantAppsV2");
const { LocaleProvider } = await import("@k2b/ui");
bootstrap.cleanup();

beforeAll(() => setSystemTime(new Date(fixtures.FIXTURE_NOW)));
afterAll(() => setSystemTime());

test("an example sentence starts a chat with its words, the create action without", async () => {
  const dom = createDomTestHarness();
  const started: (string | undefined)[] = [];
  try {
    const dispose = render(
      () => (
        <LocaleProvider locale="de">
          <CodeList
            onCreateInChat={(prompt) => started.push(prompt)}
            userId="fixture"
            timeZone={fixtures.FIXTURE_TIME_ZONE}
            initial={{ items: [], nextCursor: null }}
          />
        </LocaleProvider>
      ),
      dom.root,
    );
    const button = (words: string) => [...dom.root.querySelectorAll("button")].find((entry) => entry.textContent?.includes(words))!;
    button("Fasse mir jeden Montag").click();
    button("Mit Gustav anlegen").click();
    expect(started).toEqual(["Fasse mir jeden Montag meine offenen Angebote zusammen", undefined]);
    dispose();
  } finally {
    dom.cleanup();
  }
});
