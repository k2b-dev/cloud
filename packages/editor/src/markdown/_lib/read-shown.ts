import { forceParsing, LanguageDescription, type LanguageSupport, syntaxTree } from "@codemirror/language";
import { type EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";

/** How long one piece may take, in ms: as long as CodeMirror reads at once within an edit. */
const PIECE = 20;
/** Code in a fence is read in steps smaller than a line, so a text gets these on top of one piece for each line. */
const SPARE_PIECES = 1000;

/** The editors of the page that wait for a language of fenced code. */
const readers = new Set<() => void>();

/** A language of fenced code. Every editor reads its text again once the language is there. */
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
 * Reads the part of the text that is on the screen to its end.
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
    /** How often the whole text has to be read again, because a language came after its code had been read without it. Twice:
     *  the first time can be a reading that had begun before. */
    private again = 0;

    constructor(private readonly view: EditorView) {
      readers.add(this.languageCame);
      this.plan();
    }

    update({ docChanged, viewportChanged }: ViewUpdate) {
      if (docChanged || viewportChanged) this.pieces = 0;
      this.plan();
    }

    private readonly languageCame = () => {
      this.again = 2;
      this.pieces = 0;
      this.plan();
    };

    private plan() {
      const { state, viewport } = this.view;
      if (this.frame !== null || (this.again === 0 && syntaxTree(state).length >= viewport.to)) return;
      const end = this.again > 0 ? state.doc.length : viewport.to;
      if (this.pieces > state.doc.lineAt(end).number + SPARE_PIECES) return;
      this.frame = requestAnimationFrame(this.read);
    }

    private readonly read = () => {
      this.frame = null;
      this.pieces++;
      const { state, viewport } = this.view;
      const done = forceParsing(this.view, this.again > 0 ? state.doc.length : viewport.to, PIECE);
      if (done && this.again > 0) this.again--;
      this.plan();
    };

    destroy() {
      readers.delete(this.languageCame);
      if (this.frame !== null) cancelAnimationFrame(this.frame);
    }
  },
);
