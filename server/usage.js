const MAX_USAGE = 5000;

export function createUsage(document) {
  if (!Array.isArray(document.value)) document.save([]);
  const list = document.value;
  return {
    record({ provider, action, user, ok = true, units = 1, detail = '' }) {
      if (!['roboflow', 'gemini', 'openrouter'].includes(provider) || !action) return;
      list.push({
        at: new Date().toISOString(),
        provider,
        action: String(action).slice(0, 40),
        user: user ? String(user).slice(0, 40) : null,
        ok: Boolean(ok),
        units: Math.max(1, Math.min(1000, Number(units) || 1)),
        detail: String(detail || '').slice(0, 200)
      });
      if (list.length > MAX_USAGE) list.splice(0, list.length - MAX_USAGE);
      document.save(list);
    },
    summary() {
      const byProvider = {};
      for (const row of list) {
        const item = byProvider[row.provider] ||= { calls: 0, ok: 0, failed: 0, units: 0, actions: {} };
        item.calls += 1;
        item.units += row.units;
        if (row.ok) item.ok += 1;
        else item.failed += 1;
        item.actions[row.action] = (item.actions[row.action] || 0) + 1;
      }
      return {
        total: list.length,
        providers: byProvider,
        recent: list.slice(-20).reverse()
      };
    }
  };
}

export function checkUsage() {
  const document = { value: [], save(next = this.value) { this.value = next; } };
  const usage = createUsage(document);
  usage.record({ provider: 'gemini', action: 'voice', user: 'admin', ok: true });
  usage.record({ provider: 'openrouter', action: 'chat', user: 'admin', ok: false });
  const summary = usage.summary();
  if (summary.total !== 2 || summary.providers.gemini.ok !== 1 || summary.providers.openrouter.failed !== 1) {
    throw new Error('usage');
  }
  console.log('usage ok');
}

if (import.meta.url === `file://${process.argv[1]}`) checkUsage();
