### The folder view of Files looked unlike its approved draft

- **What happened:** The folder view had an extra line under its path, three rows of controls above the list and a details panel with folded boxes. The approved draft shows one row at the top, a quiet list and details without boxes. Every part had passed its own tests.
- **Root cause:** The view was built from the parts the old page already used. Nobody compared the whole page with the draft at the widths of the draft.
- **Error class:** A screen assembled from existing parts, accepted because each part works. The same class covers controls that repeat an action the list already offers.
- **Guard:** The browser tests of the folder view measure what the draft fixes: one row at the top, rows of 44 pixels on a wide screen and 52 on a phone, one left edge for all parts of the details, and one row for their buttons. They run at 1440, 390 and 360 pixels with long names. A new part above the list or in the details fails them.

### Files of a large upload stayed invisible until the last one was done

- **What happened:** A person uploaded many files into the open folder. The list showed none of them before the whole batch had ended.
- **Root cause:** The folder listened only to the end of the queue.
- **Error class:** A long step that reports only its end.
- **Guard:** The queue tells the folder about each stored file, and the folder reads the list at most every two seconds. A behavior test holds the last file open and expects the first two in the list.
