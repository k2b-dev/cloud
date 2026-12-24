### A mobile search toolbar uses one control height

- **What happened:** The historical toolbar combined a phone-sized 44 px search input with 36 px dropdown buttons.
- **Root cause:** An ad hoc toolbar inherited the form input height independently of its menu controls. The shared search-led FilterBar sets both to 44 px on phones.
- **Error class:** Mixed controls in a toolbar inherit incompatible sizes from their standalone contexts.
- **Guard:** The filter-search browser suite checks the phone search against the visible funnel and checks desktop sizes separately.
