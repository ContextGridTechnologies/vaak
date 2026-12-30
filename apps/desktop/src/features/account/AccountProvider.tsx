import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { isManagedSessionError, normalizeError } from "@/lib/errors";
import {
  canDictateLive, cloudAccount, cloudCapabilities, cloudLogin, cloudLogout, cloudWallet,
  type CloudAccount, type CloudCapabilities, type CloudWallet,
} from "@/lib/tauri/cloud";
import {
  getSelectedSpeechProvider, saveSelectedSpeechProvider, SPEECH_PROVIDER_CHANGED_EVENT,
  type SpeechProviderId,
} from "@/lib/tauri/providers";
import { listenToTauriEvent } from "@/lib/tauri/runtime";

type Action = "refresh" | "login" | "logout" | "select";

function useAccountSession() {
  const [account, setAccount] = useState<CloudAccount | null>(null);
  const [wallet, setWallet] = useState<CloudWallet | null>(null);
  const [capabilities, setCapabilities] = useState<CloudCapabilities | null>(null);
  const [active, setActive] = useState(false);
  const [busy, setBusy] = useState<Action | null>(null);
  const [error, setError] = useState("");
  const [canClearSession, setCanClearSession] = useState(false);
  const pending = useRef(false);

  const expire = useCallback(() => {
    setCanClearSession(true);
    setAccount(null);
    setWallet(null);
    setError("Your session expired. Sign in again to use Managed Vaak.");
  }, []);

  // Keep authentication in the shell so navigation cannot orphan an open Google sign-in.
  const run = useCallback(async (action: Action, savedManaged = false) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(action);
    setError("");
    try {
      if (action === "logout") {
        setWallet(null);
        setAccount(null);
        await cloudLogout();
        setCanClearSession(false);
        return;
      }
      if (action === "select") {
        const selected = await saveSelectedSpeechProvider("vaak") === "vaak";
        setActive(selected);
        return selected;
      }
      setActive(savedManaged || await getSelectedSpeechProvider().catch(() => null) === "vaak");
      let current: CloudAccount | null;
      if (action === "login") {
        current = await cloudLogin();
      } else {
        const caps = await cloudCapabilities();
        setCapabilities(caps);
        current = caps.loginEnabled || caps.managedEnabled ? await cloudAccount() : null;
      }
      setCanClearSession(false);
      setAccount(current);
      setWallet(current ? await cloudWallet() : null);
    } catch (err) {
      if (isManagedSessionError(err)) {
        expire();
      } else {
        if (action === "logout") {
          setCanClearSession(!!err && typeof err === "object" && "code" in err && err.code === "cloud_keychain");
        }
        if (action === "refresh" || action === "login") setWallet(null);
        const loginTimeout = action === "login" && typeof err === "object" &&
          err !== null && "code" in err && err.code === "cloud_login_timeout";
        setError(loginTimeout ? "Sign-in timed out. Try again." : normalizeError(err));
      }
    } finally {
      pending.current = false;
      setBusy(null);
    }
  }, [expire]);

  useEffect(() => {
    if (pending.current) return;
    let cancelled = false;
    // Only a saved managed selection authorizes contact with Vaak at startup.
    void getSelectedSpeechProvider().then(provider => {
      if (!cancelled && provider === "vaak") void run("refresh", true);
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [run]);

  useEffect(() => {
    const listening = listenToTauriEvent<SpeechProviderId>(SPEECH_PROVIDER_CHANGED_EVENT, event => {
      setActive(event.payload === "vaak");
    }).catch(() => undefined);
    return () => { void listening.then(stop => stop?.()); };
  }, []);

  useEffect(() => {
    if (!active || !account || busy) return;
    let cancelled = false;
    let updating = false;
    const updateBalance = async () => {
      if (pending.current || updating) return;
      updating = true;
      try {
        const balance = await cloudWallet();
        if (!cancelled && !pending.current) setWallet(balance);
      } catch (err) {
        if (!cancelled && !pending.current && isManagedSessionError(err)) expire();
      } finally {
        updating = false;
      }
    };
    window.addEventListener("focus", updateBalance);
    window.addEventListener("vaak:managed-usage-changed", updateBalance);
    return () => {
      cancelled = true;
      window.removeEventListener("focus", updateBalance);
      window.removeEventListener("vaak:managed-usage-changed", updateBalance);
    };
  }, [account, active, busy, expire]);

  const enabled = capabilities?.managedEnabled ?? false;
  const loginEnabled = capabilities?.loginEnabled ?? enabled;
  const ready = enabled && canDictateLive(account, wallet);
  return { account, wallet, active, busy, error, enabled, loginEnabled, canClearSession, ready, run, expire, capabilities };
}

const AccountContext = createContext<ReturnType<typeof useAccountSession> | null>(null);

export function AccountProvider({ children }: { children: ReactNode }) {
  const session = useAccountSession();
  return <AccountContext.Provider value={session}>{children}</AccountContext.Provider>;
}

export function useOptionalAccount() {
  return useContext(AccountContext);
}

export function useAccount() {
  const value = useOptionalAccount();
  if (!value) throw new Error("Account controls require AccountProvider.");
  return value;
}

export function AccountAvatar({ user, small }: { user: CloudAccount; small?: boolean }) {
  const initials = (user.displayName?.trim() || user.email)
    .split(/\s+/).slice(0, 2).map(word => Array.from(word)[0]).join("").toUpperCase();
  return (
    <span aria-hidden="true" className={`grid shrink-0 place-items-center rounded-full bg-primary/10 font-semibold text-primary ${small ? "size-8 text-xs" : "size-12 text-base"}`}>
      {initials}
    </span>
  );
}
