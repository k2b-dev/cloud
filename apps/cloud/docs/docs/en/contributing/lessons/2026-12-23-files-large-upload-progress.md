### Files of a large upload stayed invisible until the last one was done

- **What happened:** A person uploaded many files into the open folder. The list showed none of them before the whole batch had ended.
- **Root cause:** The folder listened only to the end of the queue.
- **Error class:** A long step that reports only its end.
- **Guard:** The queue tells the folder about each stored file, and the folder reads the list at most every two seconds. A behavior test holds the last file open and expects the first two in the list.
