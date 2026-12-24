### The access dialog's top field read as a search, and its fit check never measured its words

- **What happened:** In the v2 access dialog, people did not see how to add someone. The field above the list had a
  magnifier, the words "Name, Gruppe oder Kennung" and only "Ansehen" beside it, so it read as a filter of the list
  below, not as the way to give access. A test said the field's words fit on the phone, yet a longer text was cut off
  there ("Person, Gruppe oder Ager").
- **Root cause:** The field was drawn as a search because it searches the directory; what it does for the person
  (adds someone, at the level beside it) was not in its sign or its words. The fit check compared the input's
  `scrollWidth` with its `clientWidth`, which a `placeholder` never changes, so it passed for any `placeholder` text.
- **Error class:** A control named after its mechanism instead of its outcome, and a layout check that measures a
  property the content under test does not affect.
- **Guard:** The field shows a person with a plus, "Person, Gruppe oder Agent hinzufügen" ("Hinzufügen …" on the
  phone) and the level as "als Ansehen"; each new hit says "+ als Ansehen". The notebook test in
  `packages/cloud/src/access/AccessDialogV2.browser.test.ts` measures the `placeholder` text in its own font against the room
  inside the input at 1440 and 390 px; it fails with the long words on the phone.
