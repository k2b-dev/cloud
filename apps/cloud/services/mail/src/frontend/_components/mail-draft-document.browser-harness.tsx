import { Button, LocaleProvider, TextInput } from "@k2b/ui";
import { createSignal, For, onCleanup } from "solid-js";
import { render } from "solid-js/web";
import { type DraftEditableContent, draftEditableContentInputSchema, type MailDraft } from "../../contracts";
import MailTextEditor from "./MailTextEditor";
import { mailComposerMessages } from "./mail-composer-messages";
import { createDraftWriters } from "./mail-draft-document-presence";
import { createMailDraftSession } from "./mail-draft-session";
import { DraftWriters } from "./v2/MailDraftToolsV2";

declare global {
  interface Window {
    mailSharedFixture: {
      content: () => DraftEditableContent;
      state: () => ReturnType<ReturnType<typeof createMailDraftSession>["sharedState"]>;
      unsent: () => boolean;
      savedRevision: () => number | null;
      dispose: () => void;
      remember: (value: boolean) => Promise<void>;
      recover: () => Promise<unknown>;
      rejectProposal: (body: string) => boolean;
    };
    /** Texts the tested copy actions wrote, recorded by the browser test in place of the system clipboard. */
    copiedTexts?: string[];
    /** While on, every clock read stalls the thread for more than one 60 Hz frame, as a loaded machine would. */
    stallClockReads?: (on: boolean) => void;
  }
}

const main = async () => {
  const draft: MailDraft = await (await fetch("/fixture/draft")).json();
  const host = document.getElementById("root");
  if (!host) throw new Error("Missing root");
  let dispose = () => {};
  const App = () => {
    const [content, setContent] = createSignal<DraftEditableContent>(draft);
    const [savedRevision, setSavedRevision] = createSignal<number | null>(null);
    const [hintSlot, setHintSlot] = createSignal<HTMLElement>();
    const [saveError, setSaveError] = createSignal("");
    let disposed = false;
    onCleanup(() => {
      disposed = true;
    });
    const session = createMailDraftSession({
      mailboxId: draft.mailboxId,
      currentActor: { kind: "user", id: "Usr001" },
      initialDraft: draft,
      hasVerifiedIdentity: () => true,
      content,
      applyDraftContent: setContent,
      isDisposed: () => disposed,
      onRecovered: () => {},
      onMaterialized: () => {},
      locale: () => "de",
    });
    const writers = createDraftWriters(session.shared, "Usr001");
    window.mailSharedFixture = {
      content,
      state: session.sharedState,
      unsent: () => session.shared()?.provider.hasUnsentChanges() ?? false,
      savedRevision,
      dispose: () => dispose(),
      remember: async (value) => {
        await session.shared()?.setRemembering(value);
      },
      recover: async () => session.shared()?.recover(),
      rejectProposal: (body) => {
        const client = session.shared();
        if (!client) return false;
        // Inject a synchronous compile failure to exercise proposal recovery, independent
        // of the production work budget and device load. The real client owns all recovery.
        const schema = draftEditableContentInputSchema.shape.body;
        const parse = schema.parse;
        schema.parse = () => {
          throw new Error("Fixture: body compilation failed");
        };
        try {
          client.edit({ ...client.content(), body });
          return false;
        } catch {
          return client.state().rejectedEdit !== null;
        } finally {
          schema.parse = parse;
        }
      },
    };
    return (
      <LocaleProvider locale="de">
        <div class="flex h-full min-h-0 flex-col">
          <TextInput
            aria-label="Betreff"
            value={() => content().subject}
            onValueChange={(subject) => setContent({ ...content(), subject })}
          />
          <div class="min-h-0 flex-1">
            <For each={[session.shared()]}>
              {(shared) => (
                <MailTextEditor
                  shared={shared ?? undefined}
                  sharedState={session.sharedState}
                  format={() => content().format}
                  body={() => content().body}
                  onBodyInput={(body) => setContent({ ...content(), body })}
                  editable={() => Boolean(session.shared() && !session.sharedState()?.terminal)}
                  completions={() => []}
                  onEditorReady={() => {}}
                  hintMount={hintSlot}
                />
              )}
            </For>
          </div>
          {/* Like a composer: the hint stands right above the bar. */}
          <div class="mail-draft-hint-slot" ref={setHintSlot} />
          <div class="flex shrink-0 items-center gap-2">
            <Button
              onClick={() => {
                void session.persist().then((saved) => {
                  if (saved) {
                    setSavedRevision(saved.revision);
                    setSaveError("");
                  } else setSaveError(session.statusMessage());
                });
              }}
            >
              Speichern
            </Button>
            <div class="k2-ui">
              <DraftWriters peers={writers()} text={mailComposerMessages.resolve(["de"]).t} />
            </div>
            <span data-save-error>{saveError()}</span>
            <span data-revision>{savedRevision()}</span>
          </div>
        </div>
      </LocaleProvider>
    );
  };
  dispose = render(App, host);
};
void main();
