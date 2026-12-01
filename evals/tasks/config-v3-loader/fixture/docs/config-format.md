# Upstream configuration file format

This document is the reference for the JSON files that describe an upstream service: where it runs, how long we wait
for it, how we retry, and how we talk TLS to it. It covers every file format version that is still accepted.

Audience: service owners writing config files, and maintainers of `src/config/`.

---

## Contents

1. Overview
2. File location and discovery
3. Versioning policy
4. Version 1 (legacy)
5. Version 2
6. Version 3
7. Environment overrides
8. Validation and error reporting
9. Logging configuration (separate file)
10. Plugins
11. Hot reload
12. FAQ
13. Changelog
14. Errata

---

## 1. Overview

A config file describes exactly one upstream. The loader (`loadConfig` in `src/config/load.js`) accepts every
supported file version and always returns the same **internal config** object, so the rest of the code base never
needs to know which version a file was written in:

```text
{
  name:      string,
  servers:   [{ host: string, port: number, weight: number }],
  timeoutMs: number,
  retries:   number,
  backoff:   'none' | 'linear' | 'exponential',
  tls:       { enabled: boolean, ca: string | null },
  tags:      string[],
}
```

The internal config is not a file format. Do not write it to disk and do not add a `version` field to it.

Design goals, roughly in priority order:

- Old files keep working. We never break a file that loaded successfully with a released version.
- Mistakes are loud. An unknown value is an error, not a silent default.
- Files are short. Common things have defaults.

## 2. File location and discovery

The service looks for its upstream configs in `config/upstreams/*.json`. Each file name (without extension) must
match the `name` inside the file; this is checked by the deploy tooling, not by the loader.

Files are UTF-8 JSON. Comments are not allowed (we tried JSON5 in 2020 and reverted it; see the changelog).

When several directories are configured (`UPSTREAM_CONFIG_PATH=a:b:c`), the first directory containing a file with a
given name wins. There is no merging across directories.

## 3. Versioning policy

Every file carries a top-level integer `version`. A file without `version` is a version 1 file.

- A new version is introduced only for changes that cannot be expressed compatibly.
- The loader supports all versions listed in this document. Support for a version is removed only after a full
  deprecation cycle (two minor releases with warnings).
- Unknown versions are rejected with `ConfigError`.

Within a version, new optional keys may be added in minor releases. Removing or changing the meaning of a key always
requires a new version.

## 4. Version 1 (legacy)

Version 1 predates multi-server upstreams. It is still accepted because a few internal tools generate it.

```json
{
  "host": "legacy.internal",
  "port": 8081,
  "timeout": 10,
  "retry": true
}
```

| key       | type    | default        | meaning                                            |
| --------- | ------- | -------------- | -------------------------------------------------- |
| `name`    | string  | value of host  | upstream name                                      |
| `host`    | string  | required       | single server                                      |
| `port`    | integer | `80`           |                                                    |
| `timeout` | integer | `30`           | seconds                                            |
| `retry`   | boolean | `false`        | `true` means 3 retries with linear backoff         |

TLS is not configurable in version 1 (always off). Tags did not exist.

The loader converts v1 to the v2 file format first (`migrateV1`) and then normalizes it like any v2 file.

## 5. Version 2

Version 2 (2021) introduced multiple servers and TLS.

```json
{
  "version": 2,
  "name": "billing",
  "hosts": ["b1.internal:9000", "b2.internal"],
  "defaults": { "port": 7000 },
  "timeout": 15,
  "retries": 2,
  "backoff": "exponential",
  "tls": { "enabled": true, "ca": "/etc/ssl/internal-ca.pem" },
  "tags": ["payments", "tier-1"]
}
```

### 5.1 Keys

| key             | type             | default   | meaning                                         |
| --------------- | ---------------- | --------- | ----------------------------------------------- |
| `version`       | `2`              | required  |                                                 |
| `name`          | string           | required  | upstream name                                   |
| `hosts`         | string[]         | required  | `"host:port"` or `"host"`, at least one         |
| `defaults.port` | integer          | `8080`    | port for hosts written without one              |
| `timeout`       | integer          | `30`      | **seconds**, at least 1                         |
| `retries`       | integer          | `0`       | number of retries after the first attempt       |
| `backoff`       | enum             | `"none"`  | `none`, `linear` or `exponential`               |
| `tls.enabled`   | boolean          | `false`   |                                                 |
| `tls.ca`        | string or null   | `null`    | path to a CA bundle                             |
| `tags`          | string[]         | `[]`      | free-form labels used by dashboards             |

