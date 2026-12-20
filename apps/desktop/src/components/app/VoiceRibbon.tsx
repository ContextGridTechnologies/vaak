export function VoiceRibbon() {
  return (
    <svg viewBox="0 0 300 140" preserveAspectRatio="none" aria-hidden="true"
      className="absolute inset-y-0 right-0 -z-10 h-full w-[35%] text-[#E26643] dark:text-[#FE9E7F]">
      {Array.from({ length: 24 }, (_, i) => (
        <path key={i} fill="none" stroke="currentColor" strokeWidth="1.3"
          opacity={0.32 + i * 0.022}
          d={`M0 78 C48 78,61 ${112 + i},104 ${73 - i}
              S155 ${-30 + i * 6},192 ${70 + i / 2} S249 ${147 - i * 6},310 ${32 + i * 2}`} />
      ))}
    </svg>
  );
}
