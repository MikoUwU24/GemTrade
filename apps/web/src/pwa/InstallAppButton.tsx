import { useCallback } from "react";
import { Button } from "@/components/ui/button";
import { useInstallPrompt } from "./use-install-prompt";

export function InstallAppButton() {
  const { canInstall, install } = useInstallPrompt();
  const handleInstall = useCallback(() => {
    install().catch((error: unknown) => {
      console.warn("app install prompt failed", error);
    });
  }, [install]);
  if (!canInstall) return null;
  return (
    <Button variant="outline" size="sm" onClick={handleInstall}>
      Cài ứng dụng
    </Button>
  );
}
