import React from 'react';

const ICON_PATH = 'M10.9 21.6c-1.6 0-2.6-1-2.6-2.3 0-1.7 1.9-3.3 3.9-3.7L7.5 4h8.2l1.5 2.9h-5.8l3.4 8.3c.3.7.5 1.4.5 2.1 0 2.5-2.5 4.3-4.4 4.3M19.3 10l3.6 6.1a9 9 0 0 1 1.1 4c0 4.6-3.5 7.8-8.6 7.8H8.6c-5 0-8.6-3.2-8.6-7.7a9 9 0 0 1 1.1-4L4.7 10H8l-4.2 7.2a6 6 0 0 0-.8 3C3 23 5 25 8.7 25h6.6c3.7 0 5.7-2 5.7-4.9a6 6 0 0 0-.8-2.9L16 10.1h3.3Z';
const WORD_PATH = 'M35.7 8.2c3 0 5.2 1.7 5.2 4.5 0 1.5-.7 2.7-2 3.4a4 4 0 0 1 3 4c0 3-2.2 4.9-5.8 4.9H30V8.2zm-2.9 14.3H36c1.8 0 3-.9 3-2.5 0-1.5-1.2-2.5-3-2.5h-3.2zm0-7.4h2.7c1.5 0 2.6-.8 2.6-2.2s-1-2.2-2.6-2.2h-2.7V15Zm23.1-1.9V25h-2.7v-1.7a4.9 4.9 0 0 1-4 2c-3.2 0-5.7-2.7-5.7-6.2S46 13 49.2 13c1.6 0 3.1.7 4 2v-1.7h2.7Zm-9.7 6c0 2 1.6 3.6 3.6 3.6s3.5-1.6 3.5-3.7-1.5-3.6-3.5-3.6-3.6 1.6-3.6 3.6ZM61.5 25h-2.8V13.2h2.8v1.6a4.1 4.1 0 0 1 3.6-1.9c2.8 0 4.5 2 4.5 5V25h-2.8v-6.5c0-1.9-1-3-2.6-3-1.7 0-2.8 1.3-2.8 3.3V25Zm19.9-1.7a5 5 0 0 1-4 2c-3.2 0-5.7-2.7-5.7-6.2 0-3.4 2.5-6.2 5.7-6.2 1.6 0 3.1.7 4 2V8.1H84V25h-2.7v-1.7Zm-7-4.2c0 2 1.6 3.7 3.6 3.7s3.5-1.6 3.5-3.7-1.5-3.6-3.5-3.6-3.6 1.6-3.6 3.6M90.2 8.2v14.1h6.4V25h-9.2V8.2zm19.4 5V25h-2.8v-1.7a4.9 4.9 0 0 1-4 2c-3.2 0-5.7-2.7-5.7-6.2s2.5-6.2 5.7-6.2c1.7 0 3.2.7 4 2v-1.7zm-9.7 6c0 2 1.5 3.6 3.5 3.6s3.5-1.6 3.5-3.7-1.5-3.6-3.5-3.6S100 17 100 19Zm12.4 5.8V8.2h2.8v6.7a5 5 0 0 1 4-2c3.2 0 5.7 2.7 5.7 6.2s-2.5 6.2-5.7 6.2c-1.7 0-3.2-.7-4-2V25zm2.7-5.9c0 2 1.5 3.7 3.5 3.7s3.5-1.6 3.5-3.7-1.5-3.6-3.5-3.6S115 17 115 19Z';

let logoSeq = 0;

export default function Logo({ height = 28, light = false, iconOnly = false, className = '', style }) {
  const id = React.useMemo(() => `bl-logo-grad-${++logoSeq}`, []);
  if (iconOnly) {
    return (
      <svg width={height} height={height} viewBox="0 0 28 32" fill="none" aria-label="BandLab" role="img" className={className} style={style}>
        <defs>
          <linearGradient id={id} x1="0" y1="0" x2="28" y2="32" gradientUnits="userSpaceOnUse">
            <stop stopColor="#ff8a1f" />
            <stop offset="0.55" stopColor="#f12c18" />
            <stop offset="1" stopColor="#e11d48" />
          </linearGradient>
        </defs>
        <path fill={`url(#${id})`} d={ICON_PATH} />
      </svg>
    );
  }
  const width = (height * 126) / 32;
  return (
    <svg width={width} height={height} viewBox="0 0 126 32" fill="none" aria-label="BandLab" role="img" className={className} style={style}>
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="28" y2="32" gradientUnits="userSpaceOnUse">
          <stop stopColor="#ff8a1f" />
          <stop offset="0.55" stopColor="#f12c18" />
          <stop offset="1" stopColor="#e11d48" />
        </linearGradient>
      </defs>
      <path fill={`url(#${id})`} d={ICON_PATH} />
      <path fill={light ? '#ffffff' : 'currentColor'} d={WORD_PATH} />
    </svg>
  );
}