All servers in v2 have weight 1.

### 5.2 Notes

- `hosts` entries are trimmed of nothing: `" b1"` is an invalid host.
- `timeout` must be a whole number of seconds. Sub-second timeouts were the main reason for version 3.

## 6. Version 3

Version 3 (2024) adds weighted servers, sub-second timeouts, structured retry settings and environment overrides.

```json
{
  "version": 3,
  "name": "search",
  "servers": [
    "s1.internal:9200",
    { "host": "s2.internal", "port": 9201, "weight": 3 },
    "s3.internal"
  ],
  "defaults": { "port": 9200 },
  "timeout": "750ms",
  "retry": { "attempts": 4, "backoff": "linear" },
  "tls": true,
  "tags": ["Search", "tier-1", "search"],
  "overrides": {
    "production": {
      "servers": ["s1.prod:9200", "s2.prod:9200"],
      "retry": { "attempts": 2 }
    }
  }
}
```

### 6.1 `servers`

`servers` replaces `hosts`. Each entry is either

- a string `"host:port"` or `"host"` (exactly as in v2), or
- an object `{ "host": string, "port"?: integer, "weight"?: integer }`.

A missing port is taken from `defaults.port`, which itself defaults to `8080` exactly as in v2.

`weight` controls the share of traffic a server receives relative to the others. It defaults to `1` and must be a
positive integer. String entries always have weight 1.

`servers` must contain at least one entry.

#### Compatibility: `hosts` in v3 files

To make upgrading easier, a v3 file may still use the v2 key `hosts` instead of `servers`. The loader accepts it,
treats it exactly like a `servers` list of strings, and reports a deprecation warning through the `warn` callback
passed to `loadConfig` (the message must mention `hosts`). If a file contains **both** `servers` and `hosts`, `servers`
wins, `hosts` is ignored, and the warning is still emitted.

### 6.2 `timeout`

`timeout` is now a **duration string**: a number followed by a unit.

| unit | meaning      | example  | milliseconds |
| ---- | ------------ | -------- | ------------ |
| `ms` | milliseconds | `"250ms"`| 250          |
| `s`  | seconds      | `"1.5s"` | 1500         |
| `m`  | minutes      | `"2m"`   | 120000       |

The number may have a fractional part (`"1.5s"`); the result is rounded to the nearest whole millisecond. It must be
greater than zero. Whitespace, other units (`h`, `us`) and signs are rejected.

For convenience during migration, a bare JSON number (not a string) is also accepted and is interpreted as seconds,
like in v2.

The default is 30 seconds.

### 6.3 `retry`

`retry` replaces the v2 keys `retries` and `backoff` (which are rejected in v3 files):

```json
"retry": { "attempts": 4, "backoff": "linear" }
```

| key        | type    | default         | meaning                                            |
| ---------- | ------- | --------------- | -------------------------------------------------- |
| `attempts` | integer | `3`             | retries after the first attempt, `>= 0`            |
| `backoff`  | enum    | `"exponential"` | `none`, `linear` or `exponential`                  |

`"retry": false` disables retries entirely and is equivalent to `{ "attempts": 0, "backoff": "none" }`.

When `retry` is absent the defaults apply (3 attempts, exponential). Note that the defaults are different from v2,
where retries were off unless configured.

In the internal config, `retry.attempts` becomes `retries` and `retry.backoff` becomes `backoff`.

### 6.4 `tls`

`tls` accepts the v2 object form `{ "enabled": boolean, "ca": string | null }` and additionally the shorthand
`"tls": true` (= `{ "enabled": true, "ca": null }`) and `"tls": false` (= disabled).

### 6.5 `tags`

Tags are case-insensitive in v3: the loader lower-cases them and removes duplicates, keeping the first occurrence.
`["Search", "tier-1", "search"]` becomes `["search", "tier-1"]`. (v2 tags are passed through unchanged; dashboards
built on v2 tags rely on their original case.)

### 6.6 Other keys

`name` and `defaults` are unchanged from v2. Unknown top-level keys are ignored in all versions for forward
compatibility of tooling metadata (for example `"$schema"` or `"owner"`).

## 7. Environment overrides

Only version 3 files may contain `overrides`. It maps an environment name to a partial config in the v3 format:

```json
"overrides": {
  "production": { "timeout": "2s", "retry": { "attempts": 1 } },
  "staging":    { "servers": ["staging.internal"] }
}
```

`loadConfig(raw, { env })` selects the entry whose key equals `env` (default `"development"`). If there is no entry for
that environment, the base config is used unchanged.

