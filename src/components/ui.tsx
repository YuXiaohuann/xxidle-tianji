import { useState, type CSSProperties, type MouseEvent, type ReactNode } from 'react';
import clsx from 'clsx';
import { AlertTriangle, ArrowDown, ArrowUp, X } from 'lucide-react';
import { CATEGORY_META } from '../data/seed';
import type { Category, PriceBasis, PriceRules } from '../types';
import { useUIStore } from '../store/useUIStore';

export function PageHeader({
  eyebrow,
  title,
  desc,
  actions,
}: {
  eyebrow?: string;
  title: string;
  desc?: string;
  actions?: ReactNode;
}) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div>
        {eyebrow && <div className="page-eyebrow">{eyebrow}</div>}
        <h1 className="page-title">{title}</h1>
        {desc && <p className="page-desc">{desc}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function Card({
  title,
  subtitle,
  actions,
  children,
  className,
  bodyClassName,
}: {
  title?: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
}) {
  return (
    <section className={clsx('panel overflow-hidden', className)}>
      {(title || actions || subtitle) && (
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3">
          <div className="min-w-0">
            {title && <div className="section-title">{title}</div>}
            {subtitle && <div className="mt-0.5 text-[10px] text-muted">{subtitle}</div>}
          </div>
          {actions && <div className="flex flex-wrap items-center gap-1.5">{actions}</div>}
        </header>
      )}
      <div className={clsx('p-4', bodyClassName)}>{children}</div>
    </section>
  );
}

export function Stat({
  label,
  value,
  sub,
  icon,
  tone = 'default',
  onClick,
  title,
}: {
  label: string;
  value: ReactNode;
  sub?: ReactNode;
  icon?: ReactNode;
  tone?: 'default' | 'jade' | 'gold' | 'danger';
  onClick?: () => void;
  title?: string;
}) {
  const toneMap = {
    default: 'text-ink',
    jade: 'text-jade',
    gold: 'text-gold',
    danger: 'text-danger',
  };
  const content = (
    <>
      <div className="flex items-start justify-between gap-2">
        <span className="stat-label">{label}</span>
        {icon && <span className="text-muted/70">{icon}</span>}
      </div>
      <div className={clsx('stat-value', toneMap[tone])}>{value}</div>
      {sub && <div className="stat-sub">{sub}</div>}
    </>
  );
  if (onClick) {
    return (
      <button
        type="button"
        className="stat-card w-full text-left transition-colors hover:border-jade/35 focus-visible:border-jade/50"
        onClick={onClick}
        title={title}
      >
        {content}
      </button>
    );
  }
  return <div className="stat-card">{content}</div>;
}

export function Tag({
  children,
  tone = 'default',
  className,
}: {
  children: ReactNode;
  tone?: 'default' | 'jade' | 'gold' | 'danger';
  className?: string;
}) {
  return (
    <span className={clsx('chip', tone === 'jade' && 'chip-jade', tone === 'gold' && 'chip-gold', tone === 'danger' && 'chip-danger', className)}>
      {children}
    </span>
  );
}

export function ItemGlyph({ category, name, size = 'md' }: { category: Category; name: string; size?: 'sm' | 'md' }) {
  const meta = CATEGORY_META[category] ?? CATEGORY_META.other;
  return (
    <span
      className={clsx('item-dot', size === 'sm' && 'h-6 w-6 text-[10px]')}
      style={{ color: meta.color, background: `${meta.color}10`, borderColor: `${meta.color}30` }}
      title={`${meta.name} · ${name}`}
    >
      {name.slice(0, 1)}
    </span>
  );
}

export function Bar({ value, className, tone = 'jade' }: { value: number; className?: string; tone?: 'jade' | 'gold' | 'danger' }) {
  const color = tone === 'gold' ? 'bg-gold' : tone === 'danger' ? 'bg-danger' : 'bg-jade';
  return (
    <div className={clsx('h-1.5 w-full overflow-hidden rounded-full bg-base/70', className)}>
      <div className={clsx('h-full rounded-full transition-all', color)} style={{ width: `${Math.min(100, Math.max(0, value * 100))}%` }} />
    </div>
  );
}

export function Field({
  label,
  hint,
  children,
  className,
}: {
  label: ReactNode;
  hint?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <label className={clsx('block', className)}>
      <span className="field-label">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-[10px] text-muted/80">{hint}</span>}
    </label>
  );
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  className,
}: {
  value: T;
  options: Array<{ value: T; label: string }>;
  onChange: (value: T) => void;
  className?: string;
}) {
  return (
    <div className={clsx('segmented', className)}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          className={value === option.value ? 'active' : ''}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

export function EmptyState({ title, hint, action }: { title: string; hint?: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-line px-4 py-12 text-center">
      <div className="text-[13px] text-ink">{title}</div>
      {hint && <div className="max-w-sm text-[11px] leading-5 text-muted">{hint}</div>}
      {action}
    </div>
  );
}

export function InfoLine({ k, v, tone }: { k: ReactNode; v: ReactNode; tone?: 'jade' | 'gold' | 'danger' }) {
  return (
    <div className="flex items-center justify-between gap-3 py-1.5 text-[11.5px]">
      <span className="text-muted">{k}</span>
      <span className={clsx('num text-right', tone === 'jade' ? 'text-jade' : tone === 'gold' ? 'text-gold' : tone === 'danger' ? 'text-danger' : 'text-ink')}>{v}</span>
    </div>
  );
}

export function CopyText({ text, children, className, style }: { text: string; children?: ReactNode; className?: string; style?: CSSProperties }) {
  const [copied, setCopied] = useState(false);
  const pushToast = useUIStore((state) => state.pushToast);
  const copy = async (event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const area = document.createElement('textarea');
        area.value = text;
        area.style.position = 'fixed';
        area.style.opacity = '0';
        document.body.appendChild(area);
        area.select();
        document.execCommand('copy');
        area.remove();
      }
      setCopied(true);
      pushToast({ kind: 'success', title: '已复制', message: text });
      window.setTimeout(() => setCopied(false), 1200);
    } catch {
      pushToast({ kind: 'error', title: '复制失败', message: '请检查浏览器剪贴板权限。' });
    }
  };
  return (
    <button
      type="button"
      className={clsx('min-w-0 cursor-pointer truncate text-left transition-colors hover:text-jade', copied && 'text-jade', className)}
      onClick={copy}
      style={style}
      title={copied ? '已复制' : `点击复制：${text}`}
    >
      {children ?? text}
    </button>
  );
}

