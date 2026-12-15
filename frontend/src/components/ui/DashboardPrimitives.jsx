import React, { useEffect, useRef, useState } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import { Check, Copy } from 'lucide-react';
import { CommandSurface, FS_TRANSITIONS } from './CommandSurface';

const TONE_MAP = {
  neutral: {
    bg: 'var(--fs-surface-2)',
    border: 'var(--fs-border)',
    text: 'var(--fs-text-muted)',
    dot: 'var(--fs-text-subtle)',
  },
  blue: {
    bg: 'var(--fs-info-bg)',
    border: 'var(--fs-info-border)',
    text: 'var(--fs-info-text)',
    dot: 'var(--fs-blue)',
  },
  cyan: {
    bg: 'var(--fs-accent-soft)',
    border: 'var(--fs-glass-border)',
    text: 'var(--fs-cyan)',
    dot: 'var(--fs-cyan)',
  },
  green: {
    bg: 'var(--fs-success-bg)',
    border: 'var(--fs-success-border)',
    text: 'var(--fs-success-text)',
    dot: 'var(--fs-green)',
  },
  amber: {
    bg: 'var(--fs-warning-bg)',
    border: 'var(--fs-warning-border)',
    text: 'var(--fs-warning-text)',
    dot: 'var(--fs-amber)',
  },
  red: {
    bg: 'var(--fs-error-bg)',
    border: 'var(--fs-error-border)',
    text: 'var(--fs-error-text)',
    dot: 'var(--fs-red)',
  },
};

export function StatusIndicator({
  label,
  tone = 'neutral',
  pulse = false,
  size = 'sm',
  className = '',
}) {
  const reducedMotion = useReducedMotion();
  const t = TONE_MAP[tone] || TONE_MAP.neutral;
  const pad = size === 'xs' ? 'px-2 py-0.5 text-[10px]' : 'px-2.5 py-1 text-[11px]';

  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border font-mono font-semibold leading-none whitespace-nowrap ${pad} ${className}`}
      style={{
        backgroundColor: t.bg,
        borderColor: t.border,
        color: t.text,
      }}
    >
      <span
        className={`w-1.5 h-1.5 rounded-full shrink-0 ${
          pulse && !reducedMotion ? 'animate-pulse' : ''
        }`}
        style={{ backgroundColor: t.dot }}
      />
      <span>{label}</span>
    </span>
  );
}

export function ConnectionBadge({
  label,
  state,
  icon: Icon = null,
  className = '',
}) {
  const norm = String(state || '').toUpperCase();
  let tone = 'neutral';
  let statusText = norm || 'UNKNOWN';
  let pulse = false;

  if (norm === 'CONNECTED' || norm === 'ONLINE') {
    tone = 'green';
    pulse = true;
  } else if (norm === 'CONNECTING' || norm === 'SYNCING') {
    tone = 'blue';
    pulse = true;
  } else if (norm === 'INTERRUPTED' || norm === 'STREAM CUT') {
    tone = 'red';
    pulse = true;
  } else if (norm === 'DISCONNECTED' || norm === 'UNAVAILABLE' || norm === 'ERROR' || norm === 'OFFLINE') {
    tone = 'amber';
  }

  const t = TONE_MAP[tone];
  return (
    <div
      className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border text-[11px] font-mono transition-colors ${className}`}
      style={{
        backgroundColor: t.bg,
        borderColor: t.border,
        color: t.text,
      }}
    >
      <span
        className={`w-2 h-2 rounded-full shrink-0 ${pulse ? 'animate-pulse' : ''}`}
        style={{ backgroundColor: t.dot }}
      />
      {Icon && <Icon className="w-3.5 h-3.5 shrink-0" />}
      {label && <span className="opacity-75 hidden sm:inline">{label}:</span>}
      <span className="font-semibold">{statusText}</span>
    </div>
  );
}

