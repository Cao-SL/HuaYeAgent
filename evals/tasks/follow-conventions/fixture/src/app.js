import { validateConfig } from './config/schema.js';
import { cors } from './middleware/cors.js';
import { errorHandler } from './middleware/error-handler.js';
import { logger } from './middleware/logger.js';
import { requestId } from './middleware/request-id.js';
import { createRouter } from './router.js';

/** The single place where middleware order is defined (see docs/CONVENTIONS.md#middleware). */
export function buildPipeline(config, deps) {
  return [
    requestId(),
    errorHandler({ log: deps.log }),
    logger({ level: config.logLevel, now: deps.now, log: deps.log }),
    ...(config.cors ? [cors(config.cors)] : []),
  ];
}

/**
 * @param rawConfig see docs/CONFIG.md
 * @param deps { now?: () => number, log?: (level, msg) => void }
 */
export function createApp(rawConfig = {}, { now = Date.now, log = () => {} } = {}) {
  const config = validateConfig(rawConfig);
  const deps = { now, log };
  const pipeline = buildPipeline(config, deps);
  const route = createRouter();

  return {
    config,
    /** req: { method, path, ip, headers?, body? } -> { status, headers, body } */
    handle(req) {
      const run = (i) => (i < pipeline.length ? pipeline[i](req, () => run(i + 1)) : route(req));
      return run(0);
    },
  };
}
