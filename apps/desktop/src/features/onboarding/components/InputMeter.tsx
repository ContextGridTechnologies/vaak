export function InputMeter({ level }: { level: number }) {
  const percent = Math.round(Math.min(1, Math.max(0, level)) * 100);
  return (
    <div
      role="meter"
      aria-label="Microphone level"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
      className="flex h-6 w-full items-center gap-1"
    >
      {Array.from({ length: 32 }, (_, index) => (
        <span
          key={index}
          className={index * 100 < percent * 32
            ? "h-full flex-1 rounded-sm bg-primary"
            : "h-full flex-1 rounded-sm bg-foreground/10"}
        />
      ))}
    </div>
  );
}