export function SectionHeader({
  eyebrow = null,
  title,
  description = null,
  icon: Icon = null,
  actions = null,
  className = '',
}) {
  return (
    <div className={`flex flex-wrap items-end justify-between gap-4 ${className}`}>
      <div className="space-y-1 min-w-0">
        {eyebrow && (
          <div className="fs-type-mono-meta flex items-center gap-2" style={{ color: 'var(--fs-cyan)' }}>
            {Icon && <Icon className="w-3.5 h-3.5 shrink-0" />}
            <span>{eyebrow}</span>
          </div>
        )}
        <h2 className="fs-type-title sm:text-xl font-display font-bold tracking-tight">
          {title}
        </h2>
        {description && (
          <p className="text-xs sm:text-sm fs-text-muted max-w-3xl leading-relaxed">
            {description}
          </p>
        )}
      </div>
      {actions && (
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {actions}
        </div>
      )}
    </div>
  );
}

function useAnimatedCount(targetValue, enabled = true) {
  const numericTarget = typeof targetValue === 'number' && Number.isFinite(targetValue)
    ? targetValue
    : null;
  const [display, setDisplay] = useState(numericTarget ?? 0);
  const prevRef = useRef(numericTarget ?? 0);

  useEffect(() => {
    if (numericTarget === null) return undefined;
    if (!enabled) {
      prevRef.current = numericTarget;
      setDisplay(numericTarget);
      return undefined;
    }

    const start = prevRef.current;
    const diff = numericTarget - start;
    if (diff === 0) {
      setDisplay(numericTarget);
      return undefined;
    }

    let rafId = null;
    const duration = 320;
    const startTime = performance.now();

    const step = (now) => {
      const p = Math.min(1, (now - startTime) / duration);
      const eased = 1 - Math.pow(1 - p, 3);
      setDisplay(Math.round(start + diff * eased));
      if (p < 1) {
        rafId = requestAnimationFrame(step);
      } else {
        prevRef.current = numericTarget;
      }
    };

    rafId = requestAnimationFrame(step);
    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      prevRef.current = numericTarget;
    };
  }, [numericTarget, enabled]);

  return numericTarget === null ? targetValue : display.toLocaleString();
}

export function MetricCard({
  label,
  value,
  sub = null,
  icon: Icon = null,
  tone = 'neutral',
  loading = false,
  unavailable = false,
  badge = null,
  onClick = null,
}) {
  const reducedMotion = useReducedMotion();
  const t = TONE_MAP[tone] || TONE_MAP.neutral;

  const isNumeric = typeof value === 'number' && Number.isFinite(value);
  const animatedDisplay = useAnimatedCount(
    isNumeric ? value : null,
    !reducedMotion && !loading && !unavailable
  );

  const renderedValue = loading
    ? '...'
    : unavailable
    ? 'Unavailable'
    : isNumeric
    ? animatedDisplay
    : value;

  const accentColor =
    tone === 'neutral' ? 'var(--fs-text)' : t.dot;

  return (
    <motion.div
      whileHover={reducedMotion ? undefined : { y: -2 }}
      transition={FS_TRANSITIONS.fast}
      className="h-full"
    >
      <CommandSurface
        compact
        hoverable
        glow={tone === 'red' ? 'red' : tone === 'green' ? 'green' : tone === 'amber' ? 'amber' : 'none'}
        className={`h-full flex flex-col justify-between ${onClick ? 'cursor-pointer' : ''}`}
        onClick={onClick || undefined}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-mono fs-text-muted uppercase tracking-wider font-semibold truncate">
            {label}
          </span>
          {Icon && (
            <div
              className="w-8 h-8 rounded-xl border flex items-center justify-center shrink-0"
              style={{
                backgroundColor: t.bg,
                borderColor: t.border,
              }}
            >
              <Icon className="w-4 h-4" style={{ color: accentColor }} />
            </div>
          )}
        </div>

        <div className="mt-3 flex items-baseline justify-between gap-2">
          <div
            className="text-2xl sm:text-[1.75rem] font-bold font-mono tracking-tight truncate"
            style={{ color: unavailable ? 'var(--fs-amber)' : accentColor }}
          >
            {renderedValue}
          </div>
          {badge}
        </div>

        {sub && (
          <div className="mt-1.5 text-[11px] font-mono fs-text-subtle truncate" title={String(sub)}>
            {sub}
          </div>
        )}
      </CommandSurface>
    </motion.div>
  );
}

