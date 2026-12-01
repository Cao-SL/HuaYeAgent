# parseDuration(input) specification

Converts a human-written duration string into a number of **milliseconds**.

## Grammar

- A duration is one or more `<number><unit>` segments, e.g. `1h30m`, `2d`, `1.5s`.
- `<number>` is a non-negative decimal: digits, optionally followed by `.` and more digits (`0.5`, `10`, `2.25`). A leading `.` (`.5s`) is **not** allowed.
- `<unit>` is one of (case-sensitive):

  | unit | meaning      | ms         |
  | ---- | ------------ | ---------- |
  | `ms` | milliseconds | 1          |
  | `s`  | seconds      | 1000       |
  | `m`  | minutes      | 60000      |
  | `h`  | hours        | 3600000    |
  | `d`  | days         | 86400000   |
  | `w`  | weeks        | 604800000  |

- Whitespace is allowed between segments and around the whole string (`" 1h 30m "`), but **not** between a number and its unit (`"1 h"` is invalid).
- Segments may appear in any order and a unit may repeat (`"30m1h"`, `"1m1m"` are valid; values are summed).
- The result is rounded to the nearest integer millisecond (`Math.round`).

## Errors

- If `input` is not a string, throw a `TypeError`.
- If the string is empty/whitespace-only or does not match the grammar, throw a `SyntaxError` whose message contains the original input in double quotes, e.g. `Invalid duration: "1x"`.

## Examples

| input        | result     |
| ------------ | ---------- |
| `"500ms"`    | `500`      |
| `"1h30m"`    | `5400000`  |
| `" 2d 3h "`  | `183600000`|
| `"1.5s"`     | `1500`     |
| `"1w"`       | `604800000`|
| `"0.0004s"`  | `0`        |
