import React from 'react';

export const DietBadge: React.FC<{
  veg: boolean;
  containsEgg: boolean;
  jainFriendly: boolean;
}> = ({ veg, containsEgg, jainFriendly }) => {
  let label = 'Non-veg';
  let colorVar = 'var(--color-nonveg)';
  let shape: 'circle' | 'diamond' | 'triangle' = 'triangle';

  if (veg && jainFriendly) {
    label = 'Jain';
    colorVar = 'var(--color-veg)';
    shape = 'diamond';
  } else if (veg) {
    label = 'Veg';
    colorVar = 'var(--color-veg)';
    shape = 'circle';
  } else if (containsEgg) {
    label = 'Egg';
    colorVar = 'var(--color-egg)';
    shape = 'circle';
  }

  return (
    <span
      className="chip"
      style={{ borderColor: colorVar, color: colorVar, padding: '2px 8px' }}
      aria-label={`Diet: ${label}`}
    >
      <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
        <rect
          x="0.75"
          y="0.75"
          width="10.5"
          height="10.5"
          rx="2"
          fill="none"
          stroke={colorVar}
          strokeWidth="1.5"
        />
        {shape === 'circle' && <circle cx="6" cy="6" r="3" fill={colorVar} />}
        {shape === 'diamond' && <polygon points="6,2.2 9.8,6 6,9.8 2.2,6" fill={colorVar} />}
        {shape === 'triangle' && <polygon points="6,2.5 9.5,9 2.5,9" fill={colorVar} />}
      </svg>
      <span>{label}</span>
    </span>
  );
};

export const SpiceBadge: React.FC<{ spice: number }> = ({ spice }) => {
  const label = spice === 0 ? 'Not spicy' : spice === 1 ? 'Mild' : spice <= 3 ? 'Medium' : 'Hot';
  return (
    <span
      className={`chip tabular-nums ${spice >= 4 ? 'chip-warning' : ''}`}
      aria-label={`Spice level: ${label}, ${spice} out of 5`}
    >
      {label} {spice}/5
    </span>
  );
};
