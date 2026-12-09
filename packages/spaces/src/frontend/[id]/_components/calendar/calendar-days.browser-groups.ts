/** Each concern runs in its own process because the SSR compiler plugin is process-wide. */
export const calendarDaysGroups = {
  dayLayout: "day layout",
  dayCreation: "day creation",
  dayRowBelow: "day row below",
  quickCreate: "quick create",
  dayScrolling: "day scrolling",
  desktopWeek: "desktop week",
  phoneWeek: "phone week",
  detailNavigation: "detail navigation",
  taskPlanning: "task planning",
  copy: "copy",
  undo: "undo",
  undoMore: "undo deadline and refusal",
  commands: "commands",
  accessibility: "accessibility",
  titleColors: "title colors",
  titleColorsMonth: "month title colors",
} as const;
