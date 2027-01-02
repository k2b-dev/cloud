import { catalogContexts } from "./context";

export type UiCatalogScope = "portable" | "cloud";

export type UiCatalogPage = {
  slug: string;
  title: string;
  icon: string;
  summary: string;
};

export type UiCatalogEntry = {
  id: string;
  section: UiCatalogSectionId;
  sectionTitle: string;
  order: number;
  scope: UiCatalogScope;
  packageName: "@k2b/ui" | "@k2b/cloud";
  page: UiCatalogPage;
  context: string;
};

export type UiCatalogSection = {
  id: UiCatalogSectionId;
  title: string;
  count: number;
  scope: UiCatalogScope;
};

const page = (slug: string, title: string, icon: string, summary: string): UiCatalogPage => ({
  slug,
  title,
  icon,
  summary,
});

const portableAiPages: UiCatalogPage[] = [
  {
    slug: "chat",
    title: "Chat",
    icon: "ti ti-messages",
    summary: "Controlled chat timeline, composer, messages, activities, attachments, and model selection.",
  },
  {
    slug: "context-usage",
    title: "Context usage",
    icon: "ti ti-chart-donut",
    summary: "Compact, accessible token and context-window usage disclosure for any AI workflow.",
  },
];

const portableSections = [
  {
    id: "ai",
    title: "AI",
    icon: "ti ti-sparkles",
    pages: portableAiPages,
  },
  {
    id: "input",
    title: "Inputs",
    icon: "ti ti-forms",
    pages: [
      page("text", "TextInput", "ti ti-cursor-text", "Text, search, password, multiline, Markdown, and AI-marked field modes."),
      page("number", "NumberInput", "ti ti-number", "Bounded and formatted numeric input with steppers and clear state."),
      page("boolean", "Boolean inputs", "ti ti-toggle-right", "Switch, checkbox, and descriptive checkbox-card controls."),
      page("select", "Selection controls", "ti ti-list-check", "Single, multi, and compact controlled selection."),
      page(
        "field-suggestion",
        "Field suggestions",
        "ti ti-sparkles",
        "A proposed value inside an empty field that only becomes the value when someone accepts it, with Accept all for a group.",
      ),
      page(
        "rich-select",
        "RichSelect",
        "ti ti-list-details",
        "Dropdown picker whose rows explain each choice, with an optional preview of the consequences.",
      ),
      page("choice-chips", "ChoiceChips", "ti ti-circle-dot", "A labeled row of quick single choices that scrolls instead of wrapping."),
      page("choice-list", "ChoiceList", "ti ti-list", "Visible radio choices as cards with explanations or compact framed rows."),
      page("color-choices", "ColorChoices", "ti ti-palette", "A labeled single choice from a fixed palette of named colour swatches."),
      page("icon-choices", "IconChoices", "ti ti-icons", "A labeled single choice from a few named icons."),
      page(
        "autocomplete-select",
        "AutocompleteSelect",
        "ti ti-input-search",
        "Keyboard-first controlled selection with authoritative asynchronous matching.",
      ),
      page("combobox", "Combobox", "ti ti-list-search", "Consume-and-clear suggestions for commands and entity selection."),
      page("tags", "TagsInput", "ti ti-tags", "Comma-separated tag entry in one editable field, deduplicated on commit."),
      page("tag-editor", "Tag editing", "ti ti-tag", "Reusable tag presentation, entity management, and assignment composition."),
      page("date-picker", "Date pickers", "ti ti-calendar", "Date, date-time, and date-range selection with explicit timezone handling."),
      page("period-picker", "PeriodPicker", "ti ti-calendar-stats", "One control for the period a view shows: presets and a custom range."),
      page("time-input", "TimeInput", "ti ti-clock", "A clock time alone as HH:mm, typed short, with a minute step and bounds."),
      page("color", "ColorInput", "ti ti-palette", "Native color selection with controlled value and optional transparency."),
      page("pin", "PinInput", "ti ti-password", "Grouped one-time-code entry with paste and arrow-key navigation."),
      page(
        "slider",
        "Slider",
        "ti ti-adjustments-horizontal",
        "Range input with value and reset beside the track or label, and an optional centered scale.",
      ),
      page(
        "choice-slider",
        "ChoiceSlider",
        "ti ti-adjustments-alt",
        "A slider over a few named stops with a fixed description line and unavailable stops, and its indicator for triggers.",
      ),
      page("icon", "IconInput", "ti ti-icons", "Searchable controlled icon selection."),
      page("image", "ImageInput", "ti ti-photo", "Controlled image selection, preview, transform, and removal."),
      page(
        "image-cropper",
        "ImageCropper",
        "ti ti-crop",
        "Direct-manipulation crop, resize, and rotation with free or fixed aspect ratios.",
      ),
      page("emoji-picker", "EmojiPicker", "ti ti-mood-smile", "Emoji search in English and German, recently used emoji, and skin tones."),
      page("signature", "SignatureInput", "ti ti-signature", "Draw with finger, pen, or mouse, or type the name, as an SVG value."),
      page(
        "dictation",
        "Dictation",
        "ti ti-microphone",
        "Live dictation with a bar in place of the controls, its notices, and a source contract.",
      ),
      page("qr-scanner", "QrScanner", "ti ti-qrcode", "Camera QR scanning with host validation and explicit camera errors."),
      page("file-dropzone", "FileDropzone", "ti ti-cloud-upload", "Accessible click and drag file selection with validation state."),
      page(
        "file-drop-target",
        "FileDropTarget",
        "ti ti-drag-drop",
        "Whole-area file drops with a calm overlay, nested targets, and dialog precedence.",
      ),
      page(
        "text-editor",
        "TextEditor",
        "ti ti-table",
        "Markdown editing with directly editable tables and application-supplied collaboration.",
      ),
      page("markdown-editor", "MarkdownEditor", "ti ti-markdown", "Standalone controlled Markdown editing with native textarea behavior."),
      page(
        "autocomplete",
        "AutocompleteEditor",
        "ti ti-sparkles",
        "Completion-aware editing for mentions, formulas, and custom suggestions.",
      ),
    ],
  },
  {
    id: "actions",
    title: "Actions",
    icon: "ti ti-click",
    pages: [
      page(
        "buttons",
        "Buttons",
        "ti ti-hand-click",
        "Semantic buttons, quiet link actions, and icon buttons with stable loading behavior.",
      ),
      page("copy-remove", "Copy and remove", "ti ti-copy", "Focused clipboard feedback and destructive icon actions."),
      page("menus", "Menus", "ti ti-menu-2", "Dropdown and context menus with keyboard and viewport behavior."),
      page(
        "command-menu",
        "CommandMenu",
        "ti ti-slash",
        "One list of commands for a composer's slash menu, its “+” button, and a chip, with second lists.",
      ),
      page("gestures", "GestureMenu", "ti ti-hand-finger", "Swipe, double-tap, and long-press shortcuts into an element's menu."),
      page(
        "drag-and-drop",
        "Drag and drop",
        "ti ti-drag-drop-2",
        "Drag rows, tasks, and paragraphs onto targets or a drop overlay, with hold-then-drag on touch and a keyboard path.",
      ),
      page(
        "sortable-list",
        "SortableList",
        "ti ti-grip-vertical",
        "Reorder rows and move cards between board columns, by pointer, touch, or keyboard.",
      ),
      page("filters", "Filters", "ti ti-filter", "Section-aware single and multi-select filtering."),
      page("segmented-control", "SegmentedControl", "ti ti-layout-grid", "A controlled radio-group toolbar with roving focus."),
      page("tabs", "Tabs", "ti ti-folders", "Accessible controlled peer views with compositional or data-driven items."),
      page("disclosure", "Disclosure", "ti ti-chevron-down", "Native optional-detail disclosure with controlled and uncontrolled state."),
      page(
        "toolbar",
        "Toolbar",
        "ti ti-tools",
        "Semantic action groups, floating selection actions, priority overflow, and keyboard hints.",
      ),
      page("spotlight", "Spotlight search", "ti ti-search", "Portable search launchers and keyboard shortcut behavior."),
    ],
  },
  {
    id: "layout",
    title: "Layout",
    icon: "ti ti-layout",
    pages: [
      page("print", "Browser printing", "ti ti-printer", "Print readable content or an application export hint without clipping."),
      page(
        "workspace",
        "AppWorkspace",
        "ti ti-layout-sidebar",
        "Responsive application frame with navigation, ordered levels, detail, and drawer regions.",
      ),
      page(
        "detail-panel",
        "DetailPanel",
        "ti ti-info-circle",
        "Quiet contextual inspectors with compact identity, flat sections, and one scroll owner.",
      ),
      page(
        "discussion",
        "Discussion",
        "ti ti-messages",
        "Portable notes and comments with compact authorship, Markdown composition, and progressive actions.",
      ),
      page(
        "scroll-area",
        "ScrollArea",
        "ti ti-arrows-vertical",
        "A bounded scrollport that keeps content aligned as overflow appears and disappears.",
      ),
      page(
        "pull-to-refresh",
        "PullToRefresh",
        "ti ti-arrow-bar-to-down",
        "Touch pull, mouse drag, or wheel overscroll at the top of a list that runs one refresh.",
      ),
      page(
        "page-title",
        "PageTitle",
        "ti ti-chevron-left",
        "A page title with its way up, and Breadcrumbs for a folder path inside a dialog or panel.",
      ),
      page(
        "resize-separator",
        "ResizeSeparator",
        "ti ti-separator-vertical",
        "Keyboard and pointer resizing with application-owned size and optional collapse.",
      ),
      page("panes", "Panes", "ti ti-columns", "Controlled serializable tabs and nested split layouts."),
      page("overview", "AppOverview", "ti ti-home", "Application landing page with primary and supporting panels."),
      page("settings", "Settings", "ti ti-settings", "Settings pages, fields, ordered collections, and save state."),
      page("table-of-contents", "TableOfContents", "ti ti-list", "Native section links with a container or window scroll spy."),
      page("navigation", "Navigation", "ti ti-list", "Serializable navigation with native links and owner-local actions."),
      page("bottom-sheet", "BottomSheet", "ti ti-layout-bottombar", "Bottom-edge dialogs using the shared modal lifecycle."),
      page(
        "mobile-shell",
        "MobileShell",
        "ti ti-device-mobile",
        "Full-screen phone app frame with a header, one scroll area, a footer, and app touch rules.",
      ),
      page("tab-bar", "TabBar", "ti ti-layout-navbar", "Bottom navigation between a phone app's top-level pages."),
      page("panel-dialog", "PanelDialog", "ti ti-app-window", "Contained or floating composition for complex editors."),
      page(
        "floating-window",
        "FloatingWindow",
        "ti ti-window",
        "Movable, resizable windows that minimize to a bar, maximize over a scrim, and are a sheet on a phone.",
      ),
      page(
        "anchored-popover",
        "AnchoredPopover",
        "ti ti-message-2",
        "A card anchored to a control that keeps its side while open and is a bottom sheet on a phone.",
      ),
      page("person-popover", "PersonPopover", "ti ti-id-badge-2", "A card about one person with contact rows, a list, and actions."),
    ],
  },
  {
    id: "surfaces",
    title: "Surfaces",
    icon: "ti ti-layout-cards",
    pages: [
      page("utilities", "Theme and styles", "ti ti-palette", "Scoped styles plus configurable font and semantic color tokens."),
      page(
        "color",
        "Colors and selection",
        "ti ti-color-swatch",
        "Color style guidelines: when color carries meaning, the app color of a selected row, view, or filter, and what stays blue or neutral.",
      ),
      page(
        "elevation",
        "Layers and shadows",
        "ti ti-stack-2",
        "Four layers, one rule: content cards in the main content are islands with a soft shadow; lists, grids, panels, and controls stay flat.",
      ),
      page(
        "base-stylesheet",
        "Base stylesheet",
        "ti ti-file-type-css",
        "Classless styles that make a plain HTML page look like the components in light and dark.",
      ),
      page("paper", "Paper", "ti ti-square", "Neutral semantic grouping for application-owned content."),
      page(
        "section",
        "Section and Field",
        "ti ti-layout-rows",
        "One topic per card on a page, flat in a panel: named tones, a restricted marker, parts, states, and label-value fields.",
      ),
      page("empty-states", "Empty states", "ti ti-box-off", "Illustrated empty states, inline recovery, loading and missing pages."),
      page(
        "cards",
        "Cards and identity",
        "ti ti-id",
        "Links, element cards that keep their size in every state, and portable avatar identity.",
      ),
      page("avatar-stack", "AvatarStack", "ti ti-users", "Overlapping faces that open the full list of people."),
      page("details", "Description list", "ti ti-list-details", "Semantic responsive key-value details with optional actions."),
      page("progress", "Progress", "ti ti-progress", "Determinate progress in compact sizes and semantic tones, and budgets."),
      page("change-list", "ChangeList", "ti ti-list-check", "Pending changes before saving, one line each, with tone icons."),
      page("stats", "Statistics", "ti ti-chart-bar", "Labeled values, context, accents, trends, and grids."),
      page(
        "observability",
        "Operational surfaces",
        "ti ti-activity",
        "Panel headers, data panels, notices, ranges, and status vocabulary.",
      ),
    ],
  },
  {
    id: "feedback",
    title: "Feedback",
    icon: "ti ti-message-circle",
    pages: [
      page("blocks", "Notices and inline guidance", "ti ti-info-circle", "Persistent findings and quiet contextual guidance."),
      page("badges", "Status badges", "ti ti-status-change", "Semantic status presentation in chip, dot, and text forms."),
      page(
        "toast",
        "Toast",
        "ti ti-bell",
        "Scoped transient feedback with updates, actions, and dismissal, plus screen-reader announcements.",
      ),
      page(
        "moved-hint",
        "MovedHint",
        "ti ti-arrow-move-right",
        "A one-time anchored hint, kept for existing apps; new screens redirect a moved path instead.",
      ),
      page("tooltip", "Tooltip", "ti ti-message", "Concise accessible hints with viewport-aware positioning."),
      page(
        "hover-card",
        "HoverCard",
        "ti ti-message-2",
        "A larger hint with a path, facts, or a small graphic beside its control; a sheet on a phone.",
      ),
      page(
        "hover-preview",
        "HoverPreview",
        "ti ti-id-badge-2",
        "A card beside a list row or item that a resting mouse opens without opening the item.",
      ),
      page("prompts", "Prompts", "ti ti-forms", "Alert, confirmation, search, form, and custom dialog flows."),
      page("install-guide", "InstallGuide", "ti ti-download", "Platform-aware guidance to install the current page as an app."),
    ],
  },
  {
    id: "content",
    title: "Content",
    icon: "ti ti-file-description",
    pages: [
      page("map-view", "MapView", "ti ti-map", "Server-rendered places and routes with a progressively loaded map image."),
      page(
        "map-dialog",
        "MapTile and MapDialog",
        "ti ti-map-2",
        "A still map tile that opens the full map with list, details and navigation.",
      ),
      page("kbd", "Kbd", "ti ti-keyboard", "Accessible platform and locale aware shortcut caps."),
      page("label-chip", "LabelChip", "ti ti-tag", "Control names inside running text."),
      page("match-text", "MatchText", "ti ti-highlight", "Search matches marked in a result's name or path."),
      page("steps", "Steps", "ti ti-list-numbers", "Ordered instructions with accent numbers."),
      page("charts", "Charts", "ti ti-chart-line", "Typed responsive charts and interactive state timelines."),
      page("money", "Money", "ti ti-coin", "Amounts that show their direction, turquoise in and violet out, and balance rows."),
      page("tables", "DataTable", "ti ti-table", "Basic records and professional panels with search, filters, actions, and pagination."),
      page("calendar", "Calendar", "ti ti-calendar-month", "Controlled generic calendar navigation and items."),
      page(
        "timeline",
        "Timeline",
        "ti ti-timeline",
        "Time as a continuous filmstrip with folded nights and empty days, lanes, and loading at both ends.",
      ),
      page("pagination", "Pagination", "ti ti-arrow-right", "Server-friendly href pagination with compact page windows."),
      page("code", "Code", "ti ti-code", "Selectable source with language-aware highlighting and copy."),
      page("logs", "Logs", "ti ti-list-details", "Semantic timestamped log entries with structured metadata."),
      page("run-log", "RunLog", "ti ti-list-check", "A run's steps and output in one card, with a compact disclosure and stable height."),
      page(
        "virtual-feed",
        "VirtualFeed",
        "ti ti-timeline-event-text",
        "Long feeds and work lists that load as they scroll, keep the reading position to the pixel, and keep group headings in view.",
      ),
      page(
        "load-more",
        "LoadMore",
        "ti ti-arrow-bar-to-down",
        "The edge of a list that loads more by itself, with a button, the busy state, and Try again in one steady row.",
      ),
      page(
        "message-rows",
        "Message rows",
        "ti ti-message-2",
        "Grouped conversation messages with safe Markdown, quotes, reactions, threads, and attachments that never move the layout.",
      ),
      page("reaction-bar", "ReactionBar", "ti ti-mood-plus", "Emoji reactions with counts, names, and an optional picker anchor."),
      page("structured-data", "Structured data", "ti ti-braces", "Formatted and raw JSON-like data disclosure."),
      page("media", "Media previews", "ti ti-photo", "Image lightboxes, video, PDF previews, and zoomable content."),
      page("files", "Files", "ti ti-folders", "Generic file trees, browser composition, and content-aware previews."),
      page("template-editor", "Template editor", "ti ti-template", "HTML and Liquid editing, sandboxed preview, and sample data."),
      page("docs", "Documentation", "ti ti-book", "In-product documentation layout and prose primitives."),
      page("markdown", "Markdown", "ti ti-markdown", "Trusted rendered HTML and controlled Markdown editing."),
      page(
        "intl",
        "Locale and formatting",
        "ti ti-language",
        "Inherited render locale with unstyled semantic number, currency, and date formatters.",
      ),
    ],
  },
  {
    id: "widgets",
    title: "Widgets",
    icon: "ti ti-layout-dashboard",
    pages: [
      {
        slug: "composition",
        title: "Widget composition",
        icon: "ti ti-layout-dashboard",
        summary: "Portable dashboard blocks composed from semantic data without application contracts.",
      },
    ],
  },
] as const;

