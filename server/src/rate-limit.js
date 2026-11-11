// In-memory rate limit, per client IP. State resets on restart, which is fine for one
// always-on instance. Needs `app.set("trust proxy", 1)` behind Render so req.ip is the
// real client and not the proxy.

export function rateLimit({ max, windowMs, now = Date.now }) {
  const hits = new Map(); // ip -> request timestamps inside the window

  // Drop idle clients so the map cannot grow without bound.
  const sweep = setInterval(() => {
    const cutoff = now() - windowMs;
    for (const [ip, times] of hits) {
      if (times[times.length - 1] <= cutoff) hits.delete(ip);
    }
  }, windowMs);
  sweep.unref();

  return function limiter(req, res, next) {
    const t = now();
    const recent = (hits.get(req.ip) || []).filter((x) => x > t - windowMs);
    if (recent.length >= max) {
      const retryAfter = Math.ceil((recent[0] + windowMs - t) / 1000);
      res.set("Retry-After", String(retryAfter));
      return res.status(429).json({ error: "Too many requests. Please wait a moment and try again." });
    }
    recent.push(t);
    hits.set(req.ip, recent);
    next();
  };
}
