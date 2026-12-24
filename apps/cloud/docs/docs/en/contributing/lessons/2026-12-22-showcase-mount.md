### Measure and use a live example after it mounts

- **What happened:** A click on **Code** could land on an inert button. The dashboard check sometimes reported that every chart heading wrapped on a phone.
- **Root cause:** A page can finish downloading before Solid replaces the server markup. Elements from that first render keep their text after removal, but their layout boxes have zero size.
- **Error class:** A browser test reads or acts on a stale render.
- **Guard:** The showcase tests wait for the islands to consume their props before interaction or measurement. The dashboard checks each header in the same browser call that finds it. The separate checks of the server layout still run without scripts.
