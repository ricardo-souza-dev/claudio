/** Claudio's mark: one thread, and the node where a model picks it up. */
export function Mark({ size = 18 }: { size?: number }) {
  return (
    <svg className="mark" width={size} height={size} viewBox="0 0 18 18" aria-hidden>
      <path d="M9 0v18" stroke="currentColor" strokeWidth="1.5" />
      <circle cx="9" cy="9" r="4" fill="currentColor" />
    </svg>
  )
}
