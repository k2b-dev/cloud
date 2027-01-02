import { notebookChartOptions } from "../../../../lib/chart-options";
import { drawBookDiagrams } from "../book/draw-diagrams";

const DIAGRAMS = ".notebook-book-mermaid";
const CHARTS =
  "figure.notebook-book-chart[data-chart]:not([data-enhanced]), figure.notebook-map[data-map-document]:not([data-map-enhanced])";

/**
 * Draws the diagrams, charts and maps of the version that shows, as Book does. One that stays from version to version
 * keeps its drawing. Until its code is here, and without it, a figure stays readable as the server sent it.
 */
export const createFigures = (options: { article: HTMLElement; locale: () => string; diagramError: () => string; onTheme: () => void }) => {
  const { article } = options;
  let theme = document.documentElement.classList.contains("dark");
  let drawn = new AbortController();
  let drawing = false;
  let again = false;
  const ends: (() => void)[] = [];

  const draw = async (): Promise<void> => {
    if (drawing) {
      again = true;
      return;
    }
    drawing = true;
    const { signal } = drawn;
    try {
      if (article.querySelector(CHARTS)) {
        const [{ enhanceNotebookCharts }, { enhanceNotebookMaps }] = await Promise.all([
          import("@k2b/editor/markdown/notebook-charts"),
          import("../../../lib/notebook-maps"),
        ]);
        if (!signal.aborted)
          ends.push(enhanceNotebookCharts(article, options.locale(), notebookChartOptions), enhanceNotebookMaps(article, options.locale()));
      }
      if (!signal.aborted && article.querySelector(DIAGRAMS)) await drawBookDiagrams(article, signal, options.diagramError());
    } catch (error) {
      console.warn("[notebooks] A figure of this version stays as the server drew it", error);
    } finally {
      drawing = false;
    }
    if (again) {
      again = false;
      await draw();
    }
  };
  const themes = new MutationObserver(() => {
    const dark = document.documentElement.classList.contains("dark");
    if (dark === theme) return;
    theme = dark;
    options.onTheme();
    drawn.abort();
    drawn = new AbortController();
    void draw();
  });
  themes.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
  return {
    draw: () => void draw(),
    end: () => {
      themes.disconnect();
      drawn.abort();
      for (const end of ends) end();
    },
  };
};
