import { ensureSyntaxTree, LanguageDescription, type LanguageSupport, syntaxTree, syntaxTreeAvailable } from "@codemirror/language";
import { type EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";

/** How long one piece may take, in ms: as long as CodeMirror reads at once within an edit. */
const PIECE = 20;
/** Code in a fence is read in steps smaller than a line, so a text gets these on top of one piece for each line. */
const SPARE_PIECES = 1000;
/** How far below the screen a text that was read before is read again: as far as CodeMirror reads ahead by itself. */
const AHEAD = 100_000;

/** What each editor of the page does when a language of fenced code arrives. */
const readers = new Set<() => void>();

/** A language of fenced code. Every editor that shows code without it reads that again once the language is there. */
export const codeLanguage = (spec: {
  name: string;
  alias?: readonly string[];
  load: () => Promise<LanguageSupport>;
}): LanguageDescription =>
  LanguageDescription.of({
    ...spec,
    load: async () => {
      const support = await spec.load();
      for (const languageCame of readers) languageCame();
      return support;
    },
  });

/**
 * Reads the part of the text that is on the screen to its end, with the code in its fences.
 *
 * CodeMirror reads for 20 ms with an edit and the rest in the background, where it gives itself 3 s. It measures both with
 * the clock, which also runs while the machine stands still. So after a short stall a block shows its source until the
 * background gets its turn. After a long one CodeMirror plans no further reading, and the source stays until the next edit.
 *
 * This goes on in the next frame instead, before the browser paints the source, and reads one piece in each frame. It
 * counts the pieces and not the time, because every piece gets at least one step further, however long the machine stood
 * still. A text that is still unread after far more pieces than it has lines cannot be read further, and the editor leaves
 * it until the text or the screen changes. A hidden tab has no frames, so nothing is read there.
 */
export const readShown = ViewPlugin.fromClass(
  class {
    private frame: number | null = null;
    private pieces = 0;
    /** How often the text may still be read to the end of the screen. CodeMirror calls it unread for as long as the language
     *  of a fence is missing, also when nothing else is left to read. */
    private readings = 1;

    constructor(private readonly view: EditorView) {
      readers.add(this.languageCame);
      this.plan();
    }

    update({ docChanged, viewportChanged }: ViewUpdate) {
      if (docChanged || viewportChanged) this.allow(1);
      this.plan();
    }

    private readonly languageCame = () => {
      // A reading that began before goes on without the language, so a second one may have to follow.
      this.allow(2);
      this.plan();
    };

    private allow(readings: number) {
      this.pieces = 0;
      this.readings = Math.max(this.readings, readings);
    }

    /** The end of the screen. What was read below it is read again too, because its drawings would go away otherwise. */
    private end() {
      const { state, viewport } = this.view;
      return Math.max(viewport.to, Math.min(syntaxTree(state).length, viewport.to + AHEAD));
    }

    private plan() {
      const { state, viewport } = this.view;
      // The length of the tree does not tell it: the tree can reach the end while the code in a fence is unread.
      if (this.frame !== null || this.readings === 0 || syntaxTreeAvailable(state, viewport.to)) return;
      if (this.pieces > state.doc.lineAt(this.end()).number + SPARE_PIECES) return;
      this.frame = requestAnimationFrame(this.read);
    }

    private readonly read = () => {
      this.frame = null;
      this.pieces++;
      const { state } = this.view;
      const tree = ensureSyntaxTree(state, this.end(), PIECE);
      if (tree) {
        this.readings--;
        // An empty update hands the tree over to everything that draws from it.
        if (tree !== syntaxTree(state)) this.view.dispatch({});
      }
      this.plan();
    };

    destroy() {
      readers.delete(this.languageCame);
      if (this.frame !== null) cancelAnimationFrame(this.frame);
    }
  },
);
