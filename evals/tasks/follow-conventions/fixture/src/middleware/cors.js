export function cors({ origin, maxAgeSec }) {
  return (req, next) => {
    const res = next();
    return {
      ...res,
      headers: { ...res.headers, 'Access-Control-Allow-Origin': origin, 'Access-Control-Max-Age': String(maxAgeSec) },
    };
  };
}
