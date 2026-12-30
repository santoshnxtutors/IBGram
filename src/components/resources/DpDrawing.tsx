/** Drawn, not photographed: what each course is about, in one line. */
export function DpDrawing({ code, className = "h-22 w-50" }: { code: string | null; className?: string }) {
  return (
    <svg aria-hidden viewBox="0 0 200 88" className={`${className} shrink-0 text-[#14397f]/30`} fill="none" stroke="currentColor" strokeWidth="1">
      <path d="M8 74H194M28 6V84" />
      {code === "AI" ? (
        <>
          {[[44, 62], [60, 66], [74, 50], [92, 54], [106, 40], [124, 44], [140, 28], [158, 32], [176, 16]].map(([x, y]) => (
            <circle key={x} cx={x} cy={y} r="3" fill="#1c47a8" stroke="none" />
          ))}
          <path d="M34 70 188 14" stroke="#d9690a" strokeWidth="2.5" strokeLinecap="round" />
        </>
      ) : (
        <>
          <path d="M34 66C58-14 86-8 108 40S160 92 190 8" stroke="#1c47a8" strokeWidth="2.5" strokeLinecap="round" />
          <path d="M40 16.5H104" stroke="#d9690a" strokeWidth="2.5" strokeLinecap="round" />
          <circle cx="72" cy="16.5" r="3.5" fill="#d9690a" stroke="none" />
        </>
      )}
    </svg>
  );
}
