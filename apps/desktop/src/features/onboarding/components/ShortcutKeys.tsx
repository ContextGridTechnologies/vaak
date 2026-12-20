export function ShortcutKeys({ shortcut }: { shortcut: string }) {
  const parts = shortcut.split("+").filter(Boolean);

  return (
    <div className="flex flex-wrap items-center gap-2">
      {parts.map((part, index) => (
        <div key={`${part}-${index}`} className="flex items-center gap-2">
          {index > 0 ? (
            <span className="text-sm font-medium text-muted-foreground">+</span>
          ) : null}
          <kbd className="rounded-lg border border-b-[3px] bg-background px-4 py-2 font-sans text-lg font-semibold shadow-sm">
            {part}
          </kbd>
        </div>
      ))}
    </div>
  );
}
