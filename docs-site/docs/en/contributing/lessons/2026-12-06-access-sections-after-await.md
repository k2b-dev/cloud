### Construct asynchronous dialog sections under the dialog owner

- **What happened:** Access dialogs opened after a request could create reactive sections without an owner.
- **Root cause:** Callers evaluated `extraSections` JSX while assembling options after `await`, before the dialog rendered.
- **Error class:** Eager reactive slot construction across an asynchronous boundary.
- **Guard:** Pass `extraSections` as a getter. The AI administration behavior test checks that closing a Skill’s dialog disposes its project section even while a request is pending; template tests render the section inside a disposable root.
