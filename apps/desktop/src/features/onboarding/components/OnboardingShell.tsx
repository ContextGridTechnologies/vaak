import type { ReactNode } from "react";
import { InfoIcon } from "lucide-react";

import { ScrollArea } from "@/components/ui/scroll-area";
import { cn } from "@/lib/utils";

type OnboardingShellProps = {
  header: ReactNode;
  children: ReactNode;
  footerHint?: ReactNode;
  className?: string;
  contentClassName?: string;
};

export function OnboardingShell({
  header,
  children,
  footerHint,
  className,
  contentClassName,
}: OnboardingShellProps) {
  return (
    <div
      className={cn(
        "h-full min-h-0 bg-background text-foreground",
        className,
      )}
    >
      <ScrollArea
        data-testid="onboarding-scroll-region"
        className="h-full"
      >
        <div className="relative flex min-h-full flex-col min-[940px]:has-[[data-setup-rail]]:pl-[clamp(15rem,25%,21rem)]">
          <main
            data-testid="app-screen-content"
            className={cn(
              "mx-auto my-auto flex w-full max-w-[56rem] min-w-0 flex-col gap-5 px-6 py-6 min-[940px]:gap-7 min-[940px]:px-10",
              "[@media(max-height:660px)]:gap-3 [@media(max-height:660px)]:py-3",
              contentClassName,
            )}
          >
            {header}
            {children}
            {footerHint && (
              <p className="flex items-center gap-2 text-[13px] leading-relaxed text-muted-foreground">
                <InfoIcon className="size-4 shrink-0" aria-hidden />
                <span>{footerHint}</span>
              </p>
            )}
          </main>
        </div>
      </ScrollArea>
    </div>
  );
}
