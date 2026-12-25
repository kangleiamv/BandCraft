import React from 'react';
import { colorFromString, getCoverPalette, hashString } from '../utils.js';

/**
 * CoverArt draws deterministic, artwork-like covers from a seed + optional color.
 * The shapes are real inline SVG so artwork stays crisp at every size and never needs stock images.
 */
export default function CoverArt({ seed = 'track', title = '', color = null, size = null, className = '', rounded = 12, style = {}, showTitle = true }) {
  const seedStr = String(seed || title || 'track');
  const p = getCoverPalette(seedStr, color);
  const h = hashString(seedStr);
  const variant = p.variant ?? (h % 5);
  const dim = size ? { width: size, height: size } : {};
  const titleText = String(title || '').trim();
  const letter = titleText ? titleText.replace(/[^\p{L}\p{N}]/gu, '').slice(0, 1).toUpperCase() || '♪' : '♪';
  const bars = Array.from({ length: 28 }, (_, i) => 8 + ((hashString(`${seedStr}-${i}`) % 52)));
  return (
    <div
      className={`cover-art cover-v${variant} ${className}`}
      style={{
        background: `linear-gradient(135deg, ${p.from} 0%, ${p.via} 48%, ${p.to} 100%)`,
        color: p.ink,
        borderRadius: rounded,
        ...dim,
        ...style,
      }}
      aria-label={titleText ? `${titleText} cover art` : 'Cover art'}
      role="img"
    >
      <svg className="cover-svg" viewBox="0 0 200 200" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
        {variant === 0 && (
          <>
            <circle cx="158" cy="42" r="64" fill={p.accent} opacity="0.35" />
            <circle cx="158" cy="42" r="42" fill={p.accent} opacity="0.35" />
            <circle cx="158" cy="42" r="22" fill={p.accent} opacity="0.75" />
            <path d="M-10 164 C 40 120, 74 190, 122 150 S 196 128, 226 168 L 226 220 L -10 220 Z" fill={p.to} opacity="0.65" />
            <path d="M-10 182 C 44 148, 84 204, 132 168 S 200 152, 226 186 L 226 220 L -10 220 Z" fill={p.accent} opacity="0.3" />
            <g opacity="0.85">
              {bars.slice(0, 16).map((b, i) => (
                <rect key={i} x={16 + i * 10.5} y={164 - b * 0.7} width="4.5" height={b * 0.7 + 8} rx="2.2" fill={p.ink} opacity={0.42 + (i % 4) * 0.13} />
              ))}
            </g>
          </>
        )}
        {variant === 1 && (
          <>
            <polygon points="100,18 182,162 18,162" fill={p.accent} opacity="0.22" />
            <polygon points="100,52 154,148 46,148" fill={p.accent} opacity="0.35" />
            <circle cx="100" cy="100" r="58" fill="none" stroke={p.ink} strokeWidth="1.5" opacity="0.35" />
            <circle cx="100" cy="100" r="74" fill="none" stroke={p.ink} strokeWidth="1" opacity="0.2" strokeDasharray="3 7" />
            <circle cx="155" cy="152" r="18" fill={p.from} opacity="0.9" />
            <circle cx="42" cy="46" r="9" fill={p.ink} opacity="0.75" />
            <path d="M20 178 C 50 140, 76 190, 110 160 S 164 146, 190 176" fill="none" stroke={p.ink} strokeWidth="3" strokeLinecap="round" opacity="0.55" />
          </>
        )}
        {variant === 2 && (
          <>
            <rect x="18" y="18" width="80" height="80" rx="20" fill={p.accent} opacity="0.42" transform="rotate(12 58 58)" />
            <rect x="102" y="68" width="82" height="82" rx="24" fill={p.to} opacity="0.7" transform="rotate(-14 143 109)" />
            <circle cx="146" cy="54" r="30" fill={p.from} opacity="0.75" />
            <path d="M0 152 Q 50 116 100 152 T 200 152 V 200 H 0 Z" fill={p.via} opacity="0.75" />
            <path d="M0 172 Q 50 140 100 172 T 200 172 V 200 H 0 Z" fill={p.ink} opacity="0.22" />
            <g stroke={p.ink} strokeWidth="2" opacity="0.6" strokeLinecap="round">
              <path d="M36 138 L36 112" /><path d="M48 138 L48 96" /><path d="M60 138 L60 120" /><path d="M72 138 L72 104" /><path d="M84 138 L84 126" />
            </g>
          </>
        )}
        {variant === 3 && (
          <>
            <g opacity="0.28" stroke={p.ink} strokeWidth="1">
              {Array.from({ length: 9 }, (_, i) => <line key={`v${i}`} x1={i * 24 + 8} y1="0" x2={i * 24 + 8} y2="200" />)}
              {Array.from({ length: 9 }, (_, i) => <line key={`h${i}`} x1="0" y1={i * 24 + 8} x2="200" y2={i * 24 + 8} />)}
            </g>
            <circle cx="66" cy="112" r="46" fill={p.accent} opacity="0.82" />
            <circle cx="66" cy="112" r="22" fill={p.to} />
            <circle cx="66" cy="112" r="8" fill={p.ink} />
            <rect x="126" y="26" width="54" height="54" rx="14" fill={p.ink} opacity="0.9" />
            <path d="M144 53 L153 44 L162 53 L171 44" fill="none" stroke={p.via} strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
            <path d="M120 164 C 138 124 172 186 208 140 L 208 208 L 120 208 Z" fill={p.to} opacity="0.55" />
          </>
        )}
        {variant === 4 && (
          <>
            <circle cx="100" cy="100" r="86" fill="none" stroke={p.accent} strokeWidth="22" opacity="0.35" strokeDasharray="108 40" />
            <circle cx="100" cy="100" r="58" fill="none" stroke={p.ink} strokeWidth="10" opacity="0.35" strokeDasharray="52 30" />
            <circle cx="100" cy="100" r="28" fill={p.accent} opacity="0.9" />
            <circle cx="100" cy="100" r="12" fill={p.to} />
            <g fill={p.ink} opacity="0.55">
              <circle cx="28" cy="30" r="5" /><circle cx="40" cy="30" r="5" /><circle cx="52" cy="30" r="5" /><circle cx="64" cy="30" r="5" />
              <circle cx="140" cy="172" r="5" /><circle cx="152" cy="172" r="5" /><circle cx="164" cy="172" r="5" />
            </g>
          </>
        )}
      </svg>
      <span className="cover-letter" aria-hidden="true" style={{ opacity: showTitle ? 0.92 : 0 }}>{letter}</span>
      {showTitle && titleText && (
        <span className="cover-caption" aria-hidden="true">
          <span className="cover-caption-kicker">ORIGINAL</span>
          <span className="cover-caption-title">{titleText}</span>
        </span>
      )}
    </div>
  );
}
