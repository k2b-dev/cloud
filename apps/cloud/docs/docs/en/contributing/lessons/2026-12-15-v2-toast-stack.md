### Toasts shared the surface and position of action bars

- **What happened:** A quick confirmation occupied the middle of the page and looked like another toolbar. Repeated copies could fill the stack.
- **Root cause:** Reports inherited the floating bar colors. Every call created a new entry regardless of whether it carried a separate action.
- **Error class:** Transient feedback competes with the controls it describes.
- **Guard:** The v2 toast browser tests measure contrast in both themes, the position above column controls, and the timing of repeated confirmations alongside independent Undo actions.
