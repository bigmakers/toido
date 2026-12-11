// メモリ内の簡易レート制限（固定ウィンドウ）。1プロセス構成前提。
export function createLimiter({ windowMs, max }) {
  const buckets = new Map();
  let lastSweep = Date.now();
  return {
    /** 許可なら true。 */
    hit(key, now = Date.now()) {
      if (windowMs <= 0) return true;
      if (now - lastSweep > Math.max(windowMs, 60_000)) {
        for (const [k, b] of buckets) if (now - b.start >= windowMs) buckets.delete(k);
        lastSweep = now;
      }
      let b = buckets.get(key);
      if (!b || now - b.start >= windowMs) {
        b = { start: now, count: 0 };
        buckets.set(key, b);
      }
      b.count += 1;
      return b.count <= max;
    },
    reset() { buckets.clear(); },
  };
}
