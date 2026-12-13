import { cn } from "@/lib/utils";

interface SourceAttributionProperties {
  readonly className?: string;
}

export function SourceAttribution({ className }: SourceAttributionProperties) {
  return <p className={cn("text-xs text-muted-foreground", className)}>Dữ liệu: Alpaca (IEX/SIP), Yahoo Finance</p>;
}
