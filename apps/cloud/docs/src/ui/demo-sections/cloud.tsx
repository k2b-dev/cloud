import type { AiPeopleModels } from "@k2b/cloud/ai";
import { AiChatActionsProvider, aiChatModelOptions, createAiChatTimeline } from "@k2b/cloud/ai/ui";
import type { Block } from "@k2b/cloud/blocks";
import { BlockTree } from "@k2b/cloud/blocks/ui";
import { appAccentStyle } from "@k2b/cloud/ssr/app-appearance.ts";
import { Chat, type ChatCommand, Widget, WidgetHero, WidgetList, WidgetPills, WidgetStat, WidgetStatus } from "@k2b/ui";
import { createSignal } from "solid-js";
import { DemoCard } from "../DemoCard";
import { DemoGrid, type DemoSection } from "./types";

const cloudComposerModels: AiPeopleModels["options"] = [
  {
    id: "local-chat",
    label: "Local chat",
    description: "For everyday questions",
    icon: { kind: "mark", text: "LI", color: "3" },
    classes: ["fast", "balanced"],
  },
  {
    id: "vision",
    label: "Thorough chat",
    description: "For difficult questions",
    icon: { kind: "emoji", emoji: "🔎" },
    classes: ["thorough"],
  },
];

const EmptyCloudTimeline = () => {
  const items = createAiChatTimeline({ messages: () => [], activeTurn: () => null });
  return <Chat.Timeline items={items()} emptyTitle="Start a conversation" />;
};

const AssistantDemo = () => {
  const [draft, setDraft] = createSignal("");
  const [selectedModelId, setSelectedModelId] = createSignal(cloudComposerModels[0]!.id);
  const commands: ChatCommand[] = [
    {
      name: "summarize",
      description: "Prepare a summary request",
      icon: "ti ti-list-details",
      action: ({ setValue }) => setValue("Summarize this:\n"),
    },
  ];
  return (
    <>
      <DemoCard
        id="ai-message-list"
        chip={[
          { kind: "component", name: "Chat.Timeline", from: "@k2b/ui" },
          { kind: "component", name: "createAiChatTimeline", from: "@k2b/cloud/ai/ui" },
        ]}
        description="The generic timeline owns chat presentation. Cloud projects its persisted messages and active turn into that contract."
        code={`const items = createAiChatTimeline({ messages: () => [], activeTurn: () => null });

<AiChatActionsProvider>
  <Chat.Timeline items={items()} emptyTitle="Start a conversation" />
</AiChatActionsProvider>`}
      >
        <div class="k2b-ui h-48 overflow-hidden rounded-lg border border-zinc-200 bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-950">
          <AiChatActionsProvider>
            <EmptyCloudTimeline />
          </AiChatActionsProvider>
        </div>
      </DemoCard>

      <DemoCard
        id="ai-composer"
        chip={[
          { kind: "component", name: "Chat.Composer", from: "@k2b/ui" },
          { kind: "component", name: "aiChatModelOptions", from: "@k2b/cloud/ai/ui" },
        ]}
        description="The generic composer owns interaction and accessibility. Cloud adapts the People model options and outgoing payloads."
        code={`<Chat.Composer
  value={draft()}
  onValueChange={setDraft}
  models={aiChatModelOptions(models)}
  selectedModelId={selectedModelId()}
  onModelChange={setSelectedModelId}
  commands={commands}
  contextUsage={{
    usage: latestUsage,
    loopUsage: latestLoopUsage,
    contextWindow: 262_000,
    modelLabel: "Local chat",
  }}
  onSubmit={(input) => sendMessage(aiComposerSendInput(input))}
/>`}
      >
        <div class="k2b-ui rounded-lg border border-zinc-200 bg-zinc-50 p-4 dark:border-zinc-800 dark:bg-zinc-950">
          <Chat.Composer
            value={draft()}
            onValueChange={setDraft}
            models={aiChatModelOptions(cloudComposerModels)}
            selectedModelId={selectedModelId()}
            onModelChange={setSelectedModelId}
            commands={commands}
            onSubmit={() => true}
            contextUsage={{
              usage: { input: 15_876, output: 32, total: 15_908 },
              loopUsage: { input: 69_944, output: 819, total: 70_763 },
              contextWindow: 262_000,
              modelLabel: "Local chat",
            }}
          />
        </div>
      </DemoCard>
    </>
  );
};

