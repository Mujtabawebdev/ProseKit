// ProseKit logo mark: a fountain-pen nib on a violet-to-fuchsia tile.
// Same artwork as public/logo.svg, inline so it stays crisp at any size.

import { useId } from 'react';

export default function LogoMark({ className = 'w-10 h-10' }: { className?: string }) {
  const id = `pk-bg-${useId().replace(/:/g, '')}`;
  return (
    <svg viewBox="0 0 128 128" className={className} role="img" aria-label="ProseKit logo">
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#8b5cf6" />
          <stop offset="1" stopColor="#d946ef" />
        </linearGradient>
      </defs>
      <rect width="128" height="128" rx="28" fill={`url(#${id})`} />
      <path
        fill="#ffffff"
        fillRule="evenodd"
        d="M46 20 H82 V38 L95 56 Q98 63 93 71 L64 112 L35 71 Q30 63 33 56 L46 38 Z M64 54 a8 8 0 1 0 0.01 0 Z"
      />
      <path d="M64 70 V102" stroke="#a855f7" strokeWidth="5" strokeLinecap="round" />
      <path d="M46 38 H82" stroke="#a855f7" strokeWidth="3" opacity="0.6" />
    </svg>
  );
}
