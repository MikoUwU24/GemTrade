import { useCallback, useEffect, useState } from "react";

/** Chromium's `beforeinstallprompt` event; not in the DOM typings. */
interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  readonly userChoice: Promise<{ readonly outcome: "accepted" | "dismissed"; readonly platform: string }>;
}

export interface InstallPrompt {
  readonly canInstall: boolean;
  readonly install: () => Promise<void>;
}

/** Keeps the browser's deferred install prompt (F-28) so the app can offer "Cài ứng dụng" itself. */
export function useInstallPrompt(): InstallPrompt {
  const [deferred, setDeferred] = useState<BeforeInstallPromptEvent | null>(null);

  useEffect(() => {
    const handlePrompt = (event: Event) => {
      event.preventDefault();
      setDeferred(event as BeforeInstallPromptEvent);
    };
    const handleInstalled = () => setDeferred(null);
    window.addEventListener("beforeinstallprompt", handlePrompt);
    window.addEventListener("appinstalled", handleInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", handlePrompt);
      window.removeEventListener("appinstalled", handleInstalled);
    };
  }, []);

  const install = useCallback(async () => {
    if (deferred === null) return;
    // A prompt can be shown only once; whatever the user picks, the event is spent.
    setDeferred(null);
    await deferred.prompt();
    await deferred.userChoice;
  }, [deferred]);

  return { canInstall: deferred !== null, install };
}