The selected override is **deep-merged** onto the base file *before* any validation or normalization:

- objects are merged key by key, recursively (so `{ "retry": { "attempts": 1 } }` keeps the base `retry.backoff`);
- arrays are **replaced**, never concatenated (an override's `servers` list replaces the base list);
- any other value replaces the base value.

An override must not contain `version` or `overrides`; that is a `ConfigError`.

The merged result is then validated and normalized like any other v3 file, which means an override can also
introduce mistakes — e.g. an invalid timeout only in production. Deploy tooling loads every environment in CI for
this reason.

## 8. Validation and error reporting

All problems are reported by throwing `ConfigError` (`src/config/errors.js`) with a message that names the offending
key. The loader does not collect multiple errors; the first one wins.

Examples of errors:

- missing `name`
- `servers` empty or missing (and no `hosts`)
- a server string that is not `host` / `host:port`
- a port outside 1–65535
- a `weight` that is not an allowed integer
- a malformed `timeout`
- `retries` / `backoff` in a v3 file
- an unknown `backoff` value
- `overrides` in a v1/v2 file

Warnings (deprecations) never throw; they go to the `warn` callback, which defaults to a no-op.

## 9. Logging configuration (separate file)

Logging is configured in `config/logging.json`, not in upstream files. It is documented here only because people keep
looking for it in this document.

```json
{ "level": "info", "format": "json", "redact": ["authorization", "cookie"] }
```

- `level`: `debug`, `info`, `warn`, `error`.
- `format`: `json` (default in production) or `pretty`.
- `redact`: header names whose values are replaced by `[redacted]`.

The upstream loader does not read this file.

## 10. Plugins

Plugins can contribute extra keys under `x-<plugin>` in an upstream file, e.g. `"x-circuit-breaker": { ... }`. The core
loader ignores these keys (see 6.6); each plugin validates its own section after the core config has loaded.

Writing a plugin:

1. Export `name` and `validate(section, coreConfig)`.
2. Register it in `config/plugins.json`.
3. Document its keys in the plugin's README, not here.

Plugins must not change the internal config object. If you need that, you need a new core key and therefore a design
review.

## 11. Hot reload

The service watches `config/upstreams/` and reloads a file when it changes. Reload is atomic per file: the new config
is loaded and validated completely before it replaces the old one. If loading fails, the old config stays active and
the error is logged with the file name.

Hot reload uses the same `env` as process start. Changing `NODE_ENV` requires a restart.

Connection pools are drained gracefully when servers are removed: in-flight requests finish, new requests go to the
remaining servers.

## 12. FAQ

**Can I use YAML?** No. One format is enough.

**Why did `timeout` change from seconds to a string?** Because we needed sub-second timeouts and a unit-less number is
ambiguous. See 6.2.

**Can a server appear twice?** Yes, the loader does not deduplicate servers. It is almost always a mistake, and the
deploy linter warns about it.

**How do I drain a server without removing it?** See the errata.

**Can overrides add tags?** Yes, but remember arrays are replaced: the override's `tags` replace the base tags.

**Why are unknown keys ignored instead of rejected?** Tooling adds metadata keys, and we did not want every tool
upgrade to require a loader release. Typos in known keys are still caught because required keys go missing.

## 13. Changelog

- **3.0** — Version 3 file format: weighted `servers`, duration `timeout`, structured `retry`, `tls: true` shorthand,
  case-insensitive tags, environment `overrides`.
- **2.4** — `defaults.port` added to v2.
- **2.3** — Deploy linter checks file name against `name`.
- **2.2** — JSON5 support removed again (comments caused merge conflicts in generated files).
- **2.1** — JSON5 support (experimental).
- **2.0** — Version 2 file format: multiple `hosts`, `tls`, `tags`, `retries`/`backoff`.
- **1.x** — Version 1, single host.

## 14. Errata

The following corrections to section 6 were published after the 3.0 release. **They take precedence over the text
above.** The original text is kept unchanged so that links into it stay valid.

- **E1 (6.2, bare numbers).** The sentence "a bare JSON number is interpreted as seconds, like in v2" is wrong. In
  version 3 files a bare JSON number is interpreted as **milliseconds** (`"timeout": 250` means 250 ms). A string
  without a unit (e.g. `"30"`) is invalid.
- **E2 (6.1, weight).** `weight` must be a **non-negative** integer, not a positive one: `"weight": 0` is valid and
  means the server is drained (kept in the list, receives no new traffic). Negative or fractional weights remain
  errors.
