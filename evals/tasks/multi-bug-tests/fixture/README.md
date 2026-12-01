# durations

Tiny duration helpers.

```js
import { parseDuration, formatDuration, formatClock, humanize } from './src/index.js';
```

## `parseDuration(text) -> ms`

Components `<number><unit>` with units `d`, `h`, `m`, `s`, `ms`, optionally separated by spaces, largest first is
conventional but not required, but each unit may appear at most once (`"1h 1h"` is an error). Numbers may be
fractional (`1.5h`). A leading `-` negates the **whole** duration. Anything else throws `RangeError`.

`"1h30m"` → 5400000, `"250ms"` → 250, `"1d 2h"` → 93600000, `"-1h30m"` → -5400000.

## `formatDuration(ms) -> string`

Largest-first components separated by a space, zero components omitted, milliseconds dropped (truncated).
`0` (or anything under a second) → `"0s"`. Negative values get a leading `-`.

`5400000` → `"1h 30m"`, `93784000` → `"1d 2h 3m 4s"`.

## `formatClock(ms) -> string`

`H:MM:SS` — hours not padded (and not wrapped at 24), minutes and seconds two digits. Milliseconds truncated.
Negative values get a leading `-` (`-61000` → `"-0:01:01"`).

`3909000` → `"1:05:09"`, `59000` → `"0:00:59"`, `90000000` → `"25:00:00"`.

## `humanize(ms) -> string`

Uses the absolute value.

| range               | output                         |
| ------------------- | ------------------------------ |
| < 45 s              | `a few seconds`                |
| < 90 s              | `1 minute`                     |
| < 45 min            | `N minutes` (N rounded)        |
| < 90 min            | `about 1 hour`                 |
| < 22 h              | `about N hours` (N rounded)    |
| < 36 h              | `1 day`                        |
| otherwise           | `N days` (N rounded)           |
