import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";

const root = mkdtempSync(resolve(tmpdir(), "k2b-ui-messages-tests-"));
registerSsrTestPlugin({ dev: true, rootDir: root });

process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const catalogs = {
  MapView: (await import("../content/map-view-messages")).checkMapViewMessages,
  MapDialog: (await import("../content/map-dialog-messages")).checkMapDialogMessages,
  Shortcut: (await import("./shortcut-messages")).checkShortcutMessages,
  TableOfContents: (await import("../layout/table-of-contents-messages")).checkTableOfContentsMessages,
  Ui: (await import("./messages")).checkUiMessages,
  Chart: (await import("../content/chart-messages")).checkChartMessages,
  Chat: (await import("../chat/chat-messages")).checkChatMessages,
  Install: (await import("../feedback/install-messages")).checkInstallMessages,
  Qr: (await import("../inputs/qr-messages")).checkQrMessages,
  Emoji: (await import("../inputs/emoji/emoji-messages")).checkEmojiMessages,
  Signature: (await import("../inputs/signature-messages")).checkSignatureMessages,
  FileBrowser: (await import("../content/file-browser-messages")).checkFileBrowserMessages,
  FileView: (await import("../content/file-view-messages")).checkFileViewMessages,
  FileList: (await import("../content/file-list-messages")).checkFileListMessages,
  FileInput: (await import("../inputs/file-input-messages")).checkFileInputMessages,
  DragAndDrop: (await import("../actions/drag-and-drop-messages")).checkDragAndDropMessages,
  SortableList: (await import("../actions/sortable-list-messages")).checkSortableListMessages,
  SortableKeyboard: (await import("../actions/sortable-keyboard")).checkSortableKeyboardMessages,
  DragKeyboard: (await import("../actions/drag-and-drop-keyboard")).checkDragKeyboardMessages,
  DropOverlay: (await import("../actions/drop-overlay-view")).checkDropOverlayMessages,
  FileDrop: (await import("../inputs/file-drop-messages")).checkFileDropMessages,
  Pdf: (await import("../content/pdf-messages")).checkPdfMessages,
  MarkdownInfoBlock: (await import("../content/markdown-info-block-messages")).checkMarkdownInfoBlockMessages,
  MarkdownReference: (await import("../content/markdown-reference-messages")).checkMarkdownReferenceMessages,
  MarkdownToolbar: (await import("../inputs/markdown/toolbar-messages")).checkMarkdownToolbarMessages,
  MarkdownEditor: (await import("../inputs/markdown/editor-messages")).checkMarkdownEditorMessages,
  MarkdownSelectionToolbar: (await import("../inputs/markdown/MarkdownSelectionToolbar")).checkSelectionMessages,
  Quote: (await import("../content/quote-messages")).checkQuoteMessages,
  Settings: (await import("../layout/settings-messages")).checkSettingsMessages,
  Panes: (await import("../layout/panes-messages")).checkPanesMessages,
  FloatingWindow: (await import("../layout/floating-window-messages")).checkFloatingWindowMessages,
  DataTable: (await import("../content/data-table-messages")).checkDataTableMessages,
  FlowAmount: (await import("../content/flow-amount-messages")).checkFlowAmountMessages,
  BalanceSummary: (await import("../content/balance-summary-messages")).checkBalanceSummaryMessages,
  Budget: (await import("../surfaces/budget-messages")).checkBudgetMessages,
  StatCell: (await import("../surfaces/stat-cell-messages")).checkStatCellMessages,
  Lightbox: (await import("../content/lightbox-messages")).checkLightboxMessages,
  ThumbnailStrip: (await import("../content/thumbnail-strip-messages")).checkThumbnailStripMessages,
  Prompt: (await import("../feedback/prompt-messages")).checkPromptMessages,
  Calendar: (await import("../content/calendar-messages")).checkCalendarMessages,
  Timeline: (await import("../content/timeline-messages")).checkTimelineMessages,
  Activity: (await import("../content/activity-messages")).checkActivityMessages,
  Viewport: (await import("../content/viewport-messages")).checkViewportMessages,
  Select: (await import("../inputs/select-messages")).checkSelectMessages,
  RichSelect: (await import("../inputs/rich-select-messages")).checkRichSelectMessages,
  Completion: (await import("../inputs/completion-messages")).checkCompletionMessages,
  Tag: (await import("../inputs/tag-messages")).checkTagMessages,
  Input: (await import("../inputs/input-messages")).checkInputMessages,
  Suggestion: (await import("../inputs/suggestion-messages")).checkSuggestionMessages,
  DateInput: (await import("../inputs/date-input-messages")).checkDateInputMessages,
  PeriodPicker: (await import("../inputs/period-picker-messages")).checkPeriodPickerMessages,
  Icon: (await import("../inputs/icon-messages")).checkIconMessages,
  Template: (await import("../inputs/template-messages")).checkTemplateMessages,
  Avatar: (await import("../surfaces/avatar-messages")).checkAvatarMessages,
  DetailPanel: (await import("../layout/detail-panel-messages")).checkDetailPanelMessages,
  Section: (await import("../surfaces/section-messages")).checkSectionMessages,
  DetailSections: (await import("../layout/detail-sections-messages")).checkDetailSectionMessages,
  Resource: (await import("../surfaces/resource-messages")).checkResourceMessages,
  Pagination: (await import("../content/pagination-messages")).checkPaginationMessages,
  CodeDiff: (await import("../content/code-diff-messages")).checkCodeDiffMessages,
  StructuredData: (await import("../content/structured-data-messages")).checkStructuredDataMessages,
  LogEntries: (await import("../content/log-entries-messages")).checkLogEntriesMessages,
  Docs: (await import("../content/docs-messages")).checkDocsMessages,
  Workspace: (await import("../layout/workspace-messages")).checkWorkspaceMessages,
  Toast: (await import("../feedback/toast-messages")).checkToastMessages,
  Spotlight: (await import("../actions/spotlight-messages")).checkSpotlightMessages,
  PanelDialog: (await import("../layout/panel-dialog-messages")).checkPanelDialogMessages,
  Toolbar: (await import("../actions/toolbar-messages")).checkToolbarMessages,
  Command: (await import("../actions/command-messages")).checkCommandMessages,
  Filter: (await import("../actions/filter-messages")).checkFilterMessages,
  RenderError: (await import("../internal/render-error-messages")).checkRenderErrorMessages,
  Feed: (await import("../content/feed-messages")).checkFeedMessages,
  Video: (await import("../content/video-messages")).checkVideoMessages,
  RangePicker: (await import("../content/range-picker-messages")).checkRangePickerMessages,
  V2Date: (await import("../v2/date-messages")).checkDateMessages,
  V2Workspace: (await import("../v2/workspace-messages")).checkWorkspaceMessages,
  V2Rail: (await import("../v2/rail-messages")).checkRailMessages,
  Refresh: (await import("../layout/refresh-messages")).checkRefreshMessages,
  Setting: (await import("../v2/setting-messages")).checkSettingMessages,
  V2Tree: (await import("../v2/tree-messages")).checkTreeMessages,
  V2Controls: (await import("../v2/control-messages")).checkControlMessages,
  V2Now: (await import("../v2/now-line")).checkNowMessages,
  V2Unsaved: (await import("../v2/unsaved-messages")).checkUnsavedMessages,
  V2Selection: (await import("../v2/selection-messages")).checkSelectionMessages,
  V2Progress: (await import("../v2/progress-messages")).checkProgressMessages,
  V2Pager: (await import("../v2/pager-messages")).checkPagerMessages,
  V2Steps: (await import("../v2/steps-messages")).checkStepsMessages,
  V2RowBox: (await import("../v2/row-box-messages")).checkRowBoxMessages,
};

describe("@k2b/ui message catalogs", () => {
  for (const [family, check] of Object.entries(catalogs)) {
    test(`${family} keeps every shipped locale complete`, () => {
      expect(check()).toEqual([]);
    });
  }
});
