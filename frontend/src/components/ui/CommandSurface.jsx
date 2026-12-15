import React from 'react';
import { motion, useReducedMotion } from 'framer-motion';

/* ============================================================================
   FRAME SEAL 2.0 — REUSABLE MOTION FOUNDATION (Transform & Opacity Only)
   ============================================================================ */

export const FS_EASE = [0.22, 1, 0.36, 1];

export const FS_TRANSITIONS = {
  fast: { duration: 0.18, ease: FS_EASE },
  base: { duration: 0.36, ease: FS_EASE },
  cinematic: { duration: 0.62, ease: FS_EASE },
  page: { duration: 0.2, ease: FS_EASE },
  reduced: { duration: 0 },
};

export const fsFadeIn = {
  hidden: { opacity: 0 },
  visible: { opacity: 1 },
};

export const fsSlideUp = {
  hidden: { opacity: 0, y: 16 },
  visible: { opacity: 1, y: 0 },
};

export const fsSlideDown = {
  hidden: { opacity: 0, y: -14 },
  visible: { opacity: 1, y: 0 },
};

export const fsScaleReveal = {
  hidden: { opacity: 0, scale: 0.96 },
  visible: { opacity: 1, scale: 1 },
};

export const fsStaggerContainer = {
  hidden: {},
  visible: {
    transition: {
      staggerChildren: 0.06,
      delayChildren: 0.04,
    },
  },
};

export const fsStaggerItem = {
  hidden: { opacity: 0, y: 14 },
  visible: {
    opacity: 1,
    y: 0,
    transition: FS_TRANSITIONS.base,
  },
};

export const fsPageTransition = {
  initial: { opacity: 0, y: 8 },
  animate: { opacity: 1, y: 0 },
  exit: { opacity: 0, y: -6 },
  transition: FS_TRANSITIONS.page,
};

export const MOTION_PRESETS = {
  fadeIn: fsFadeIn,
  slideUp: fsSlideUp,
  slideDown: fsSlideDown,
  scaleReveal: fsScaleReveal,
};

const SURFACE_VARIANT_STYLES = {
  default: {
    backgroundColor: 'var(--fs-surface)',
    borderColor: 'var(--fs-border)',
    boxShadow: 'var(--fs-shadow-card)',
  },
  recessed: {
    backgroundColor: 'var(--fs-surface-2)',
    borderColor: 'var(--fs-border)',
  },
  alt: {
    backgroundColor: 'var(--fs-bg-alt)',
    borderColor: 'var(--fs-border)',
  },
  glass: {
    background: 'var(--fs-glass-bg)',
    borderColor: 'var(--fs-glass-border)',
    boxShadow: 'var(--fs-shadow-card)',
    backdropFilter: 'blur(16px)',
    WebkitBackdropFilter: 'blur(16px)',
  },
};

const GLOW_STYLES = {
  none: null,
  blue: 'var(--fs-glow-blue)',
  cyan: 'var(--fs-glow-cyan)',
  amber: 'var(--fs-glow-amber)',
  red: 'var(--fs-glow-red)',
  green: 'var(--fs-glow-green)',
};

const STATUS_TONE_STYLES = {
  neutral: {
    backgroundColor: 'var(--fs-surface-2)',
    borderColor: 'var(--fs-border)',
    color: 'var(--fs-text-muted)',
    dotColor: 'var(--fs-text-subtle)',
  },
  blue: {
    backgroundColor: 'var(--fs-info-bg)',
    borderColor: 'var(--fs-info-border)',
    color: 'var(--fs-info-text)',
    dotColor: 'var(--fs-blue)',
  },
  cyan: {
    backgroundColor: 'var(--fs-accent-soft)',
    borderColor: 'var(--fs-glass-border)',
    color: 'var(--fs-cyan)',
    dotColor: 'var(--fs-cyan)',
  },
  green: {
    backgroundColor: 'var(--fs-success-bg)',
    borderColor: 'var(--fs-success-border)',
    color: 'var(--fs-success-text)',
    dotColor: 'var(--fs-green)',
  },
  amber: {
    backgroundColor: 'var(--fs-warning-bg)',
    borderColor: 'var(--fs-warning-border)',
    color: 'var(--fs-warning-text)',
    dotColor: 'var(--fs-amber)',
  },
  red: {
    backgroundColor: 'var(--fs-error-bg)',
    borderColor: 'var(--fs-error-border)',
    color: 'var(--fs-error-text)',
    dotColor: 'var(--fs-red)',
  },
};

