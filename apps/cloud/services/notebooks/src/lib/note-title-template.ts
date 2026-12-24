import { renderLiquidTemplate, validateLiquidTemplate } from "@k2b/cloud/shared";
import { type DateContext, dates, i18n } from "@k2b/stdlib";
import { normalizeNoteTitle } from "./note-title";

/** What a notebook stores until someone sets a title template of its own. */
export const DEFAULT_NOTE_TITLE_TEMPLATE = "New Document";

const defaultTitles = i18n.define({
  baseLocale: "en",
  messages: { en: { title: DEFAULT_NOTE_TITLE_TEMPLATE }, de: { title: "Neue Notiz" } },
});

/** The template for a new note: the stored default in the language of the person who creates it, any other as it is. */
export const noteTitleTemplateFor = (template: string, locale: string | undefined): string =>
  template === DEFAULT_NOTE_TITLE_TEMPLATE ? defaultTitles.resolve(locale ? [locale] : []).t.title : template;

export type NoteTitleTemplateContext = {
  notebook: {
    id: string;
    name: string;
  };
  note: {
    id: string;
    depth: number;
  };
  parent: {
    exists: boolean;
    id: string;
    title: string;
    path: string;
  };
  date: string;
  time: string;
  datetime: string;
  timezone: string;
};

export const buildNoteTitleTemplateContext = (params: {
  notebook: NoteTitleTemplateContext["notebook"];
  note: NoteTitleTemplateContext["note"];
  parent?: Partial<NoteTitleTemplateContext["parent"]>;
  dateConfig: DateContext;
  now?: Date;
}): NoteTitleTemplateContext => {
  const now = params.now ?? new Date();
  const timezone = params.dateConfig.timeZone ?? "UTC";
  return {
    notebook: params.notebook,
    note: params.note,
    parent: {
      exists: params.parent?.exists ?? false,
      id: params.parent?.id ?? "",
      title: params.parent?.title ?? "",
      path: params.parent?.path ?? "",
    },
    date: dates.formatDateKey(now, params.dateConfig),
    time: dates.formatTime(now, params.dateConfig),
    datetime: dates.instantToZonedInput(now, timezone),
    timezone,
  };
};

export const validateNoteTitleTemplate = (template: string): { ok: true } | { ok: false; error: string } =>
  validateLiquidTemplate(template, { escapeOutput: false });

export const renderNoteTitleTemplate = (template: string, context: NoteTitleTemplateContext): string => {
  const rendered = renderLiquidTemplate(template, context, { escapeOutput: false });
  const firstLine = rendered.split(/\r?\n/).find((line) => line.trim().length > 0);
  if (!firstLine) throw new Error("Default note title template rendered an empty title");
  const title = normalizeNoteTitle(firstLine, "");
  if (!title) throw new Error("Default note title template rendered an empty title");
  return title;
};
