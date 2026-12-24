### The Skills tab showed zero beside a populated list

- **What happened:** The Skills tab showed zero even when a person could see Skills supplied by apps or shared by others.
- **Root cause:** The settings header and the list loaded separately and counted different sets. The header only counted personal Skills.
- **Error class:** A navigation count disagrees with the visible collection.
- **Guard:** Read the same summary list for the header and the rows. `AssistantPrefsV2.behavior.test.tsx` checks the first render, app Skills, a filtered list, an empty result and returning from the editor.
