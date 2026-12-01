# Configuration

`createApp(config, deps)` validates `config` against `src/config/schema.js`. All keys are optional.

| key | type | default | description |
| --- | --- | --- | --- |
| `port` | integer 1–65535 | `3000` | Port the HTTP adapter listens on. |
| `logLevel` | `debug` \| `info` \| `warn` \| `error` | `info` | Minimum level written by the request logger. |
| `cors` | object \| null | `null` | Enables CORS headers when set. |
| `cors.origin` | string | `"*"` | Value of `Access-Control-Allow-Origin`. |
| `cors.maxAgeSec` | integer ≥ 0 | `600` | Value of `Access-Control-Max-Age`. |
