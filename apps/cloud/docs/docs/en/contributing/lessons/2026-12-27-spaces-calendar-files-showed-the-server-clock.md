### Calendar files showed the clock of the server

- **What happened:** The subscribed calendar of a Space showed events one or two hours early and all-day events a day early. A sent invitation to a series moved by one hour at the next clock change, and an all-day invitation named the day before.
- **Root cause:** `ical-generator` read a plain `Date` with its local getters, which use the zone of the server process, and wrote the result under the zone of the installation. The invitation wrote every time in UTC. The test compared only the start of the line, not the time behind it.
- **Error class:** An instant is written as a wall-clock time without converting it to the zone it is labeled with.
- **Guard:** The feed, invitations and answers share `calendar-file.ts`, which converts with `Temporal` and defines the zone in the file. `calendar-file.test.ts` runs it in processes in three zones and compares the whole files. It also reads the files back with `ical.js` and compares them with the events that Spaces calculates over a year with both clock changes, in four zones.
