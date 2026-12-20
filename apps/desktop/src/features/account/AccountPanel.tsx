import { ChevronRightIcon, UserRoundIcon } from "lucide-react";
import { appScreenContentClassName } from "@/components/app/AppScreen";
import { SidebarMenuButton } from "@/components/ui/sidebar";
import { appEnvironment } from "@/config/app-env";
import { AccountDetails } from "../settings/ManagedAccount";
import { creditLabel } from "./credits";
import { AccountAvatar, useAccount } from "./AccountProvider";

export function SidebarAccount({ active, onOpen }: { active: boolean; onOpen: () => void }) {
  const { account, wallet, active: managed, busy, error, loginEnabled, capabilities } = useAccount();
  if (!appEnvironment.cloudBaseUrl && !managed) return null;

  const name = account?.displayName || account?.email;
  const label = name || (busy || error || (capabilities && !loginEnabled) ? "Account" : "Sign in");
  const caption = wallet ? creditLabel(wallet.availableMs)
    : busy ? "Connecting…" : error ? "Check account" : "Managed Vaak";
  const tooltip = name ? name + " · " + caption : label;

  return (
    <div className="mt-1 border-t border-sidebar-border pt-3">
      <SidebarMenuButton
        type="button"
        size="lg"
        className="h-14 gap-2.5 rounded-xl px-2 group-data-[state=collapsed]:mx-auto"
        aria-label={tooltip}
        tooltip={tooltip}
        isActive={active}
        onClick={onOpen}
      >
        {account ? <AccountAvatar user={account} small /> : (
          <span className="grid size-8 shrink-0 place-items-center rounded-full border bg-background text-sidebar-foreground" aria-hidden="true">
            <UserRoundIcon />
          </span>
        )}
        <span className="flex min-w-0 flex-1 flex-col group-data-[state=collapsed]:hidden">
          <span className="truncate font-semibold">{label}</span>
          <span className="truncate text-xs font-normal text-muted-foreground tabular-nums">{caption}</span>
        </span>
        <ChevronRightIcon className="text-muted-foreground group-data-[state=collapsed]:hidden" aria-hidden="true" />
      </SidebarMenuButton>
    </div>
  );
}

export function AccountPanel() {
  return (
    <section className={appScreenContentClassName}>
      <h1 className="text-[26px] font-semibold tracking-tight">Account</h1>
      <AccountDetails />
    </section>
  );
}
