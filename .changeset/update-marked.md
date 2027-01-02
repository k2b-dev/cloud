---
"@k2b/ui": patch
"@k2b/editor": patch
"@k2b/cloud": patch
"@k2b/cloud-product": patch
---

Cloud and its packages read Markdown with `marked` 18.4.4, and a few texts look different:

- A line of `---`, `--` or `===` makes a heading of all the text above it, also when a line of that text starts with a number other than 1, is an HTML line such as `<br>`, or looks like a row of a table without a head. For example, `We need`, `2. Chairs` and `---` on three lines are now one heading. The editor shows it that way already. Leave an empty line above `---` to keep the line across the page. This is different directly below a box, a quote or a list item: there, a line of `--` or `===` without `>` and without indentation is text and makes no heading. In a box, for example above a signature, it used to make a large heading. In a mail, a line of dashes still makes no heading, except inside a list item. A line such as `[a]: https://example.org` directly below the heading defines a link and is not shown.
- A line such as `2. Two` or `404.`, and a line that holds only `1.` or `*`, starts a list when it stands directly below a table. Before, it was one more row of the table. Write `| 2. Two |` to keep it a row. The editor still shows such a line as a row.
- A table directly under a list item, quote or box needs a blank line above it, in the editor and everywhere else. Without one, its lines show as text of the list item, quote or box. The text itself does not change, and links stay links.
- In a list item, a further line that starts with a number other than 1, such as `2. Item` or `404.`, stays text, and so does a line that holds only `1.` or `*`. Before, it started a list inside the item. Leave an empty line above it to start one.
- A code block keeps the empty lines at its end.
- An address that directly follows a letter, such as `seehttps://example.org`, is no longer a link.
- A line that holds only a no-break space is text, not an empty line, and `#` needs an ordinary space after it to start a heading. The editor reads both that way already.
- A line directly below a list item belongs to that item also when four spaces follow its sign, or when the line above it is indented four spaces more than the text of the item. The editor shows it that way already. Leave an empty line to end the list.
- In a list item, a paragraph that is indented four spaces more than the text of the item is shown as code, as in the editor, also when a line of the paragraph above it is indented that far.
- A line without a sign below a list that ends with an empty item, code, a heading or a table no longer belongs to the quote or list above it.
- In a quote inside a quote or a list item, a new paragraph or list that starts with `> ` and a tab can be shown as code, or as text of the line above it, for example after `> > `, `- > ` or `1. > `.
- In a quote, a line with `>` below a list item and a line without a sign belongs to that item; in a list item, a line of `===` or `--` that is not indented stays text, also below another such line or `:::`; and an indented line directly below a line such as `[a]: https://example.org` is text, not code.
- An HTML line such as `<br>` directly below a list item or a quote goes on with its text; a line such as `| --- | --- |` directly below two lines of text stays in their paragraph; and an empty list item and the item two empty lines below it are one list.
