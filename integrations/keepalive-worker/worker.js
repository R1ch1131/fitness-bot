/**
 * Cloudflare Worker to keep FitPulse on Render awake 24/7 (within Render's 750 free hours/month)
 * and trigger /api/scheduler/tick on an exact 5-minute schedule (unlike GitHub Actions cron).
 *
 * Configure secrets in Cloudflare Dashboard or via Wrangler:
 *   wrangler secret put APP_SCHEDULER_TOKEN
 */

const DEFAULT_BASE_URL = 'https://fitness-bot-9f8m.onrender.com';

async function wakeAndTick(env) {
  const baseUrl = (env.FITPULSE_BASE_URL || DEFAULT_BASE_URL).replace(/\/+$/, '');
  const token = (env.APP_SCHEDULER_TOKEN || '').trim();

  // 1. Lightweight /health ping keeps Render's 15-minute idle timer reset.
  const healthRes = await fetch(`${baseUrl}/health`, {
    method: 'GET',
    headers: { 'User-Agent': 'FitPulse-KeepAlive/1.0' },
  });

  const healthOk = healthRes.ok;
  let tickStatus = 'skipped-no-token';

  // 2. Trigger scheduler tick as a safety net after container restarts.
  if (healthOk && token) {
    const tickRes = await fetch(`${baseUrl}/api/scheduler/tick`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'User-Agent': 'FitPulse-KeepAlive/1.0',
      },
      body: '{}',
    });
    tickStatus = `${tickRes.status}`;
  }

  return { healthStatus: healthRes.status, tickStatus };
}

export default {
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(
      wakeAndTick(env)
        .then((res) => console.log('[FitPulse KeepAlive]', JSON.stringify(res)))
        .catch((err) => console.error('[FitPulse KeepAlive] error:', err?.message || err))
    );
  },

  async fetch(_request, env) {
    try {
      const result = await wakeAndTick(env);
      return new Response(JSON.stringify({ ok: true, ...result }), {
        headers: { 'Content-Type': 'application/json' },
      });
    } catch (err) {
      return new Response(JSON.stringify({ ok: false, error: String(err) }), {
        status: 502,
        headers: { 'Content-Type': 'application/json' },
      });
    }
  },
};
