import type { ButtonHTMLAttributes } from 'react';

type Props = ButtonHTMLAttributes<HTMLButtonElement> & { active?: boolean; variant?: 'primary' | 'plain' };

export function Button({
  active = false,
  variant = 'plain',
  className = '',
  type = 'button',
  ...rest
}: Props) {
  // At least 24 × 24 px (WCAG 2.5.8, NFR-UX-01).
  const base =
    'inline-flex min-h-6 min-w-6 items-center justify-center gap-1 rounded px-2 py-1 disabled:opacity-40';
  const look =
    variant === 'primary'
      ? 'bg-brand text-white hover:opacity-90'
      : active
        ? 'bg-ui-raised text-ui-text ring-1 ring-brand'
        : 'text-ui-text hover:bg-ui-raised';
  return <button type={type} className={`${base} ${look} ${className}`} {...rest} />;
}
