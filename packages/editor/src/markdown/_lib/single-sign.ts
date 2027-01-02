/**
 * An expression whose match never starts at the last sign of a row, such as the second `~` of `~~a~`. Written as a
 * lookbehind (`(?<!~)`) it would stop every script with this module in Safari before 16.4, so the sign before is looked
 * at here. Groups, positions and every way to use the expression are those of a plain `RegExp`. Only `source` says
 * nothing of this rule.
 */
export class SingleSignExpression extends RegExp {
  override exec(text: string): RegExpExecArray | null {
    let match = super.exec(text);
    // A backslash may follow another one.
    while (match && text[match.index] === text[match.index - 1] && text[match.index] !== "\\") {
      const next = match.index + 1;
      if (this.sticky || !this.global) {
        this.lastIndex = 0;
        return null;
      }
      this.lastIndex = next;
      match = super.exec(text);
    }
    return match;
  }

  /** The matches one by one. The browser's own way takes twice as long for an expression with its own `exec`. */
  override *[Symbol.matchAll](text: string): RegExpStringIterator<RegExpExecArray> {
    const own = new SingleSignExpression(this);
    own.lastIndex = this.lastIndex;
    for (let match = own.exec(text); match; match = own.exec(text)) yield match;
  }
}
