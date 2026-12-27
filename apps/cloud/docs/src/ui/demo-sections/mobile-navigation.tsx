import {
  BottomSheet,
  Button,
  bottomSheetAdaptiveOptions,
  bottomSheetOptions,
  confirmDiscardIfDirty,
  createNavigation,
  dialogCore,
  type InstallationPlatform,
  InstallGuide,
  type InstallPrompt,
  MobileShell,
  Navigation,
  QrScanner,
  TabBar,
  type TabBarItem,
  TextInput,
} from "@k2b/ui";
import { createSignal, For, Show } from "solid-js";
import { DemoCard } from "../DemoCard";
import { PreviewChoice } from "../showcase/Preview";

/** The host owns opening and dismissal; the same controller works inline or in a sheet. */
export function NavigationDemo() {
  const [active, setActive] = createSignal("inbox");
  const [count, setCount] = createSignal(3);
  // A live update also toggles one row's status; its slot is kept while it is empty, so no row moves.
  const running = () => count() % 2 === 0;
  const navigation = createNavigation({
    items: () => [
      {
        id: "inbox",
        action: "inbox",
        label: "Inbox",
        icon: "ti ti-inbox",
        badge: count(),
        active: active() === "inbox",
        context: active() === "inbox",
        inlineActions: [{ id: "inbox-details", action: "inbox-details", label: "Inbox details", icon: "ti ti-info-circle" }],
      },
      {
        id: "projects",
        label: "Projects",
        icon: "ti ti-folders",
        context: active() === "work",
        children: [
          {
            id: "work",
            action: "work",
            label: "A project with a long name that remains readable on a narrow screen",
            icon: "ti ti-folder",
            active: active() === "work",
            actions: [{ id: "rename", action: "rename", label: "Rename project", icon: "ti ti-pencil" }],
          },
          { id: "pending", action: "pending", label: "Waiting for access", disabled: true },
        ],
      },
      {
        id: "today",
        label: "Today",
        section: true,
        children: [
          {
            id: "report",
            action: "report",
            label: "Weekly report with a title long enough to wrap on a phone",
            active: active() === "report",
            status: running() ? { icon: "ti ti-loader-2", label: "Running" } : null,
          },
          {
            id: "offer",
            action: "offer",
            label: "Offer for Jana",
            active: active() === "offer",
            status: { icon: "ti ti-hand-stop", label: "Waiting for you", tone: "warning" },
          },
        ],
      },
      { id: "docs", label: "Workspace documentation", href: "/en/ui/layout/workspace", icon: "ti ti-book" },
    ],
    onAction: (action) => {
      setActive(action);
    },
  });
  const open = () =>
    dialogCore.open<void>(
      (close, context) => (
        <BottomSheet onDismiss={context.requestDismiss}>
          <BottomSheet.Header title="Workspace menu" close={() => void context.requestDismiss()} />
          <BottomSheet.Body>
            <Navigation label="Workspace" navigation={navigation} beforeSelect={() => close()} />
          </BottomSheet.Body>
          <BottomSheet.Footer>
            <Button variant="ghost" onClick={() => setCount((value) => value + 1)}>
              Simulate live update
            </Button>
          </BottomSheet.Footer>
        </BottomSheet>
      ),
      bottomSheetOptions,
    );
  return (
    <DemoCard
      id="navigation"
      chip={{ kind: "component", name: "Navigation", from: "@k2b/ui" }}
      description="One live navigation model inline and in a sheet. Select the project: its parent stays strong while the child is active. Other container labels use secondary ink; status colors and unmarked rows keep their own appearance."
      code={`const navigation = createNavigation({\n  items: () => [{\n    id: "projects", label: "Projects", context: active() === "work",\n    children: [{ id: "work", label: "Work", action: "work", active: active() === "work" }],\n  }],\n  onAction: id => setActive(id),\n});\n<Navigation navigation={navigation} label="Workspace" />`}
    >
      <div class="flex flex-col gap-3 max-w-xl">
        <Button onClick={() => void open()}>Open menu sheet</Button>
        <p>Selected: {active()}</p>
        <Navigation navigation={navigation} label="Inline workspace" />
      </div>
    </DemoCard>
  );
}

