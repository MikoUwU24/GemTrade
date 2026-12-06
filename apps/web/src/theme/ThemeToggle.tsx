import { MoonIcon, SunIcon } from "lucide-react";
import { useCallback, type MouseEvent } from "react";
import { Button } from "@/components/ui/button";
import { useTheme } from "./theme-context";

const HALF = 2;

export function ThemeToggle() {
  const { theme, toggleTheme } = useTheme();
  const handleClick = useCallback(
    (event: MouseEvent<HTMLButtonElement>) => {
      const box = event.currentTarget.getBoundingClientRect();
      toggleTheme({ x: box.left + box.width / HALF, y: box.top + box.height / HALF });
    },
    [toggleTheme],
  );
  const label = theme === "dark" ? "Chuyển sang giao diện sáng" : "Chuyển sang giao diện tối";
  return (
    <Button variant="ghost" size="icon-sm" aria-label={label} title={label} onClick={handleClick}>
      {theme === "dark" ? <SunIcon /> : <MoonIcon />}
    </Button>
  );
}
