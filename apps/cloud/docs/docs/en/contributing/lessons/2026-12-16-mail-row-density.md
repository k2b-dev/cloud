### Mail rows jumped when a removal started

- **What happened:** A three-line row shrank from 78 to 62 pixels before its first animation frame. Every following row moved up at once.
- **Root cause:** The effect measured the row after the leaving state had started an animation that needed that measurement. The first frame could already use the height of the content.
- **Error class:** A layout measurement depends on the state it initializes.
- **Guard:** The row and its animation share the same size from the container query. The Mail conversation list browser test pauses the animation at the start, middle, and end in both densities and checks the position of each visible row after removal.