export function BottomSheetDemo() {
  const open = () =>
    dialogCore.open<void>((close, context) => {
      const [name, setName] = createSignal("");
      context.setDismissHandler(async () => {
        if (await confirmDiscardIfDirty(() => name().length > 0)) close();
      });
      return (
        <BottomSheet onDismiss={context.requestDismiss}>
          <BottomSheet.Header
            title="Edit a draft"
            subtitle="Drag the handle, press Escape or use Close."
            close={() => void context.requestDismiss()}
          />
          <BottomSheet.Body>
            <TextInput label="Draft name" value={name} onValueChange={setName} />
          </BottomSheet.Body>
          <BottomSheet.Footer>
            <Button variant="secondary" onClick={() => void context.requestDismiss()}>
              Close
            </Button>
            <Button onClick={() => close()}>Save draft</Button>
          </BottomSheet.Footer>
        </BottomSheet>
      );
    }, bottomSheetOptions);
  const openDecision = () =>
    dialogCore.open<void>(
      (close, context) => (
        <BottomSheet onDismiss={context.requestDismiss}>
          <BottomSheet.Header title="Apply changes?" />
          <BottomSheet.Body>These changes will be visible to everyone in the workspace.</BottomSheet.Body>
          <BottomSheet.Footer>
            <Button variant="secondary" onClick={() => close()}>
              Cancel
            </Button>
            <Button onClick={() => close()}>Apply changes</Button>
          </BottomSheet.Footer>
        </BottomSheet>
      ),
      bottomSheetAdaptiveOptions,
    );
  const folders = [
    "General",
    "Offers",
    "Archive 2025",
    "Pictures",
    "Accounting",
    "Drafts",
    "Forms",
    "Graphics",
    "Inventory",
    "Planning",
    "Customers",
    "Marketing",
    "Fairs",
    "Press",
    "Projects",
    "Invoices",
    "Travel",
    "Training",
    "Contracts",
    "Templates",
    "Website",
    "Workshop",
  ];
  const openPicker = () =>
    dialogCore.open<void>(
      (close, context) => (
        <BottomSheet detents onDismiss={context.requestDismiss}>
          <BottomSheet.Header title="Move to" subtitle="“Offer Example Ltd.pdf”" close={() => void context.requestDismiss()} />
          <BottomSheet.Body>
            <For each={folders}>
              {(folder) => (
                <Button variant="ghost" align="start" class="w-full" onClick={() => close()}>
                  <i class="ti ti-folder" aria-hidden="true" />
                  {folder}
                </Button>
              )}
            </For>
          </BottomSheet.Body>
          <BottomSheet.Footer>
            <Button variant="secondary" onClick={() => void context.requestDismiss()}>
              Cancel
            </Button>
            <Button onClick={() => close()}>Move</Button>
          </BottomSheet.Footer>
        </BottomSheet>
      ),
      bottomSheetAdaptiveOptions,
    );
  return (
    <DemoCard
      id="bottom-sheet"
      chip={{ kind: "component", name: "BottomSheet", from: "@k2b/ui" }}
      description="A bottom-edge sheet that follows the finger, with guarded dismissal; a short decision that becomes a centered dialog from tablet width; and a long picker with detents that opens at half height. Drag the handle, the header, or the list."
      code={`dialogCore.open((close, context) => <BottomSheet onDismiss={context.requestDismiss}>\n  <BottomSheet.Header title="Details" close={context.requestDismiss} />\n  <BottomSheet.Body>Content</BottomSheet.Body>\n</BottomSheet>, bottomSheetOptions);

// A decision switches in place from sheet to dialog at 64rem.
dialogCore.open((close, context) => (
  <BottomSheet onDismiss={context.requestDismiss}>
    <BottomSheet.Header title="Apply changes?" />
    <BottomSheet.Body>These changes will be visible to everyone in the workspace.</BottomSheet.Body>
    <BottomSheet.Footer>
      <Button variant="secondary" onClick={() => close()}>Cancel</Button>
      <Button onClick={() => close()}>Apply changes</Button>
    </BottomSheet.Footer>
  </BottomSheet>
), bottomSheetAdaptiveOptions);`}
    >
      <Button onClick={() => void open()}>Open bottom sheet</Button>
      <Button onClick={() => void openDecision()}>Open sheet or dialog</Button>
      <Button onClick={() => void openPicker()}>Open with detents</Button>
    </DemoCard>
  );
}

const phoneTabs: TabBarItem[] = [
  { id: "start", label: "Start", icon: "ti ti-home", href: "#mobile-shell", current: true },
  { id: "tasks", label: "Tasks", icon: "ti ti-checkbox", href: "#mobile-shell" },
  { id: "contacts", label: "Contacts", icon: "ti ti-address-book", href: "#mobile-shell" },
  { id: "settings", label: "Settings", icon: "ti ti-settings", href: "#mobile-shell" },
];

const phoneTasks = ["Call the venue about Friday", "Send the signed offer", "Order name badges", "Book the train to Leipzig"];

/**
 * A mounted MobileShell takes over the whole document's scrolling and gestures, so the catalog shows its parts in a
 * phone-sized frame: the header, one scrolling body, and the tab bar.
 */
export function MobileShellDemo() {
  return (
    <DemoCard
      id="mobile-shell"
      chip={[
        { kind: "component", name: "MobileShell", from: "@k2b/ui" },
        { kind: "component", name: "TabBar", from: "@k2b/ui" },
      ]}
      description="The parts of a phone app frame in a 390 px frame: a header with Back, one scrolling body, and the tab bar. MobileShell itself is the page layout, so this catalog page does not mount it. The header renders the page's h1, as it does in an app."
      code={`<MobileShell
  header={<MobileShell.Header title="Tasks" back={{ href: "/pwa/", label: "Start" }} />}
  footer={<TabBar label="App" items={tabs} />}
>
  <TaskRows />
</MobileShell>`}
    >
      <div class="ui-phone-frame">
        <MobileShell.Header title="Tasks" back={{ href: "#mobile-shell", label: "Start" }} />
        <ol class="ui-phone-frame__body">
          <For each={phoneTasks}>{(task) => <li>{task}</li>}</For>
        </ol>
        <TabBar label="Phone app" items={phoneTabs.map((item) => ({ ...item, current: item.id === "tasks" }))} />
      </div>
    </DemoCard>
  );
}

