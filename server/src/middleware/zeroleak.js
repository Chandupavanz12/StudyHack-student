import crypto from 'crypto';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);

/**
 * Resilient ZeroLeak Express middleware.
 * - Uses `zeroleak-node` if installed locally or via npm.
 * - Falls back to non-blocking HTTP telemetry to `zeroleakUrl` (e.g. http://localhost:8000)
 *   monitoring failed logins, brute-force attempts, rate limits, and 5xx errors without
 *   affecting existing StudyHack routes, latency, or availability.
 */
export function zeroLeakMiddleware(options = {}) {
  const zeroleakUrl = String(options.zeroleakUrl || process.env.ZEROLEAK_URL || 'http://localhost:8000').replace(/\/+$/, '');
  const integrationKey = String(options.integrationKey || process.env.ZEROLEAK_INTEGRATION_KEY || 'zl_site_hJdr6CK8sAOO-toM');
  const apiSecret = String(
    options.apiSecret ||
      process.env.ZEROLEAK_API_SECRET ||
      process.env.zl_sec_5_uzSpgA9KJfkg5FkP61VED5FOImIbmB ||
      'zl_sec_5_uzSpgA9KJfkg5FkP61VED5FOImIbmB'
  );

  // Use official zeroleak-node package if present
  try {
    const pkg = require('zeroleak-node');
    if (pkg && typeof pkg.zeroLeakMiddleware === 'function') {
      return pkg.zeroLeakMiddleware({ zeroleakUrl, integrationKey, apiSecret });
    }
  } catch {
    // Package not installed; use built-in non-blocking telemetry fallback
  }

  const failedLoginCounts = new Map();

  return function zeroLeakMonitor(req, res, next) {
    const startMs = Date.now();
    const ip =
      (req.headers['x-forwarded-for'] && String(req.headers['x-forwarded-for']).split(',')[0].trim()) ||
      req.ip ||
      req.socket?.remoteAddress ||
      'unknown';

    res.on('finish', () => {
      if (!zeroleakUrl || !integrationKey) return;

      const status = res.statusCode;
      const path = req.originalUrl || req.url || '/';
      const isAuthRoute = path.startsWith('/api/auth');
      let eventType = 'request';
      let severity = 'info';
      let failCount = 0;

      if (isAuthRoute && (status === 401 || status === 403 || status === 400)) {
        const key = `${ip}:${path}`;
        const prev = failedLoginCounts.get(key) || { count: 0, ts: Date.now() };
        const withinWindow = Date.now() - prev.ts < 15 * 60 * 1000;
        failCount = withinWindow ? prev.count + 1 : 1;
        failedLoginCounts.set(key, { count: failCount, ts: Date.now() });
        if (failedLoginCounts.size > 5000) failedLoginCounts.clear();

        eventType = failCount >= 5 ? 'brute_force_attempt' : 'auth_failure';
        severity = failCount >= 5 ? 'high' : 'medium';
      } else if (status === 429) {
        eventType = 'rate_limit_exceeded';
        severity = 'medium';
      } else if (status >= 500) {
        eventType = 'server_error';
        severity = 'high';
      }

      const payload = JSON.stringify({
        integrationKey,
        eventType,
        severity,
        method: req.method,
        path,
        statusCode: status,
        ip,
        userAgent: req.headers['user-agent'] || '',
        durationMs: Date.now() - startMs,
        failedAttempts: failCount || undefined,
        timestamp: new Date().toISOString(),
      });

      const signature = apiSecret
        ? crypto.createHmac('sha256', apiSecret).update(payload).digest('hex')
        : '';

      fetch(`${zeroleakUrl}/api/ingest`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-zeroleak-key': integrationKey,
          'x-zeroleak-signature': signature,
        },
        body: payload,
        signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(1500) : undefined,
      }).catch(() => {});
    });

    return next();
  };
}
