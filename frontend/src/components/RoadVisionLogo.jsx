import React from 'react';

export default function RoadVisionLogo({ size = 38, showLiveDot = false }) {
  const radius = Math.round(size * 0.27);

  return (
    <div
      style={{
        position: 'relative',
        width: `${size}px`,
        height: `${size}px`,
        flexShrink: 0,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center'
      }}
    >
      <img
        src="/logo.png"
        alt="RoadVision AI Logo"
        width={size}
        height={size}
        style={{
          width: `${size}px`,
          height: `${size}px`,
          borderRadius: `${radius}px`,
          objectFit: 'cover',
          display: 'block',
          border: '1px solid rgba(56, 189, 248, 0.35)',
          boxShadow: '0 4px 14px rgba(6, 182, 212, 0.32)'
        }}
      />

      {showLiveDot && (
        <span
          style={{
            position: 'absolute',
            top: '-2px',
            right: '-2px',
            width: '9px',
            height: '9px',
            borderRadius: '50%',
            backgroundColor: '#22c55e',
            border: '2px solid var(--bg-surface)',
            boxShadow: '0 0 8px rgba(34, 197, 94, 0.8)'
          }}
        />
      )}
    </div>
  );
}
