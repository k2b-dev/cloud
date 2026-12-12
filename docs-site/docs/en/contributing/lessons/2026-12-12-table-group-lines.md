### Table separators stayed visible at group headings and table ends

- **What happened:** Switching to a grid or a virtual table added a line below group headings or the last row.
- **Root cause:** Fixed-height headings inherited the row or toolbar border. Grids also restored a closing border that sections and stacked panes had to suppress.
- **Error class:** Presentation variants overriding shared separator rules.
- **Guard:** The lines and table-loading-groups browser tests check the last row inside and outside a section, plus heading borders and heights during reload on desktop and phone with and without virtualization.
