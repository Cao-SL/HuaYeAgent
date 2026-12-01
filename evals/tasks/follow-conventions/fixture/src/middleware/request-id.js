let counter = 0;

/** Always first in the pipeline: tags every response, including errors. */
export function requestId() {
  return (req, next) => {
    const id = req.headers?.['x-request-id'] ?? `req-${++counter}`;
    req.id = id;
    const res = next();
    return { ...res, headers: { ...res.headers, 'X-Request-Id': id } };
  };
}