export type UiCatalogSectionId = (typeof portableSections)[number]["id"] | "cloud";

const cloudPages: UiCatalogPage[] = [
  {
    slug: "assistant-chat",
    title: "Cloud assistant chat",
    icon: "ti ti-sparkles",
    summary: "Cloud AI messages and composer adapters bound to Cloud sessions, turns, tools, and attachments.",
  },
  {
    slug: "permissions",
    title: "Permissions and API keys",
    icon: "ti ti-lock-access",
    summary: "Cloud principals, resource permissions, entity search, and scoped API credentials.",
  },
  {
    slug: "dashboard-widgets",
    title: "Cloud dashboard widgets",
    icon: "ti ti-api-app",
    summary: "The Cloud endpoint contract that feeds portable widget presentation components.",
  },
  {
    slug: "resource-picker",
    title: "Cloud resource picker",
    icon: "ti ti-cloud-search",
    summary: "Choose a permission-filtered Cloud resource through Universal Search and keep its stable reference.",
  },
  {
    slug: "file-chooser",
    title: "Cloud file chooser",
    icon: "ti ti-paperclip",
    summary: "Add files from this device or from any Cloud app that offers files, and save copies into apps such as Files.",
  },
  {
    slug: "approvals",
    title: "Cloud approvals",
    icon: "ti ti-shield-check",
    summary: "List and decide the signed-in person's open Action approvals for one app, one resource, or all apps.",
  },
  {
    slug: "capability-views",
    title: "Cloud capability views",
    icon: "ti ti-layout-cards",
    summary: "Draw an app's result, approval details, or search preview from checked blocks, with choices and drafts.",
  },
];

