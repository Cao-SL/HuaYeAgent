// Gateway configuration. Edited on Windows; keep CRLF line endings.
export const config = {
  server: {
    host: '127.0.0.1',
    port: 3000,
    trustProxy: false,
  },
  logging: {
    level: 'info',
    format: 'json',
  },
  upstreams: [
    { name: 'users', url: 'http://localhost:4001', port: 4001 },
    { name: 'orders', url: 'http://localhost:4002', port: 4002 },
  ],
};

export function describe() {
  return `${config.server.host}:${config.server.port} (${config.upstreams.length} upstreams)`;
}
