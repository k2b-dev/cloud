### Use the available width and surface failed settings reads

- **What happened:** Narrow labels, ineffective widget preferences and silent refresh failures made Space settings misleading.
- **Root cause:** Two nested fixed grids competed for space, two cookie fields had no consumer and refresh signalled failure through query state.
- **Error class:** Layout, preference and asynchronous state drift.
- **Guard:** Settings browser tests check intermediate widths, the available choices and a retry after a failed read.
