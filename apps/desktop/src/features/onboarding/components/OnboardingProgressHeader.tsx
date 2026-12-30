import { useEffect, useRef } from "react";
import { CheckIcon, KeyboardIcon, MicIcon, PlugIcon, SlidersHorizontalIcon, UserRoundIcon, FlagIcon } from "lucide-react";
import appIconUrl from "../../../../src-tauri/icons/32x32.png?url";
import { VoiceRibbon } from "@/components/app/VoiceRibbon";
import { cn } from "@/lib/utils";

type OnboardingProgressHeaderProps = {
  step: number;
  totalSteps: number;
  device?: boolean;
  managed?: boolean;
  title: string;
  description?: string;
};

export function OnboardingProgressHeader({
  step,
  totalSteps,
  device = false,
  managed = false,
  title,
  description,
}: OnboardingProgressHeaderProps) {
  const heading = useRef<HTMLHeadingElement>(null);
  const mic = { label: "Microphone", icon: MicIcon };
  const stages = [
    { label: "Setup type", icon: SlidersHorizontalIcon },
    managed ? { label: "Account", icon: UserRoundIcon } : mic,
    managed ? mic : { label: device ? "Speech model" : "Provider", icon: PlugIcon },
    { label: "Shortcut", icon: KeyboardIcon },
    { label: "Finish", icon: FlagIcon },
  ];

  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, [step]);

  return (
    <header className="flex flex-col gap-5 [@media(max-height:660px)]:gap-3">
      <div data-setup-rail className="flex items-center justify-between gap-5 border-b pb-4 [@media(max-height:660px)]:pb-2 min-[940px]:absolute min-[940px]:inset-y-0 min-[940px]:left-0 min-[940px]:isolate min-[940px]:w-[clamp(15rem,25%,21rem)] min-[940px]:flex-col min-[940px]:items-start min-[940px]:justify-start min-[940px]:overflow-hidden min-[940px]:border-0 min-[940px]:bg-[#fff3ec] min-[940px]:px-8 min-[940px]:py-10 min-[940px]:dark:bg-[#30221F]">
        <div className="flex items-center gap-2.5">
          <img src={appIconUrl} alt="" className="size-9 rounded-xl bg-white shadow-sm" />
          <span className="text-2xl font-semibold tracking-tight">Vaak</span>
        </div>
        <ol aria-label="Setup steps" className="flex flex-1 items-center justify-between gap-2 min-[940px]:mt-12 min-[940px]:flex-none min-[940px]:flex-col min-[940px]:items-start min-[940px]:gap-0">
          {stages.map(({ label, icon: Icon }, index) => {
            const current = index + 1 === step;
            const done = index + 1 < step;
            const Marker = done ? CheckIcon : Icon;
            return (
              <li key={label} aria-current={current ? "step" : undefined}
                className={cn("relative flex items-center gap-1.5 text-xs min-[940px]:gap-3 min-[940px]:text-[15px] min-[940px]:not-last:pb-7",
                  current ? "font-semibold text-foreground" : "font-medium text-foreground/65")}>
                {index < stages.length - 1 && (
                  <span aria-hidden className={cn("absolute top-9 bottom-0 left-[1.125rem] hidden w-px min-[940px]:block",
                    done ? "bg-primary/50" : "bg-foreground/15")} />
                )}
                <span
                  data-testid="onboarding-progress-segment"
                  data-state={done ? "complete" : current ? "active" : "pending"}
                  className={cn("grid size-6 shrink-0 place-items-center rounded-full min-[940px]:size-9",
                    current ? "bg-primary text-primary-foreground shadow-sm ring-4 ring-primary/10"
                      : done ? "bg-primary/10 text-primary" : "border border-foreground/15 bg-background/50")}>
                  <Marker className="size-3.5 min-[940px]:size-[17px]" aria-hidden />
                </span>
                <span className="max-[700px]:sr-only">{label}</span>
              </li>
            );
          })}
        </ol>
        <div aria-hidden className="absolute inset-x-0 bottom-6 -z-10 hidden h-[24%] min-[940px]:block [&>svg]:w-[110%]">
          <VoiceRibbon />
        </div>
      </div>

      <div className="space-y-2 [@media(max-height:660px)]:space-y-1">
        <div role="progressbar" aria-label="Setup progress" aria-valuemin={0} aria-valuenow={step} aria-valuemax={totalSteps}
          data-testid="onboarding-progress" className="text-[13px] font-semibold text-primary">
          Step {step} of {totalSteps}
        </div>
        <h1 ref={heading} tabIndex={-1} className="text-balance text-[28px] leading-tight font-semibold tracking-tight outline-none min-[940px]:text-[32px]">
          {title}
        </h1>
        {description && <p className="text-[15px] leading-relaxed text-muted-foreground">{description}</p>}
      </div>
    </header>
  );
}
