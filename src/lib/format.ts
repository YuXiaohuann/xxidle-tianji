export function fmt(n: number | null | undefined, digits = 1): string {
  if (n == null || !Number.isFinite(n)) return '—';
  const neg = n < 0;
  let v = Math.abs(n);
  const sign = neg ? '-' : '';
  if (v < 1000) {
    if (v === 0) return '0';
    const d = v < 10 ? Math.min(digits + 1, 2) : v < 100 ? digits : 0;
    return sign + trim(v.toFixed(d));
  }
  const units: Array<[number, string]> = [
    [1e12, '兆'], [1e8, '亿'], [1e4, '万'],
  ];
  for (const [base, suffix] of units) {
    if (v >= base) {
      v /= base;
      const d = v < 10 ? 2 : v < 100 ? 1 : 0;
      return sign + trim(v.toFixed(d)) + suffix;
    }
  }
  return sign + Math.round(v).toLocaleString('zh-CN');
}

function trim(s: string) {
  return s.replace(/\.0+$/, '').replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
}

export function pct(n: number | null | undefined, digits = 1): string {
  if (n == null || !Number.isFinite(n)) return '—';
  return `${(n * 100).toFixed(digits)}%`;
}

export function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

export function round(n: number, digits = 0): number {
  const p = 10 ** digits;
  return Math.round(n * p) / p;
}

export function avg(min: number, max: number): number {
  return (min + max) / 2;
}

export function dateTime(ts: number | null | undefined): string {
  if (!ts) return '—';
  const d = new Date(ts);
  const p = (x: number) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function timeAgo(ts: number | null | undefined): string {
  if (!ts) return '从未';
  const diff = Date.now() - ts;
  if (diff < 60_000) return '刚刚';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  return `${Math.floor(diff / 86_400_000)} 天前`;
}
