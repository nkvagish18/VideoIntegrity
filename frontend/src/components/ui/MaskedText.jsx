import React, { useLayoutEffect, useMemo, useRef } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import gsap from 'gsap';
import { FS_EASE } from './CommandSurface';

function normalizeLines(lines, children) {
  if (Array.isArray(lines) && lines.length > 0) {
    return lines;
  }
  if (typeof children === 'string') {
    const split = children.split('\n');
    return split.length > 1 ? split : [children];
  }
  if (Array.isArray(children)) {
    return children;
  }
  return [children];
}

/**
 * MaskedText — Overflow-clipped cinematic text reveal using GSAP or Framer Motion.
 * Guarantees immediate visibility under prefers-reduced-motion or animation failure.
 */
export function MaskedText({
  as: Component = 'h2',
  lines = null,
  children = null,
  engine = 'gsap',
  trigger = 'mount',
  delay = 0,
  duration = 0.68,
  stagger = 0.08,
  ease = 'power3.out',
  distance = 108,
  className = '',
  lineClassName = '',
  style,
  ...rest
}) {
  const rootRef = useRef(null);
  const shouldReduceMotion = useReducedMotion();

  const resolvedLines = useMemo(
    () => normalizeLines(lines, children).filter((item) => item !== null && item !== undefined),
    [lines, children]
  );

  useLayoutEffect(() => {
    const el = rootRef.current;
    if (!el || engine !== 'gsap' || shouldReduceMotion) return undefined;

    const lineNodes = el.querySelectorAll('[data-fs-mask-line]');
    if (!lineNodes.length) return undefined;

    let ctx = null;
    let observer = null;
    let hasPlayed = false;
    const mm = gsap.matchMedia();

    const playReveal = () => {
      if (hasPlayed) return;
      hasPlayed = true;
      try {
        ctx = gsap.context(() => {
          gsap.from(lineNodes, {
            yPercent: distance,
            opacity: 0,
            duration,
            delay,
            stagger,
            ease,
            clearProps: 'transform,opacity',
          });
        }, el);
      } catch {
        gsap.set(lineNodes, { clearProps: 'transform,opacity' });
      }
    };

    mm.add('(prefers-reduced-motion: no-preference)', () => {
      if (trigger === 'inView' && typeof IntersectionObserver !== 'undefined') {
        observer = new IntersectionObserver(
          (entries) => {
            if (entries.some((entry) => entry.isIntersecting)) {
              playReveal();
              observer?.disconnect();
            }
          },
          { threshold: 0.15, rootMargin: '0px 0px -4% 0px' }
        );
        observer.observe(el);
      } else {
        playReveal();
      }

      return () => {
        observer?.disconnect();
        ctx?.revert();
      };
    });

    return () => {
      observer?.disconnect();
      ctx?.revert();
      mm.revert();
    };
  }, [engine, trigger, delay, duration, stagger, ease, distance, shouldReduceMotion, resolvedLines.length]);

  if (engine === 'motion' && !shouldReduceMotion) {
    return (
      <Component ref={rootRef} className={className} style={style} {...rest}>
        {resolvedLines.map((line, idx) => (
          <span key={idx} className="fs-mask-clip">
            <motion.span
              className={`block will-change-transform ${lineClassName}`}
              initial={{ y: '100%', opacity: 0 }}
              {...(trigger === 'inView'
                ? {
                    whileInView: { y: '0%', opacity: 1 },
                    viewport: { once: true, amount: 0.15 },
                  }
                : {
                    animate: { y: '0%', opacity: 1 },
                  })}
              transition={{
                duration,
                delay: delay + idx * stagger,
                ease: FS_EASE,
              }}
            >
              {line}
            </motion.span>
          </span>
        ))}
      </Component>
    );
  }

  return (
    <Component ref={rootRef} className={className} style={style} {...rest}>
      {resolvedLines.map((line, idx) => (
        <span key={idx} className="fs-mask-clip">
          <span
            data-fs-mask-line
            className={`block will-change-transform ${lineClassName}`}
          >
            {line}
          </span>
        </span>
      ))}
    </Component>
  );
}

export default MaskedText;
