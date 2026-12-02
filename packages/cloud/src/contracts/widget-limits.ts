// The sizes and limits that capability manifests share with widgets; a module of its own, so a page that reads a
// manifest loads none of the widget answer's schemas.

/**
 * The three sizes a widget can take on the dashboard board, which has four columns on wider screens and two on
 * phones: `small` is one column and one row, `medium` two columns and one row, and `large` two columns and two rows.
 * On a phone, `small` takes half the width and `medium` and `large` the full width.
 */
export const DASHBOARD_WIDGET_SIZES = ["small", "medium", "large"] as const;
export type DashboardWidgetSize = (typeof DASHBOARD_WIDGET_SIZES)[number];

/** Maximum settings a widget can declare. */
export const WIDGET_SETTINGS_MAX_FIELDS = 4;
/** Maximum text setting length, also used when no maxLength is declared. */
export const WIDGET_SETTING_TEXT_MAX_LENGTH = 200;