export function TabBarDemo() {
  return (
    <DemoCard
      id="tab-bar"
      chip={{ kind: "component", name: "TabBar", from: "@k2b/ui" }}
      description="Up to five native links with an icon above each label; the open page carries aria-current. Flat by default, or rounded with the floating variant; its host places it and keeps content clear."
      code={`const tabs = [
  { id: "start", label: "Start", icon: "ti ti-home", href: "/pwa/", current: true },
  { id: "tasks", label: "Tasks", icon: "ti ti-checkbox", href: "/pwa/spaces" },
];

<TabBar label="App" items={tabs} />
<TabBar variant="floating" label="App" items={tabs} />`}
    >
      <div class="ui-phone-frame" data-size="bar">
        <TabBar label="Phone app" items={phoneTabs} />
      </div>
      <div class="ui-phone-frame p-3" data-size="bar">
        <TabBar variant="floating" label="Floating app navigation" items={phoneTabs} />
      </div>
    </DemoCard>
  );
}

const platforms: { value: InstallationPlatform; label: string }[] = [
  { value: "apple-mobile", label: "iPhone" },
  { value: "apple-browser", label: "iOS Chrome" },
  { value: "apple-in-app", label: "In an app" },
  { value: "android", label: "Android" },
  { value: "android-samsung", label: "Samsung" },
  { value: "apple-desktop", label: "Mac" },
  { value: "generic", label: "Other" },
];

/** A fixed installation state per platform; a real page uses createInstallPrompt() in the browser. */
const previewPrompt = (platform: InstallationPlatform): InstallPrompt => ({
  platform,
  installed: () => false,
  canPrompt: () => false,
  busy: () => false,
  requested: () => false,
  failed: () => false,
  install: async () => {},
});

export function InstallGuideDemo() {
  const [platform, setPlatform] = createSignal<InstallationPlatform>("apple-mobile");
  return (
    <DemoCard
      id="install-guide"
      chip={{ kind: "component", name: "InstallGuide", from: "@k2b/ui" }}
      description="Installation guidance for the browser in use: the browser's own dialog where it offers one, otherwise the steps for iPhone and iPad, Android, Safari on a Mac, or other browsers. Samsung Internet gets a link to Chrome, because Android may block the apps it installs. Inside another app, which cannot install, a warning to open the page in Safari or the browser and a link to copy."
      code={`const install = createInstallPrompt();
<InstallGuide appName="Northwind" install={install} url={location.href} />`}
    >
      <div class="ui-install-guide-demo">
        <PreviewChoice label="Variant" options={platforms} value={platform()} onChange={setPlatform} />
        <Show keyed when={platform()}>
          {(current) => <InstallGuide appName="Northwind" install={previewPrompt(current)} url="https://cloud.example/pwa/" />}
        </Show>
      </div>
    </DemoCard>
  );
}

export function QrScannerDemo() {
  const [scanning, setScanning] = createSignal(false);
  const [result, setResult] = createSignal<string>();
  const [problem, setProblem] = createSignal<string>();
  return (
    <DemoCard
      id="qr-scanner"
      chip={{ kind: "component", name: "QrScanner", from: "@k2b/ui" }}
      description="Scans a QR code with the rear camera. The host accepts or rejects each decoded text; a rejected code turns the frame red. Camera images stay on the device."
      code={`<QrScanner
  instructions="Point the camera at the pairing code."
  onResult={(text) => parsePairingLink(text) !== undefined}
  onStop={() => setScanning(false)}
  onError={(reason) => showPasteField(reason)}
/>`}
    >
      <div class="ui-qr-scanner-demo">
        <Show
          when={scanning()}
          fallback={
            <Button
              onClick={() => {
                setResult(undefined);
                setProblem(undefined);
                setScanning(true);
              }}
            >
              Start camera
            </Button>
          }
        >
          <QrScanner
            onResult={(text) => {
              setResult(text);
              setScanning(false);
              return true;
            }}
            onStop={() => setScanning(false)}
            onError={(reason) => {
              setScanning(false);
              setProblem(
                {
                  denied: "Camera access is off.",
                  "no-camera": "No camera was found.",
                  "in-use": "The camera is busy or could not start.",
                  unavailable: "The camera could not start.",
                }[reason],
              );
            }}
          />
          <Button variant="secondary" onClick={() => setScanning(false)}>
            Stop camera
          </Button>
        </Show>
        <Show when={result()}>{(text) => <p>Scanned: {text()}</p>}</Show>
        <Show when={problem()}>{(text) => <p role="alert">{text()}</p>}</Show>
      </div>
    </DemoCard>
  );
}
