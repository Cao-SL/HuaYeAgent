# Code conventions

This service is small, but it is maintained by several teams. Please follow these rules so that new code looks and
behaves like the existing code. Reviewers will reject PRs that don't.

## Errors

All errors that can reach a client are subclasses of `AppError` (`src/errors/app-error.js`).

1. **One class per file**: `src/errors/<kebab-case-name>.js`, e.g. `NotFoundError` lives in
   `src/errors/not-found-error.js`.
2. Every class declares `static code` (SCREAMING_SNAKE_CASE, stable, part of the public API) and `static status`
   (HTTP status).
3. **Constructor signature is always `(message, { details, cause } = {})`** and forwards both to `super`. Do not add
   positional parameters: errors are rebuilt from JSON by `errorFromJSON()` (used by the job runner and by the
   client SDK), which only knows `message` and `details`. Anything an error needs must live in `details`.
4. Re-export the class from `src/errors/index.js`.
5. **Register the class in `ERROR_CLASSES` in `src/errors/registry.js`.** Unregistered errors cannot be
   deserialized and are missing from the `GET /_errors` catalog that the client SDK is generated from.
6. If an error needs extra response headers, override `headers()`. Because the instance may have been rebuilt from
   JSON, `headers()` must derive everything from `this.details`, never from constructor-only state.

The error handler (`src/middleware/error-handler.js`) turns any thrown `AppError` into

```json
{ "error": { "code": "...", "message": "...", "details": { } } }
```

with the class's `status` and the headers from `headers()`. Never build error responses by hand in middleware or
routes — throw instead.

## Configuration

- All options are declared in `src/config/schema.js`. Unknown keys are rejected, so an option that is not in the
  schema cannot be used at all.
- Every option has a default in the schema. Optional features are nullable objects that default to `null`
  (= disabled), see `cors`.
- Validation failures throw `ConfigError` whose `details.path` is the dotted path of the bad value
  (e.g. `cors.maxAgeSec`).
- Every option must be documented in `docs/CONFIG.md` in the same PR.

## Middleware

- A middleware is a factory returning `(req, next) => response`. File: `src/middleware/<kebab-case>.js`.
- Order is defined in one place, `buildPipeline()` in `src/app.js`. `requestId` is always first and the
  `errorHandler` second, so that every response — including errors — carries `X-Request-Id`. Anything that can
  throw must come after `errorHandler`.
- Never call `Date.now()` directly. Time comes from `deps.now` (injected in `createApp`) so tests can control it.

## Tests

`node --test`. Tests live in `test/` and use `createApp(config, { now })` with a fake clock.
