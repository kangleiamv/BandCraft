import React from 'react';

/**
 * BandCraft brand mark: a rounded gradient tile carrying a white waveform and
 * a small craft spark, paired with the two-tone BandCraft wordmark.
 */
const BARS = [
  { x: 4.2, y: 11.5, h: 9 },
  { x: 9.0, y: 8.0, h: 16 },
  { x: 13.8, y: 6.0, h: 20 },
  { x: 18.6, y: 9.5, h: 13 },
  { x: 23.4, y: 12.5, h: 7 },
];
const SPARK = 'M26.35 4.95l.72 1.84 1.83.71-1.83.72-.72 1.83-.72-1.83-1.83-.72 1.83-.71z';

let logoSeq = 0;

export default function Logo({ height = 28, light = false, iconOnly = false, className = '', style }) {
  const id = React.useMemo(() => `bc-logo-grad-${++logoSeq}`, []);
  const mark = (
    <svg
      width={height}
      height={height}
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden={iconOnly ? undefined : true}
      aria-label={iconOnly ? 'BandCraft' : undefined}
      role={iconOnly ? 'img' : undefined}
      style={{ display: 'block', flex: 'none' }}
    >
      <defs>
        <linearGradient id={id} x1="3" y1="1" x2="29" y2="32" gradientUnits="userSpaceOnUse">
          <stop stopColor="#ff9a2e" />
          <stop offset="0.52" stopColor="#f12c18" />
          <stop offset="1" stopColor="#d91c48" />
        </linearGradient>
      </defs>
      <rect width="32" height="32" rx="9" fill={`url(#${id})`} />
      {BARS.map((b, i) => (
        <rect key={i} x={b.x} y={b.y} width="3" height={b.h} rx="1.5" fill="#ffffff" />
      ))}
      <path d={SPARK} fill="#ffffff" />
    </svg>
  );
  if (iconOnly) return mark;
  return (
    <span
      className={`brand-logo ${className}`.trim()}
      role="img"
      aria-label="BandCraft"
      style={{ display: 'inline-flex', alignItems: 'center', gap: Math.round(height * 0.26), height, lineHeight: 1, ...style }}
    >
      {mark}
      <span
        aria-hidden="true"
        style={{
          display: 'inline-flex',
          alignItems: 'baseline',
          fontFamily: "'BandCraft Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif",
          fontWeight: 700,
          fontSize: Math.round(height * 0.72 * 100) / 100,
          letterSpacing: '-0.035em',
          color: light ? '#ffffff' : 'var(--ink)',
          whiteSpace: 'nowrap',
        }}
      >
        <span>Band</span>
        <span
          style={{
            background: light
              ? 'linear-gradient(100deg, #ffb054 0%, #ff6046 52%, #ff6b93 100%)'
              : 'linear-gradient(100deg, #ff7a1a 0%, #f12c18 52%, #e11d48 100%)',
            WebkitBackgroundClip: 'text',
            backgroundClip: 'text',
            WebkitTextFillColor: 'transparent',
            color: 'transparent',
          }}
        >Craft</span>
      </span>
    </span>
  );
}