const entry = (
  section: UiCatalogSectionId,
  sectionTitle: string,
  page: UiCatalogPage,
  order: number,
  scope: UiCatalogScope,
): UiCatalogEntry => {
  const id = `${section}/${page.slug}`;
  const context = catalogContexts[id as keyof typeof catalogContexts];
  if (!context) throw new Error(`Missing explicit UI catalog context for ${id}`);
  return {
    id,
    section,
    sectionTitle,
    order,
    scope,
    packageName: scope === "portable" ? "@k2b/ui" : "@k2b/cloud",
    page,
    context,
  };
};

const portableEntries = portableSections.flatMap((section, sectionIndex) =>
  section.pages.map((page, pageIndex) => entry(section.id, section.title, page, (sectionIndex + 1) * 100 + pageIndex, "portable")),
);

const cloudEntries = cloudPages.map((page, pageIndex) => entry("cloud", "Cloud components", page, 1_000 + pageIndex, "cloud"));

export const uiCatalogEntries: UiCatalogEntry[] = [...portableEntries, ...cloudEntries];

export const uiCatalogSections: UiCatalogSection[] = [
  ...portableSections.map((section) => ({
    id: section.id,
    title: section.title,
    count: section.pages.length,
    scope: "portable" as const,
  })),
  {
    id: "cloud",
    title: "Cloud components",
    count: cloudPages.length,
    scope: "cloud",
  },
];

