# Invoice CSV format

Invoices are exported from the warehouse system as CSV files, one file per month.

## Encoding

- UTF-8, no BOM.
- Line endings may be LF or CRLF (files exported on Windows use CRLF). Both must be accepted.
- Blank lines anywhere in the file are ignored.

## Columns

The first line is a header. Columns are looked up **by name**, not by position:

| column        | type    | notes                                              |
| ------------- | ------- | -------------------------------------------------- |
| `sku`         | string  |                                                    |
| `description` | string  | free text, may contain commas and quotes           |
| `qty`         | integer |                                                    |
| `unit_price`  | decimal | two decimals, no currency symbol                   |
| `region`      | string  | tax region code, see below                         |

## Quoting

Standard RFC 4180 style quoting:

- A field may be wrapped in double quotes. Inside a quoted field, commas are literal.
- A double quote inside a quoted field is written as two double quotes (`""`).
- Unquoted fields are taken as-is (no unescaping).

Fields never contain line breaks.

## Regions

Region codes are **case-insensitive** and surrounding whitespace is ignored: `eu`, ` EU`, `Eu ` all mean `EU`.
Codes are normalized to upper case when a line is parsed, so everything downstream (tax, grouping, output) only
ever sees the canonical code.

Tax rates live in `src/tax.js`. A region that has no rate is a data error: the report must stop with an
`UnknownRegionError` naming the region. Never fall back to a zero rate — a silently wrong invoice is worse than
no invoice.

## Money

- Line net = `qty * unit_price`, rounded to cents.
- Line tax = `net * rate`, rounded to cents (half up).
- Totals are sums of the rounded line values.