export function MerchantPriceLegend({ className }: { className?: string }) {
  return (
    <span className={clsx('inline-flex flex-col gap-0.5 text-[9px] text-muted/80', className)}>
      <span className="inline-flex items-center gap-1">
        <AlertTriangle size={10} className="text-gold" />
        黄色 ⚠：缺少坊市价格，当前按商人收购价计算
      </span>
      <span className="inline-flex items-center gap-1">
        <AlertTriangle size={10} className="text-danger" />
        红色 ⚠：7 日成交缺失或成交太少，仅供参考
      </span>
    </span>
  );
}

export const PRICE_BASIS_OPTIONS: Array<{ value: PriceBasis; label: string; description: string }> = [
  { value: 'trade', label: '7 日成交价', description: '最近 7 日实际成交中位数' },
  { value: 'buy', label: '卖方最低价', description: '你从市场买入需要支付的价格' },
  { value: 'sell', label: '买方最高价', description: '你卖给市场能拿到的价格' },
  { value: 'merchant', label: '商人收购价', description: 'NPC 回收价' },
  { value: 'none', label: '不计价值', description: '按 0 计算' },
];

export function PriceSettingsPanel({
  rules,
  onChange,
  onClose,
}: {
  rules: PriceRules;
  onChange: (rules: PriceRules) => void;
  onClose: () => void;
}) {
  return (
    <div className="panel w-[360px] p-0">
      <div className="flex items-center justify-between border-b border-line px-4 py-3">
        <div>
          <div className="text-[13px] font-medium text-ink">物品价格</div>
          <div className="mt-0.5 text-[9px] text-muted">产物、消耗品与材料分别取价；材料用于制作成本。</div>
        </div>
        <button className="icon-btn h-7 w-7" onClick={onClose} aria-label="关闭价格设置"><X size={13} /></button>
      </div>
      <div className="space-y-3 p-4">
        <label className="block">
          <span className="field-label">产物</span>
          <select
            className="select h-8 w-full text-[11px]"
            value={rules.output}
            onChange={(event) => onChange({ ...rules, output: event.target.value as PriceBasis })}
          >
            {PRICE_BASIS_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
          <p className="mt-1 text-[9px] leading-4 text-muted/70">
            {PRICE_BASIS_OPTIONS.find((option) => option.value === rules.output)?.description}
          </p>
        </label>
        <label className="block">
          <span className="field-label">消耗品</span>
          <select
            className="select h-8 w-full text-[11px]"
            value={rules.input}
            onChange={(event) => onChange({ ...rules, input: event.target.value as PriceBasis })}
          >
            {PRICE_BASIS_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
          <p className="mt-1 text-[9px] leading-4 text-muted/70">
            {PRICE_BASIS_OPTIONS.find((option) => option.value === rules.input)?.description}
          </p>
        </label>
        <label className="block">
          <span className="field-label">材料价格</span>
          <select
            className="select h-8 w-full text-[11px]"
            value={rules.material}
            onChange={(event) => onChange({ ...rules, material: event.target.value as PriceRules['material'] })}
          >
            {PRICE_BASIS_OPTIONS.filter((option) => option.value !== 'custom').map((option) => (
              <option key={option.value} value={option.value}>{option.label}</option>
            ))}
          </select>
          <p className="mt-1 text-[9px] leading-4 text-muted/70">
            制作配方中的矿石、木材、草药、鱼获等材料按此口径计价
          </p>
        </label>
        <label className="block">
          <span className="field-label">缺价时</span>
          <select
            className="select h-8 w-full text-[11px]"
            value={rules.missing}
            onChange={(event) => onChange({ ...rules, missing: event.target.value as PriceRules['missing'] })}
          >
            <option value="merchant">商人收购价</option>
            <option value="none">不计价值</option>
          </select>
          <p className="mt-1 text-[9px] leading-4 text-muted/70">
            {rules.missing === 'merchant' ? 'NPC 回收价' : '按 0 计算'}
          </p>
        </label>
        <p className="text-[9px] leading-4 text-muted/70">
          数值来自当前价格簿；所选价格缺失时，按上面的「缺价时」口径计算。
        </p>
      </div>
    </div>
  );
}

export function SortHeader<K extends string>({
  label,
  sortKey,
  activeKey,
  dir,
  onSort,
  align = 'left',
  className,
  title,
}: {
  label: string;
  sortKey: K;
  activeKey: K;
  dir: 'asc' | 'desc';
  onSort: (key: K) => void;
  align?: 'left' | 'right';
  className?: string;
  title?: string;
}) {
  const active = sortKey === activeKey;
  return (
    <th
      className={clsx(align === 'right' && 'text-right', className)}
      aria-sort={active ? (dir === 'asc' ? 'ascending' : 'descending') : 'none'}
    >
      <button
        type="button"
        onClick={() => onSort(sortKey)}
        className={clsx(
          'flex w-full items-center gap-1 whitespace-nowrap transition-colors hover:text-ink focus-visible:text-jade',
          active && 'text-jade',
          align === 'right' && 'justify-end',
        )}
        title={title ?? `点击按${label}排序`}
      >
        {label}
        {active ? (dir === 'asc' ? <ArrowUp size={10} /> : <ArrowDown size={10} />) : null}
      </button>
    </th>
  );
}