export function DashboardPanel({
  title,
  subtitle = null,
  icon = null,
  status = null,
  actions = null,
  glow = 'none',
  variant = 'default',
  padding = null,
  className = '',
  bodyClassName = '',
  children,
}) {
  return (
    <CommandSurface
      title={title}
      subtitle={subtitle}
      icon={icon}
      status={status}
      actions={actions}
      glow={glow}
      variant={variant}
      padding={padding}
      className={className}
      bodyClassName={bodyClassName}
    >
      {children}
    </CommandSurface>
  );
}

export function EmptyState({
  icon: Icon = null,
  title,
  description = null,
  action = null,
  compact = false,
}) {
  return (
    <div
      className={`text-center font-mono rounded-2xl border border-dashed flex flex-col items-center justify-center gap-2.5 ${
        compact ? 'p-5' : 'p-8 sm:p-10'
      }`}
      style={{
        backgroundColor: 'var(--fs-surface-2)',
        borderColor: 'var(--fs-border-strong)',
      }}
    >
      {Icon && (
        <div
          className="w-10 h-10 rounded-2xl border flex items-center justify-center"
          style={{
            backgroundColor: 'var(--fs-surface)',
            borderColor: 'var(--fs-border)',
          }}
        >
          <Icon className="w-5 h-5" style={{ color: 'var(--fs-text-subtle)' }} />
        </div>
      )}
      <div className="font-display font-semibold text-sm">{title}</div>
      {description && (
        <p className="text-xs fs-text-muted max-w-md leading-relaxed">
          {description}
        </p>
      )}
      {action && <div className="pt-1">{action}</div>}
    </div>
  );
}

export function ForensicHashField({
  label,
  value,
  placeholder = 'Awaiting hash...',
  icon: Icon = null,
  tone = 'cyan',
  badge = null,
  compact = false,
  className = '',
}) {
  const [copied, setCopied] = useState(false);

  const toneColor =
    tone === 'green'
      ? 'var(--fs-green)'
      : tone === 'amber'
      ? 'var(--fs-amber)'
      : tone === 'red'
      ? 'var(--fs-red)'
      : tone === 'blue'
      ? 'var(--fs-blue)'
      : tone === 'muted'
      ? 'var(--fs-text-muted)'
      : 'var(--fs-cyan)';

  const handleCopy = async () => {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(String(value));
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // Clipboard API blocked
    }
  };

  return (
    <div
      className={`rounded-xl border ${compact ? 'p-2.5' : 'p-3'} space-y-1.5 min-w-0 ${className}`}
      style={{
        backgroundColor: 'var(--fs-surface-2)',
        borderColor: 'var(--fs-border)',
      }}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-[10px] font-mono fs-text-subtle uppercase tracking-wider flex items-center gap-1.5 min-w-0 truncate">
          {Icon && <Icon className="w-3 h-3 shrink-0" />}
          <span className="truncate">{label}</span>
          {badge}
        </span>
        {value && (
          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-mono fs-text-muted hover:text-[var(--fs-text)] transition-colors shrink-0"
            title={`Copy ${label}`}
            aria-label={`Copy ${label}`}
          >
            {copied ? (
              <>
                <Check className="w-3 h-3" style={{ color: 'var(--fs-green)' }} />
                <span style={{ color: 'var(--fs-green)' }}>Copied</span>
              </>
            ) : (
              <>
                <Copy className="w-3 h-3" />
                <span>Copy</span>
              </>
            )}
          </button>
        )}
      </div>
      <div
        className="text-[11px] font-mono break-all leading-relaxed select-all"
        style={{ color: value ? toneColor : 'var(--fs-text-subtle)' }}
      >
        {value || placeholder}
      </div>
    </div>
  );
}
