### A mobile search toolbar uses one control height

- **What happened:** The historical toolbar combined a phone-sized 44 px search input with 36 px dropdown buttons.
- **Root cause:** An ad hoc toolbar inherited the form input height independently of its menu controls. The shared search-led FilterBar already sets both to 36 px.
- **Error class:** Mixed controls in a toolbar inherit incompatible sizes from their standalone contexts.
- **Guard:** The filter-search browser suite checks the phone search against both its visible filter dropdown and the worded filter controls, in addition to the desktop size checks.
