### The showcase drew focus twice

- **What happened:** The SQL editor showed a blue rectangle inside its focus ring. Code samples also showed a second background on each line.
- **Root cause:** The reader styled every focused element and every inline code span, including the contents of live controls and highlighted examples.
- **Error class:** Page styles override component styles.
- **Guard:** Browser tests focus the live query, check the outer ring and the inner input, and verify that the code lines share one background in the preview.