function renderHeaderIcon(IconOrElement) {
  if (!IconOrElement) return null;
  if (React.isValidElement(IconOrElement)) return IconOrElement;
  if (typeof IconOrElement === 'function' || typeof IconOrElement === 'object') {
    const IconComp = IconOrElement;
    return <IconComp className="w-4 h-4 shrink-0" style={{ color: 'var(--fs-cyan)' }} />;
  }
  return null;
}

/**
 * Reusable digital-forensics card & panel surface wired to centralized CSS tokens.
 */
export function CommandSurface({
  as = 'div',
  variant = 'default',
  glow = 'none',
  hoverable = false,
  compact = false,
  title = null,
  subtitle = null,
  icon = null,
  status = null,
  actions = null,
  motionVariant = 'none',
  motionDelay = 0,
  viewportOnce = true,
  padding = null,
  className = '',
  headerClassName = '',
  bodyClassName = '',
  style,
  children,
  ...rest
}) {
  const shouldReduceMotion = useReducedMotion();

  const resolvedStatus =
    typeof status === 'string' ? { label: status, tone: 'neutral', pulse: false } : status;
  const statusTone =
    STATUS_TONE_STYLES[resolvedStatus?.tone || 'neutral'] || STATUS_TONE_STYLES.neutral;

  const baseVariantStyle = SURFACE_VARIANT_STYLES[variant] || SURFACE_VARIANT_STYLES.default;
  const glowShadow = GLOW_STYLES[glow] || null;

  const surfaceStyle = {
    ...baseVariantStyle,
    ...(glowShadow ? { boxShadow: glowShadow } : {}),
    color: 'var(--fs-text)',
    ...style,
  };

  const hasHeader = Boolean(title || subtitle || icon || resolvedStatus || actions);
  const resolvedPadding =
    padding === 'none'
      ? ''
      : padding || (compact ? 'p-3.5 sm:p-4' : 'p-4 sm:p-5 lg:p-6');

  const headerPadding = compact ? 'px-3.5 py-2.5 sm:px-4' : 'px-4 py-3 sm:px-5 sm:py-3.5';

  const containerClasses = [
    'relative rounded-2xl border min-w-0',
    hoverable ? 'fs-card-hover' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ');

  const content = (
    <>
      {hasHeader && (
        <div
          className={`flex flex-wrap items-center justify-between gap-2.5 border-b fs-divider ${headerPadding} ${headerClassName}`}
        >
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            {renderHeaderIcon(icon)}
            <div className="min-w-0">
              {title && (
                <div className="font-display font-semibold text-sm leading-snug truncate">
                  {title}
                </div>
              )}
              {subtitle && (
                <div className="text-[11px] font-mono fs-text-muted truncate">
                  {subtitle}
                </div>
              )}
            </div>
          </div>

          {(resolvedStatus || actions) && (
            <div className="flex items-center gap-2 flex-wrap justify-end shrink-0">
              {resolvedStatus && (
                <span
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-[11px] font-mono font-semibold leading-none"
                  style={{
                    backgroundColor: statusTone.backgroundColor,
                    borderColor: statusTone.borderColor,
                    color: statusTone.color,
                  }}
                >
                  <span
                    className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                      resolvedStatus.pulse && !shouldReduceMotion ? 'animate-pulse' : ''
                    }`}
                    style={{ backgroundColor: statusTone.dotColor }}
                  />
                  <span>{resolvedStatus.label}</span>
                </span>
              )}
              {actions}
            </div>
          )}
        </div>
      )}

      <div className={`${resolvedPadding} ${bodyClassName}`.trim()}>
        {children}
      </div>
    </>
  );

  const selectedVariants = MOTION_PRESETS[motionVariant];
  if (selectedVariants && !shouldReduceMotion) {
    const MotionTag = typeof as === 'string' && motion[as] ? motion[as] : motion.div;
    return (
      <MotionTag
        variants={selectedVariants}
        initial="hidden"
        whileInView="visible"
        viewport={{ once: viewportOnce, amount: 0.12 }}
        transition={{ ...FS_TRANSITIONS.base, delay: motionDelay }}
        className={containerClasses}
        style={surfaceStyle}
        {...rest}
      >
        {content}
      </MotionTag>
    );
  }

  const StaticTag = as || 'div';
  return (
    <StaticTag className={containerClasses} style={surfaceStyle} {...rest}>
      {content}
    </StaticTag>
  );
}

export default CommandSurface;