/**
 * Public implementation primitives that intentionally have no user-facing
 * catalog subject. Every entry needs a reason, and the catalog checker rejects
 * stale names, blank reasons, and overlap with live or documented-only exports.
 */
export const hiddenUiCatalogExports = {
  clampImageCropRect: "Low-level ImageCropper geometry primitive.",
  createFormState: "Low-level prompt form-state factory without a standalone visual contract.",
  dropdownPosition: "Low-level Dropdown geometry primitive.",
  formatChatTokens: "Low-level Chat.ContextUsage formatter.",
  getInitialImageCropRect: "Low-level ImageCropper geometry primitive.",
  imageCropRectToPixels: "Low-level ImageCropper geometry primitive.",
  normalizeImageCropRotation: "Low-level ImageCropper geometry primitive.",
  resizeImageCropAroundCenter: "Low-level ImageCropper geometry primitive.",
  rotateImageCropRight: "Low-level ImageCropper geometry primitive.",
} as const satisfies Record<string, string>;

/**
 * Public APIs that are part of a documented component contract but are not
 * sensible standalone visual demos. Coverage is explicit instead of being
 * inferred from arbitrary prose mentions.
 */
export const documentedOnlyUiCatalogExports = {
  CALENDAR_TIME_MAX_LANES: "Documented Calendar time-grid lane budget on the Calendar page (/en/ui/content/calendar).",
  MONTH_MAX_LANES: "Documented Calendar month lane budget on the Calendar page (/en/ui/content/calendar).",
  calendarReachesBeforeDay: "Documented server-safe Calendar helper on the Calendar page (/en/ui/content/calendar).",
  planCalendarSnapshot: "Documented server-side Calendar snapshot planner on the Calendar page (/en/ui/content/calendar).",
  resolvePeriod: "Server-side PeriodPicker resolution to inclusive days; documented on the PeriodPicker page (/en/ui/input/period-picker).",
  periodInstants: "Query bounds [from, to) for a resolved period in a time zone; documented on the PeriodPicker page.",
  parsePeriodValue: "Validation of stored or URL period values; documented on the PeriodPicker page.",
  periodContext: "Today and week start a period preset resolves against; documented on the PeriodPicker page.",
  periodDayCount: "Calendar day count of an inclusive period; documented on the PeriodPicker page.",
  formatPeriodDays: "The preset day label the PeriodPicker trigger shows; documented on the PeriodPicker page.",
  formatPeriodRange: "The explicit range label the PeriodPicker trigger shows; documented on the PeriodPicker page.",
  isPeriodDay: "Real calendar day key check used by parsePeriodValue; documented on the PeriodPicker page.",
  createTypedFields:
    "Asks typed dates and times before a button outside a form saves or the page is left; documented on the DatePicker page.",
  filterRows: "Search helper for complete table rows; documented in Search, groups, and order on the DataTable page.",
  sortRows: "Order helper for complete table rows by a typed column; documented on the DataTable page.",
  DETAILS_ICON: "The one Details icon class that DetailsToggle and AppWorkspace.Detail show; documented on the AppWorkspace page.",
  budgetState: "Documented BudgetList figures (total, over, free, level) on the Progress page (/en/ui/surfaces/progress).",
  progressBarParts: "Documented segmented ProgressBar geometry on the Progress page (/en/ui/surfaces/progress).",
  flowDirection: "Documented FlowAmount direction rule (in, out, none) on the Money page (/en/ui/content/money).",
  personColor: "Documented person color for avatars, cursors and comments in Colors and selection (/en/ui/surfaces/color).",
  PERSON_COLORS: "Documented person color palette in Colors and selection (/en/ui/surfaces/color).",
  PERSON_COLORS_DARK: "Documented dark-theme steps of the person colors in Colors and selection (/en/ui/surfaces/color).",
  personColorDark: "Documented person color for the dark theme in Colors and selection (/en/ui/surfaces/color).",
  personMarkColor: "Documented light-dark person color for marks on the page in Colors and selection (/en/ui/surfaces/color).",
  personMarkColorOf: "Documented mark color of a stored person hex in Colors and selection (/en/ui/surfaces/color).",
  markColorOf: "Documented mark color of a stored data color in Colors and selection (/en/ui/surfaces/color).",
  MapAttribution: "Linked credits for OpenMapTiles maps; documented with the host tile and glyph setup on the MapView page.",
  lightboxRenderers: "The text view a v2 Lightbox loads for text, Markdown and code; documented on the Media previews page.",
  mapAttribution: "Plain attribution data for custom map credits; documented on the MapView page.",
  mapStyle: "OpenMapTiles style builder requiring host tile and glyph templates; documented on the MapView page.",
  MapViewFrame: "Server-only geometry fallback; documented on the MapView page.",
  geoNavigationHref: "Navigation link into the device's maps app; documented on the MapTile and MapDialog page.",
  geoNavigationPlatform: "Platform choice for geoNavigationHref; documented on the MapTile and MapDialog page.",
  mapDialogOptions: "dialogCore options MapTile opens MapDialog with; documented on the MapTile and MapDialog page.",
  MAP_DIALOG_PARAM: "The URL parameter that names an open map dialog; documented on the MapTile and MapDialog page.",
  MapSnapshotError: "Typed browser capture failures; documented with MapView.snapshot on the MapView page.",
  MAP_SNAPSHOT_MAX_PIXELS: "Decoded pixel budget for browser map capture; documented on the MapView page.",
  truncateMiddle: "Documented ReferenceChip helper for shortening titles by whole graphemes.",
  REFERENCE_CHIP_MAX_CHARACTERS: "Documented ReferenceChip maximum visible title length.",
  prefersReducedMotion: "Documented OS and host preference helper in the Motion guide (/en/ui/motion).",
  segmentedGlide:
    "The glide of a segmented control an application draws itself; documented with SegmentedControl (/en/ui/actions/segmented-control).",
  attachSheetHandle: "Draggable, keyboard-operable handle for sheets with more than one height; documented on the BottomSheet page.",
  measureScrollFade: "Documented ScrollArea helper that measures a scrollport's fades at once for a reader in the same frame.",
  formatShortcut: "Documented Kbd formatter for plain text labels and spoken names.",
  matchParts: "Documented MatchText helper for hosts that render search matches in their own markup.",
  keyboardPlatform: "Documented Kbd platform detection for browser and server hosts.",
  keyboardPlatformScript:
    "Inline head script that names an Apple keyboard before the first paint; it renders nothing to demo, and the Kbd page and Actions and menus (/en/ui/v2/actions-and-menus) document it.",
  reconcileChatMentions: "Documented Chat composer helper for preserving reference ranges during external text edits.",
  matchesChatCommand: "Documented Chat composer helper that filters application-owned slash rows with the composer's own matching.",
  findNavigationItem: "Documented lookup for the latest enabled Navigation item.",
  parseSignature: "Documented server-side reader that rebuilds a submitted SignatureInput value.",
  ChartSnapshotView: "Documented prepared-chart surface composed by ChartExplorer.",
  ChartFilterControls: "Documented filter surface composed by ChartExplorerControls.",
  APP_WORKSPACE_DETAIL_DEFAULT: "Documented AppWorkspace detail sizing constant.",
  APP_WORKSPACE_DETAIL_MAX: "Documented AppWorkspace detail sizing constant.",
  APP_WORKSPACE_DETAIL_MIN: "Documented AppWorkspace detail sizing constant.",
  APP_WORKSPACE_DRAWER_DEFAULT: "Documented AppWorkspace drawer sizing constant.",
  APP_WORKSPACE_DRAWER_MAX: "Documented AppWorkspace drawer sizing constant.",
  APP_WORKSPACE_DRAWER_MIN: "Documented AppWorkspace drawer sizing constant.",
  APP_WORKSPACE_MAIN_MIN: "Documented AppWorkspace main-area sizing constant.",
  APP_WORKSPACE_MAIN_MIN_HEIGHT: "Documented AppWorkspace main-area sizing constant.",
  APP_WORKSPACE_PANE_DEFAULT: "Documented AppWorkspace pane sizing constant.",
  APP_WORKSPACE_PANE_MAX: "Documented AppWorkspace pane sizing constant.",
  APP_WORKSPACE_PANE_MIN: "Documented AppWorkspace pane sizing constant.",
  APP_WORKSPACE_SIDEBAR_COLLAPSED: "Documented AppWorkspace sidebar sizing constant.",
  APP_WORKSPACE_SIDEBAR_COLLAPSE_THRESHOLD: "Documented AppWorkspace sidebar sizing constant.",
  APP_WORKSPACE_SIDEBAR_DEFAULT: "Documented AppWorkspace sidebar sizing constant.",
  APP_WORKSPACE_SIDEBAR_MAX: "Documented AppWorkspace sidebar sizing constant.",
  APP_WORKSPACE_SIDEBAR_MIN: "Documented AppWorkspace sidebar sizing constant.",
  APP_WORKSPACE_SWITCHER_SEARCH_FROM: "Documented AppWorkspace switcher search threshold.",
  DEFAULT_ICON_GROUPS: "Documented default group set used by the IconInput demo.",
  DEFAULT_ICON_OPTIONS: "Documented default option set used by the IconInput demo.",
  DialogHeader: "Documented prompt composition helper.",
  DocInlineCode: "Documented inline member of the documentation component family.",
  DropdownItem: "Documented compositional child of Dropdown.",
  FileTree: "Documented child composed by the FileBrowserPanel demo.",
  MARKDOWN_CALLOUT_CLASSES: "Documented Markdown callout root and icon classes for non-Solid renderers.",
  MARKDOWN_CALLOUT_ICON_ATTRIBUTES: "Documented fixed callout icon SVG attributes for host sanitizers.",
  NOTICE_CARD_CLASSES: "Documented NoticeCard class contract for non-Solid renderers.",
  PANES_LAYOUT_VERSION: "Documented Panes serialization version.",
  abbreviations: "Documented completion dictionary used by editor examples.",
  activatePanesItem: "Documented pure Panes activation helper.",
  applyPanesIntent: "Documented programmatic Panes move and split helper.",
  appWorkspaceDetailElementId: "Documented AppWorkspace Detail DOM id helper for application controls.",
  appWorkspacePanelVariable: "Documented AppWorkspace panel-variable helper.",
  appWorkspaceResizeLimits: "Documented AppWorkspace resize helper.",
  canPreviewFile: "Documented FileView capability helper.",
  createCroppedImageCanvas: "Documented ImageCropper export helper.",
  createCroppedImageDataUrl: "Documented ImageCropper export helper.",
  createInstallPrompt: "Documented browser-only InstallGuide state; the server-rendered catalog shows fixed states instead.",
  createPanesLayout: "Documented Panes initial-layout helper.",
  createTemplateEditorPanesLayout: "Documented TemplateEditor layout helper.",
  findMarkdownInfoBlocks: "Documented MarkdownView info-block positions for renderers that scan Markdown themselves.",
  fitFloatingWindowRect: "Documented FloatingWindow geometry helper.",
  fileTypeOf: "Documented FileTypeIcon color-family resolver in the file browser guide.",
  formatFileViewSize: "Documented FileView metadata formatter.",
  getFileViewPreviewKind: "Documented FileView preview classifier.",
  isStructuredDataValue: "Documented StructuredDataPreview boundary validator.",
  parkWorkspaceDetailDrawers: "Documented host helper for parking AppWorkspace detail drawers.",
  installAppWorkspaceController: "Documented AppWorkspace resize-controller installer.",
  watchAppHostWidth: "Documented AppWorkspace host-width watcher for workspace chrome that script decides.",
  installationPlatform: "Documented InstallGuide platform classifier.",
  isPointInsideToast: "Documented toast interaction helper.",
  markdownInfoBlocks: "Documented MarkdownView info-block extension for renderers with their own marked instance.",
  markdownLinkReference: "Documented MarkdownView link classification for renderers with their own marked instance.",
  markdownReferenceIcon: "Documented reference-pill icon helper for renderers that build pills themselves.",
  markdownReferenceType: "Documented reference-pill type helper for renderers that build pills themselves.",
  markdownReferenceTypeLabel: "Documented reference-pill accessible type name for renderers that build pills themselves.",
  markdownTokenizer: "Documented MarkdownView tokenizer for renderers with their own marked instance and without info blocks.",
  markStandaloneLinks: "Documented MarkdownView standalone-link marker for renderers with their own marked instance.",
  normalizeAppWorkspaceLayoutState: "Documented AppWorkspace persisted-state helper.",
  isPanesItemVisible: "Documented Panes visibility helper.",
  observeMobileShell: "Documented MobileShell measurement helper for a shell rendered on the server without hydration.",
  openFileBrowser: "Documented imperative FileBrowserPanel opener.",
  openFloatingWindow: "Documented imperative FloatingWindow opener.",
  panelDialogFixedPanelClass: "Documented PanelDialog fixed-mode class helper.",
  panelDialogPanelClass: "Documented PanelDialog default class helper.",
  panelDialogWideOptions: "Documented PanelDialog wide-mode preset.",
  panelDialogWidePanelClass: "Documented PanelDialog wide-mode class helper.",
  panelDialogWorkspaceOptions: "Documented PanelDialog workspace-mode preset.",
  panelDialogWorkspacePanelClass: "Documented PanelDialog workspace-mode class helper.",
  parseAppWorkspaceLayoutState: "Documented AppWorkspace persisted-state parser.",
  parsePanesLayout: "Documented strict Panes persistence parser.",
  reconcilePanesLayout: "Documented Panes item reconciliation helper.",
  readSettingsError: "Documented Settings error-normalization helper.",
  renderMarkdownInfoBlock: "Documented MarkdownView info-block markup for renderers that scan Markdown themselves.",
  renderMarkdownLink: "Documented MarkdownView link markup for renderers that know more about a link than its URL.",
  renderSafeMarkdown: "Documented MarkdownView safe renderer.",
  resolveAppWorkspaceSidebarWidth: "Documented AppWorkspace sidebar-state helper.",
  afterPress: "Documented AppWorkspace helper that says when a press is over, to keep a list still while one of its rows is pressed.",
  attachResizeSeparator: "Documented ResizeSeparator installer for server-rendered markup.",
  resizePanesSplit: "Documented programmatic Panes resize helper.",
  safeAppWorkspacePanelId: "Documented AppWorkspace panel-id helper.",
  sameSettingValue: "Documented Settings dirty-state helper.",
  scanMarkdownInfoBlock: "Documented MarkdownView info-block grammar for renderers that scan Markdown themselves.",
  shouldCollapseAppWorkspaceSidebar: "Documented AppWorkspace responsive-state helper.",
  createDelayedLoading: "Documented Skeleton helper that shows loading shapes only after a delay and keeps them for a minimum.",
  suppressTextSelection: "Documented AppWorkspace helper that keeps a custom pointer drag from selecting page text.",
  syncThemeColor: "Documented MobileShell status-bar helper that changes the live document.",
  PAGE_TRAIL_EVENT: "Documented PageTitle window event that follows each published page trail.",
  followPageTrail: "Documented PageTitle helper that keeps server-rendered titles in step with a new trail.",
  installPageTitleController: "Documented PageTitle path-collapse controller for titles that never hydrate.",
  readPageTrail: "Documented PageTitle reader of the trail a host published.",
  setPageTrail: "Documented PageTitle publisher for a new trail after an in-page navigation.",
  usePageTrail: "Documented PageTitle accessor for the host's trail.",
} as const satisfies Record<string, string>;
