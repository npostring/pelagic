import React from 'react';
import pelagicIconUrl from '../../build/icon.png';

interface PelagicLogoProps {
  className?: string;
}

/**
 * Official Pelagic application icon (matches Pelagic.exe and installer icon).
 */
export const PelagicLogo: React.FC<PelagicLogoProps> = ({ className = 'w-4 h-4' }) => (
  <img
    src={pelagicIconUrl}
    alt="Pelagic"
    draggable={false}
    className={`select-none object-contain ${className}`}
  />
);