const BackendRequiredNote = (props: { title: string; children: string }) => (
  <div class="rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950 dark:border-amber-800 dark:bg-amber-950/35 dark:text-amber-100">
    <p class="font-semibold">{props.title}</p>
    <p class="mt-1 text-xs leading-relaxed">{props.children}</p>
  </div>
);

const PermissionsReference = () => (
  <DemoCard
    id="permission-editor"
    chip={[
      { kind: "component", name: "PermissionEditor", from: "@k2b/cloud/access/ui" },
      { kind: "component", name: "EntitySearch", from: "@k2b/cloud/account/ui" },
      { kind: "component", name: "ResourceApiKeys", from: "@k2b/cloud/access/ui" },
    ]}
    description="Backend-required access integration reference with no simulated grants, directory, or credentials."
    code={`import { PermissionEditor, ResourceApiKeys } from "@k2b/cloud/access/ui";
import { EntitySearch } from "@k2b/cloud/account/ui";

<PermissionEditor
  initialEntries={entries}
  grantAccess={(principal, permission) => access.grant(resourceId, principal, permission)}
  updateAccess={(accessId, permission) => access.update(resourceId, accessId, permission)}
  revokeAccess={(accessId) => access.revoke(resourceId, accessId)}
/>;

<EntitySearch includeUsers includeGroups onSelect={selectPrincipal} />;

<ResourceApiKeys
  initialKeys={keys}
  createKey={(input) => access.createKey(resourceId, input)}
  revokeKey={(credentialId) => access.revokeKey(resourceId, credentialId)}
/>;`}
  >
    <BackendRequiredNote title="Real identity and persistence required">
      PermissionEditor and EntitySearch depend on Cloud accounts routes, while every grant and API-key mutation must be authorized and
      persisted by the owning service. The catalog therefore shows the public contract without pretending that mutations succeed.
    </BackendRequiredNote>
  </DemoCard>
);

const FileChooserReference = () => (
  <DemoCard
    id="cloud-file-chooser"
    chip={[
      { kind: "component", name: "chooseFiles", from: "@k2b/cloud/browser/files" },
      { kind: "component", name: "SaveFilesButton", from: "@k2b/cloud/browser/files" },
    ]}
    description="Backend-required file choosing from this device or from Cloud apps that offer files, and saving copies into them."
    code={`import { chooseFiles, SaveFilesButton } from "@k2b/cloud/browser/files";

const files = await chooseFiles({ multiple: true, maxBytes: 100 * 1024 * 1024 });
if (files.length > 0) await uploadAttachments(files);

<SaveFilesButton size="sm" files={() => [{ name: "report.pdf", content: downloadHref, size: 48_213 }]} />;`}
  >
    <BackendRequiredNote title="Live file providers and permissions required">
      The chooser discovers providers in the capability catalog and reads their folders and files as the signed-in user. Without providers
      it opens the device's file dialog directly. Saving lists the apps that store files and creates each file through their save action.
      The catalog shows this contract without inventing files; the list itself is the FileGrid picker layout.
    </BackendRequiredNote>
  </DemoCard>
);

