### A disabled Select was lighter than the fields beside it

- **What happened:** while a form saved, its Select stood paler than its locked Inputs. Both had the same grey ground, edge and text colour from v2.
- **Root cause:** the trigger of a Select is a `<button disabled>`. Cloud's page style dims every disabled button to half, on top of the look of a disabled field.
- **Error class:** a page-wide rule for an element reaches a part that uses the element for something else.
- **Guard:** a v2 field states its own opacity. `field-disabled.browser.test.ts` adds the page's rule and compares the painted ground, edge and text of every disabled field.
