/** SIUT monogram used in the top bar and on the sign-in screen. */
export function BrandMark({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 28 28" aria-hidden>
      <rect x="1" y="1" width="26" height="26" rx="6" fill="var(--ink)" />
      <path d="M8 18.5c1.2 1.3 3 2 5.2 2 2.9 0 4.8-1.4 4.8-3.6 0-4.6-9-2.9-9-7.1 0-1.9 1.7-3.2 4.3-3.2 1.8 0 3.3.6 4.3 1.6" fill="none" stroke="var(--panel)" strokeWidth="2.2" strokeLinecap="round" />
    </svg>
  );
}
