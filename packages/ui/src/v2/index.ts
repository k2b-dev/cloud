/**
 * `@k2b/ui/v2`: the second generation of `@k2b/ui`, built beside v1.
 *
 * **Provisional until the maintainer approves v2.** Names, props and styles may change in any release until then;
 * no application ships a v2 screen before its screen is approved against the mockup.
 *
 * - Styles: `@k2b/ui/v2.css`, everything below the root class `k2-ui`, in the `k2-` namespace beside v1's `k2b-`.
 * - Primitives own spacing, lines and type. They take no `class`, `style`, `size` or `gap`; free drawing belongs in
 *   `Canvas` only. The repository checks `v2-primitive-props`, `v2-app-layout-css` and `v2-no-ui-sdk-outside-ui`
 *   enforce this.
 */

export { parseSignature, type SignaturePngOptions, type SignatureValue, signatureToPng } from "../inputs/signature";
// spot illustrations above the sentence of a main page's Empty or Failed: a module of its own, so a page without one
// loads none of them
export { Illustration, type IllustrationName, type IllustrationProps } from "../internal/illustration";
// Typed dates and times that a button outside a `<form>` saves: it saves nothing while a field refuses its text.
export { createTypedFields, type TypedFields } from "../internal/typed-validity";
// The page's language, as in the rest of @k2b/ui, without the v1 entry: a v2 island imports it from here.
export { useLocale } from "../intl/locale";
export { type PageAccent, pageAccent } from "./accent";
// The floating bar of the actions on one thing, such as a search hit in its preview (look rule 12).
export { ActionBar, type ActionBarAction, type ActionBarProps } from "./action-bar";
// The bare address of a display form such as `"Berg, Anna" <anna@example.org>`, as an address field reads it.
export { addressOf } from "./addresses";
// News for assistive technology that the page shows nowhere as it happens (a run that changed its state).
export { announce } from "./announce";
export { type AttachOptions, attachWorkspace, attachWorkspaces, toggleWorkspaceSidebar } from "./attach";
export {
  type CollectionSelection,
  type CollectionSelectionValue,
  createCollectionSelection,
  type SelectionModifiers,
} from "./behavior/collection-selection";
// The page head's script that registers the popups' and drawers' custom properties before the first paint.
export { popupPropertiesScript } from "./behavior/popup-properties";
// The grip of a column a screen draws itself (a side panel in a Canvas): the seams' drag and keys, values in px.
export { type GripOptions, useGrip } from "./behavior/resize";
export type { RowsHandle, VirtualOptions, VirtualPaging } from "./behavior/virtual";
// An overview of tiles that the person arranges (the start page's widgets); a module of its own, so a page without a
// board loads none of its drag and drop.
export { Board, type BoardArrange, type BoardProps, type BoardSize, BoardSizes, type BoardTile } from "./board";
export { Button, type ButtonMutation, type ButtonProps } from "./button";
export { Calendar, type CalendarEvent, type CalendarProps } from "./calendar";
// Layer 1: the primitives.
export { Canvas, type CanvasProps } from "./canvas";
export type { ActionsColumn, CellAction, CellStatus, TableColumn } from "./cell-actions";
export { closeSide } from "./close-side";
export { Code, type CodeProps } from "./code";
export {
  CodeField,
  type CodeFieldCaret,
  type CodeFieldHandle,
  type CodeFieldInput,
  type CodeFieldPopup,
  type CodeFieldProps,
  type CodeOptionProps,
  type CodeTokenProps,
} from "./code-field";
export type { ColorGradient } from "./color-edit";
// the ground and the title of a box in a colour somebody chose, readable in both themes
export { type BoxTones, boxTones } from "./colors";
export { ColumnMenu, type ColumnMenuProps } from "./column-menu";
export { Combobox, type ComboboxProps } from "./combobox";
// Layer 2: components made of the primitives.
export {
  type ActivityEntry,
  CodeFigure,
  type CodeFigureProps,
  Digest,
  type DigestEntry,
  type DigestProps,
  Nav,
  type NavGroup,
  type NavItem,
  type NavProps,
  NavQuota,
  type NavQuotaProps,
  type NavSearch,
  NavTitle,
  type NavTitleProps,
  Notice,
  type NoticeProps,
  Path,
  type PathProps,
  type RecordFact,
  RecordHead,
  type RecordHeadProps,
  type RecordId,
  type RecordNote,
  type StatusFact,
  StatusRow,
  type StatusRowProps,
  type StatusShortcut,
  type Step,
  Steps,
  type StepsProps,
  type Tab,
  Tabs,
  type TabsProps,
} from "./components";
export {
  type CellValue,
  type Column,
  type Fact,
  FactGrid,
  type FactGridProps,
  Facts,
  type FactsProps,
  Hit,
  type HitProps,
  Inline,
  type InlineProps,
  List,
  type ListProps,
  MediaSplit,
  type MediaSplitProps,
  type OpenTarget,
  Prose,
  type ProseProps,
  Row,
  type RowAction,
  type RowLines,
  type RowProps,
  SectionBody,
  type SectionBodyProps,
  Table,
  type TableExpand,
  type TableGroup,
  type TableProps,
  type TableTree,
  Text,
  type TextProps,
  Tools,
  type ToolsProps,
  VisuallyHidden,
  type VisuallyHiddenProps,
} from "./content";
export {
  Check,
  type CheckProps,
  Choice,
  type ChoiceDetailedOption,
  type ChoiceDetailedProps,
  type ChoiceEnd,
  type ChoiceLine,
  type ChoiceOption,
  type ChoiceProps,
  CodeInput,
  type CodeInputProps,
  ColorInput,
  type ColorInputProps,
  Field,
  type FieldProps,
  ImageInput,
  type ImageInputProps,
  Input,
  type InputProps,
  type InputSend,
  Presets,
  type PresetsProps,
  Rating,
  type RatingProps,
  Select,
  type SelectOption,
  type SelectProps,
  type SelectSearchProps,
  Setting,
  type SettingProps,
  Slider,
  type SliderProps,
  TagsInput,
  type TagsInputProps,
} from "./controls";
// The deeds of a page that cannot be taken back, framed at its end.
export { type DangerItem, DangerZone, type DangerZoneProps } from "./danger-zone";
export {
  DateInput,
  type DateInputProps,
  DateTimeInput,
  type DateTimeInputProps,
  TimeInput,
  type TimeInputProps,
  type TypedFieldHandle,
} from "./date-controls";
// A month of days to pick one from (with a time for points in time); DateInput opens it.
export { DatePicker, type DatePickerProps } from "./date-picker";
export { DayBar, type DayBarProps, type DaySpan } from "./day-bar";
export { type DescribeV2Options, describeV2 } from "./describe";
// A settings form's values against what is stored, and the floating bar of its unsaved changes (look rule 12).
export { createDraft, type Draft, sameValue } from "./draft";
export { EmojiPicker, type EmojiPickerProps } from "./emoji-picker";
// A page that could not open: the code large, title, sentence and the ways out.
export { ErrorScreen, type ErrorScreenInviteProps, type ErrorScreenProps } from "./error-screen";
// the error fallback of every island: a module of its own, which loads no other part
export { Failed, type FailedProps } from "./failed";
// the head of a page that answers with a number: a module of its own, so a page without it loads none of it
export { type Figure, type FigureListProps, Figures, type FiguresProps } from "./figures";
// A place to drop or pick files, and the whole page as one: a module of its own
export { type DroppedFolders, FileDrop, type FileDropProps, FileDropTarget, type FileDropTargetProps } from "./file-drop";
// Lists people filter, sort and group: the statements of a `defineListQuery` declaration, and values that load.
export {
  choiceWords,
  FilterBar,
  type FilterBarProps,
  type FilterBarViews,
  ListOrder,
  type ListOrderProps,
  tableFilters,
  viewIcon,
} from "./filter-bar";
// The page head's script that folds every head before the first paint (each `Workspace` calls it).
export { foldScript } from "./fold-prepaint";
export { HeadSearch } from "./head-search";
// A year of days as a picture: what happened per day, in tones of one colour.
export { Heat, type HeatDay, type HeatProps } from "./heat";
export { IconInput, type IconInputProps } from "./icon-input";
export { IconPicker, type IconPickerProps } from "./icon-picker";
// a shortcut as keycaps, beside a menu entry, a button's hint or a sentence
export { Kbd, type KbdProps, type MenuKeys, menuKeys } from "./kbd";
export {
  Band,
  type BandProps,
  Bar,
  type BarProps,
  type CellProps,
  Cells,
  Pane,
  type PaneProps,
  Seam,
  type SeamProps,
  type Tile,
  type TileCreate,
  type TilePreview,
  type TilePreviewColumn,
  type TileStat,
  Tiles,
  type TilesProps,
  type WideOnlyNote,
  Workspace,
  WorkspaceLayout,
  type WorkspaceLayoutProps,
  type WorkspaceProps,
} from "./layout";
// the large view of files: a shell whose frame loads when one opens (#6121)
export {
  Lightbox,
  type LightboxAction,
  type LightboxFact,
  type LightboxItem,
  type LightboxProps,
  type LightboxRenderers,
} from "./lightbox";
// groups inside one list ("Heute · 20"): a module of its own, so a list without groups loads none of it
export { ListGroup, type ListGroupProps } from "./list-group";
// rows on their way, and the parts of an own drawing on its way: a module of its own, so an island without them loads none
export { Loading, type LoadingLeadProps, type LoadingTextProps } from "./loading";
export { Lookup, type LookupLoad, type LookupProps, type LookupResolve } from "./lookup";
export {
  Avatar,
  type AvatarProps,
  type AvatarStackProps,
  Chip,
  type ChipProps,
  Cover,
  type CoverProps,
  Dot,
  type DotProps,
  Icon,
  type IconProps,
  ImageButton,
  type ImageButtonProps,
  Mark,
  type MarkProps,
  Preview,
  type PreviewProps,
  Progress,
  type ProgressProps,
  RangeBar,
  type RangeBarProps,
  Spark,
  type SparkProps,
  type TickState,
  Ticks,
  type TicksProps,
} from "./marks";
// Overlays: a menu, a popover (panel or tip) and toasts; their behaviour comes from the behaviour layer.
export {
  type HostedMenu,
  hostedMenus,
  Menu,
  type MenuChoiceItem,
  type MenuChoiceSection,
  type MenuContextProps,
  type MenuEntry,
  type MenuGroupSection,
  type MenuItem,
  type MenuPanel,
  type MenuProps,
  type MenuSection,
  type TriggerProps,
} from "./menu";
export { menuPanel } from "./menu-panel";
export { type NavDrop, navDrop } from "./nav-drop";
export { type NavFace, navFace } from "./nav-face";
export { navRail } from "./nav-rail";
export { type NavTree, type NavTreeGroup, type NavTreeNode, navTree } from "./nav-tree";
// "Now" between two rows of a list in time order, and where it stands.
export { NowLine, type NowLineProps, nowIndex } from "./now-line";
// The overlays: v2 shapes on the behaviour layer.
export {
  type ConfirmOptions,
  confirm,
  Dialog,
  type DialogProps,
  openDialog,
  overlayParent,
  SearchDialog,
  type SearchDialogProps,
} from "./overlays";
// The named data palette: nine colours an app gives its own things by name, each light and dark, named in the locale.
export { type DataColor, dataColor, dataColorOf, dataColors, dataColorTones, isDataColor } from "./palette";
export { useDataColorNames } from "./palette-names";
// The name of an open object in its pane's head, once its own head scrolled away.
export { PaneName, type PaneNameProps } from "./pane-name";
export { Pending, type PendingChoice, type PendingItem, type PendingProps } from "./pending";
export { PeriodPanel, type PeriodPanelProps, PeriodPicker, type PeriodPickerProps } from "./period-picker";
// whether the window is the v2 phone (below 1024 px), for the few deeds that differ there; layout belongs to v2.css
export { phoneQuery, usePhone } from "./phone";
export { Picker, type PickerProps } from "./picker";
export { Picture } from "./picture";
export { Popover, type PopoverPanelProps, type PopoverProps, type PopoverTipProps } from "./popover";
// Work that runs on while the person goes on (an upload): a floating card with its progress and the pieces worth a look.
export { ProgressTray, type ProgressTrayProps, type ProgressTrayRow } from "./progress-tray";
export { QrScanner, type QrScannerError, type QrScannerProps } from "./qr-scanner";
// Reactions to a thing: a chip per emoji with its count, and "+".
export { type Reaction, type ReactionChoices, type ReactionPicker, Reactions, type ReactionsProps } from "./reactions";
export type { PagerTarget, RecordPager } from "./record-pager";
export { RowBox, type RowBoxColumn, type RowBoxProps, type RowBoxState } from "./row-box";
// The head of a search window: one text field as a whole, for `SearchDialog`.
export { SearchHead, type SearchHeadProps } from "./search-head";
export { SectionSearch, type SectionSearchProps } from "./section-search";
// a few values side by side, one chosen (a format, a unit): a module of its own, so a page without it loads none of it
export { SegmentedControl, type SegmentedControlProps, type SegmentOption } from "./segmented";
// The floating bar of what is chosen in a list: its count, its deeds, "…" and "Aufheben".
export { type SelectionAction, SelectionBar, type SelectionBarProps } from "./selection-bar";
export {
  createSettings,
  describeChanges,
  type Settings,
  SettingsBar,
  SettingsContent,
  SettingsDialog,
  type SettingsDialogProps,
  type SettingsPart,
  type SettingsQuestion,
  type SettingsTab,
  useSettingsDialog,
} from "./settings";
export { SettingsCategory, type SettingsCategoryProps } from "./settings-category";
export { SignatureInput, type SignatureInputProps } from "./signature-input";
// A main action with a menu of its other ways beside it.
export { SplitButton, type SplitButtonProps } from "./split-button";
export { Done, type DoneProps, Empty, type EmptyProps, type LoadingProps } from "./states";
export { Disclosure, type DisclosureProps, Group, type GroupProps, Section, type SectionProps } from "./structure";
export type { TableEditor, TableSaveResult } from "./table-draft";
export { createTableLayout, type LayoutColumn, readTableLayout, type TableLayout, type TableLayoutValue } from "./table-layout";
export { tableOrder } from "./table-order";
export { TileButton, type TileButtonProps } from "./tile-button";
// The calendar whose time stretches: a module of its own, so a page without one loads none of it.
export { TimeCalendar } from "./time-calendar/TimeCalendar";
export type {
  TimeCalendarAnswer,
  TimeCalendarCommand,
  TimeCalendarController,
  TimeCalendarDraft,
  TimeCalendarEvent,
  TimeCalendarIncoming,
  TimeCalendarLoad,
  TimeCalendarNewAnswer,
  TimeCalendarPlace,
  TimeCalendarPlaceChange,
  TimeCalendarProps,
  TimeCalendarRange,
  TimeCalendarStep,
  TimeCalendarTimes,
} from "./time-calendar/types";
export { tipText } from "./tips";
export { type ShowToast, type ToastOptions, useToast } from "./toast";
export { fontWeights, gripTolerance, hairline, heights, radii, type TypeRole, textEdge, typeRoles } from "./tokens";
export type { Action, FourActions, OnNavigate, Person, State, Status, TwoActions, Width } from "./types";
export { UnsavedBar, type UnsavedBarProps, type UnsavedChanges } from "./unsaved-bar";
export { VirtualList, type VirtualListProps, type VirtualListRender } from "./virtual-list";
// The body of an app's own <table> for unbounded rows: the same engine as VirtualList, the app's markup.
export { VirtualTableBody, type VirtualTableBodyProps } from "./virtual-table-body";
export { readWidthCookie, type WidthPersistence } from "./width-cookie";
