# Migrating from `fetchJson` to `request`

`src/lib/legacy-http.js` (`fetchJson`) is deprecated and will be deleted. New code uses `request()` from
`src/lib/http.js`.

## Differences

| `fetchJson(url, opts)`            | `request({ url, ... })`                      |
| --------------------------------- | -------------------------------------------- |
| returns the parsed body           | returns `{ status, headers, data }`          |
| `opts.method`                     | `method` (default `'GET'`)                   |
| `opts.qs`                         | `query`                                      |
| `opts.json`                       | `body`                                       |
| `opts.headers`                    | `headers`                                    |
| `opts.raw: true` (body as string) | `responseType: 'text'`                       |
| error: `err.statusCode`           | error: `err.status` (an `HttpError`)         |
| error: `err.body`                 | error: `err.data`                            |

## Examples

```js
// before
const user = await fetchJson(`${API}/users/${id}`);
const page = await fetchJson(`${API}/users`, { qs: { page: 2 } });
const created = await fetchJson(`${API}/orders`, { method: 'POST', json: order });

// after
const { data: user } = await request({ url: `${API}/users/${id}` });
const { data: page } = await request({ url: `${API}/users`, query: { page: 2 } });
const { data: created } = await request({ url: `${API}/orders`, method: 'POST', body: order });
```

Error handling:

```js
// before
} catch (e) {
  if (e.statusCode === 404) return null;
  throw e;
}

// after
} catch (e) {
  if (e instanceof HttpError && e.status === 404) return null;
  throw e;
}
```

## Notes

- Log messages, metric names and analytics event names that mention `fetchJson` are consumed by dashboards and
  alerts. **Do not rename them** as part of the migration; they will be cleaned up separately.
- `fetchJsonp` (`src/lib/jsonp.js`) is a different API for a legacy partner and is out of scope.
- The response cache (`src/lib/cache.js`) has its own `fetchJson(key, loader)` method. It is unrelated to the HTTP
  client and keeps its name.