const ResourcePickerReference = () => (
  <DemoCard
    id="cloud-resource-picker"
    chip={[
      {
        kind: "component",
        name: "openCloudResourcePicker",
        from: "@k2b/cloud/browser/resource-picker",
      },
    ]}
    description="Backend-required resource selection through the authenticated Universal Search catalog."
    code={`import { openCloudResourcePicker } from "@k2b/cloud/browser/resource-picker";

const selected = await openCloudResourcePicker({
  title: "Add Cloud reference",
  excludeRefs: currentReferences,
  requireReader: true,
});

if (selected) {
  await saveReference(selected.ref, selected.title);
}`}
  >
    <BackendRequiredNote title="Real search providers and permissions required">
      The picker discovers live resources and tag filters through authenticated Universal Search. Choose a result, inspect its preview, then
      confirm with Add. On small screens, Details opens the preview. The catalog shows this contract without inventing authorized resources.
    </BackendRequiredNote>
  </DemoCard>
);

const ApprovalsReference = () => (
  <DemoCard
    id="cloud-approvals"
    chip={[
      { kind: "component", name: "Approvals", from: "@k2b/cloud/approvals/ui" },
      { kind: "component", name: "ApprovalsNavStatus", from: "@k2b/cloud/approvals/ui" },
    ]}
    description="Backend-required list of the signed-in person's open Action approvals, decided through the Core approvals route."
    code={`// SSR: the first page renders with the page, so the list never pushes content down.
const page = await loadPendingApprovals(c, { app: "mail", link: draftHref });

// Beside the draft: nothing until a request for it waits, then Cloud's one approval card.
<Approvals app="mail" link={draftHref} initial={page} />;
<Approvals app="mail" initial={page} />;`}
  >
    <BackendRequiredNote title="Real approval requests required">
      Rows come from Cloud's platform approval requests, and a decision continues the chat that asked. The catalog shows the contract
      without inventing requests that a click could not decide.
    </BackendRequiredNote>
  </DemoCard>
);

const capabilityViewBlocks: Block[] = [
  {
    kind: "Stats",
    items: [
      { label: "Current account", value: 2481.2, format: { style: "currency", currency: "EUR" }, icon: "ti ti-building-bank" },
      { label: "Savings account", value: 12050, format: { style: "currency", currency: "EUR" }, icon: "ti ti-pig-money" },
    ],
  },
  {
    kind: "Detail",
    title: "Responsibility",
    items: [
      { label: "Responsible", value: "Tim Brandt", before: "Jana Berger" },
      { label: "Due", value: "12.11.2026" },
    ],
  },
  {
    kind: "Cards",
    title: "For Friday, from 19:00",
    items: [
      { id: "lucia", name: "Trattoria Lucia", kind: "Tuscan", distance: "350 m" },
      { id: "pozzo", name: "Osteria del Pozzo", kind: "Home cooking", distance: "600 m" },
    ],
    card: { id: ["id"], title: ["name"], subtitle: ["kind"], facts: [{ label: "On foot", value: ["distance"] }] },
    choose: "restaurant",
  },
  {
    kind: "Choice",
    id: "restaurant",
    title: "Where would you like to eat?",
    mode: "one",
    options: [
      { id: "lucia", name: "Trattoria Lucia" },
      { id: "pozzo", name: "Osteria del Pozzo" },
    ],
    option: { id: ["id"], title: ["name"] },
    submit: "Request a table",
  },
];

const CapabilityViewsDemo = () => (
  <DemoCard
    id="cloud-capability-views"
    chip={[{ kind: "component", name: "BlockTree", from: "@k2b/cloud/blocks/ui" }]}
    description="An app's result as checked blocks: flat key figures, a detail with its old value, and text cards that are the options of a choice."
    code={`import { BlockTree } from "@k2b/cloud/blocks/ui";

<BlockTree blocks={view.blocks} host="result" locale="en-GB" timeZone="Europe/Berlin" choice={{ state: "open" }} />;`}
  >
    <BlockTree
      blocks={capabilityViewBlocks}
      host="result"
      locale="en-GB"
      timeZone="Europe/Berlin"
      choice={{ state: "open", submit: async () => true }}
    />
  </DemoCard>
);

