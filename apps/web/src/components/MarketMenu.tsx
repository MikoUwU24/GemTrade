import { MARKET_REGIONS, marketPagePath } from "@gemtrade/contracts";
import { Link } from "@tanstack/react-router";
import { ChevronDown } from "lucide-react";
import { useCallback, useState } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

/** Region list next to the "Toàn cảnh" item (BR-200); the item itself still opens the VN overview. */
export function MarketMenu() {
  const [isOpen, setIsOpen] = useState(false);
  const close = useCallback(() => setIsOpen(false), []);
  return (
    <Popover open={isOpen} onOpenChange={setIsOpen}>
      <PopoverTrigger aria-label="Chọn thị trường trên menu" className="-ml-1 px-0.5 text-muted-foreground hover:text-foreground">
        <ChevronDown className="size-4" aria-hidden="true" />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-40 p-1">
        <ul>
          {MARKET_REGIONS.map((region) => (
            <li key={region.region}>
              <Link to={marketPagePath(region.markets[0] ?? "vn")} onClick={close} className="block rounded-sm px-3 py-1.5 text-sm hover:bg-accent">
                {region.label}
              </Link>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}
