/** Sliding-window limit, one window per key (a signed-in person or an address). */
export function createLimit(max, windowMs, message) {
  const hits = new Map();
  const allow = (key, now = Date.now()) => {
    const recent = (hits.get(key) || []).filter((at) => now - at < windowMs);
    if (hits.size > 5000) for (const [other, times] of hits) if (now - times.at(-1) >= windowMs) hits.delete(other);
    if (recent.length >= max) {
      hits.set(key, recent);
      return false;
    }
    recent.push(now);
    hits.set(key, recent);
    return true;
  };
  const guard = (req, res, next) => {
    if (allow(req.user ? `user:${req.user.name}` : `ip:${req.ip}`)) return next();
    res.set('Retry-After', String(Math.ceil(windowMs / 1000))).status(429).json({ error: message });
  };
  return { allow, guard };
}