const DashboardWidgetsDemo = () => (
  <DemoCard
    id="dashboard-widget-composition"
    chip={[
      { kind: "component", name: "Widget", from: "@k2b/ui" },
      { kind: "component", name: "WidgetStat", from: "@k2b/ui" },
      { kind: "component", name: "WidgetList", from: "@k2b/ui" },
      { kind: "component", name: "WidgetPills", from: "@k2b/ui" },
      { kind: "component", name: "WidgetStatus", from: "@k2b/ui" },
      { kind: "component", name: "WidgetHero", from: "@k2b/ui" },
    ]}
    description="The Notebooks widget uses its source app's yellow accent for its header chip. Status icons keep their own colors; endpoint discovery remains a server concern."
    code={`import { appAccentStyle } from "@k2b/cloud/ssr/app-appearance.ts";

<Widget title="Account requests" icon="ti ti-users" size="compact">
  <WidgetStat value={7} label="Open" sub="Needs review" accent={{ tone: "amber", icon: "ti ti-clock" }} />
  <WidgetPills pills={[{ label: "New", value: 3, tone: "blue" }, { label: "Waiting", value: 4, tone: "amber" }]} />
</Widget>
<div class="app-accent-scope" style={appAccentStyle("#eab308")}>
  <Widget title="Recent notes" icon="ti ti-notebook" size="compact">
    <WidgetList grow items={recentNotes} />
  </Widget>
</div>
<Widget title="Service health" icon="ti ti-heartbeat" size="compact">
  <WidgetStatus tone="success" title="All systems operational" message="8 services report healthy." />
  <WidgetHero title="No active incidents" icon="ti ti-circle-check" tone="emerald" />
</Widget>`}
  >
    <div class="ui-cloud-widget-demo grid gap-4 lg:grid-cols-3">
      <Widget title="Account requests" icon="ti ti-users" size="compact">
        <WidgetStat value={7} label="Open" sub="Needs review" accent={{ tone: "amber", icon: "ti ti-clock" }} />
        <WidgetPills
          pills={[
            { label: "New", value: 3, tone: "blue" },
            { label: "Waiting", value: 4, tone: "amber" },
          ]}
        />
      </Widget>
      <div class="app-accent-scope" style={appAccentStyle("#eab308")}>
        <Widget title="Recent notes" icon="ti ti-notebook" size="compact">
          <WidgetList
            grow
            items={[
              { icon: "ti ti-file-text", label: "Release plan", sub: "Platform", meta: "2m" },
              { icon: "ti ti-file-text", label: "Incident review", sub: "Operations", meta: "1h" },
            ]}
          />
        </Widget>
      </div>
      <Widget title="Service health" icon="ti ti-heartbeat" size="compact">
        <WidgetStatus tone="success" title="All systems operational" message="8 services report healthy." />
        <WidgetHero title="No active incidents" icon="ti ti-circle-check" tone="emerald" />
      </Widget>
    </div>
  </DemoCard>
);

const demos: DemoSection = {
  "assistant-chat": () => (
    <DemoGrid columns="one">
      <AssistantDemo />
    </DemoGrid>
  ),
  permissions: () => (
    <DemoGrid columns="one">
      <PermissionsReference />
    </DemoGrid>
  ),
  "dashboard-widgets": () => (
    <DemoGrid columns="one">
      <DashboardWidgetsDemo />
    </DemoGrid>
  ),
  "resource-picker": () => (
    <DemoGrid columns="one">
      <ResourcePickerReference />
    </DemoGrid>
  ),
  "file-chooser": () => (
    <DemoGrid columns="one">
      <FileChooserReference />
    </DemoGrid>
  ),
  approvals: () => (
    <DemoGrid columns="one">
      <ApprovalsReference />
    </DemoGrid>
  ),
  "capability-views": () => (
    <DemoGrid columns="one">
      <CapabilityViewsDemo />
    </DemoGrid>
  ),
};

export default demos;
