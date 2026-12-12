### Check the content inside a page's frame

- **What happened:** The inventory Code page fit the phone viewport, but its four-column loan table still scrolled sideways and cut off the return heading.
- **Root cause:** A fixed minimum table width and unwrapped dates exceeded the content area. The browser check measured the document, which did not catch overflow inside the scroll container.
- **Error class:** A contained overflow passes an outer viewport check while hiding information.
- **Guard:** The inventory page browser test renders both locales with the shipped Code runtime and stylesheet at 390 and 1440 pixels. It checks tables, cells, forms and controls for internal overflow and containment. The table pairs each item with its return state and uses one period column.
