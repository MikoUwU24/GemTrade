import type { VolumeSpikesResponse } from "@gemtrade/contracts";
import { Link } from "@tanstack/react-router";
import { formatNumber } from "../lib/format-number";

const RATIO_FORMAT = new Intl.NumberFormat("vi-VN", { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/** §17.3 volume spike: session volume against its 20-session average at the same time of day. */
export function VolumeSpikeList({ data }: { readonly data: VolumeSpikesResponse | undefined }) {
  if (data === undefined) return null;
  if (data.asOfMark === null) return <p className="p-4 text-sm text-muted-foreground">Chỉ tính trong phiên giao dịch.</p>;
  if (data.spikes.length === 0) return <p className="p-4 text-sm text-muted-foreground">Chưa có mã nào có khối lượng đột biến.</p>;
  return (
    <ol className="divide-y">
      {data.spikes.map((spike) => (
        <li key={spike.symbol}>
          <Link
            to="/symbol/$symbol"
            params={{ symbol: spike.symbol }}
            className="grid grid-cols-[4.5rem_1fr_4.5rem] items-center gap-3 px-3 py-2 text-sm hover:bg-accent"
          >
            <span className="ticker">{spike.symbol}</span>
            <span className="figures text-xs text-muted-foreground">
              {formatNumber(spike.volume)} / TB {formatNumber(spike.averageVolume)}
            </span>
            <span className="text-right font-semibold">{RATIO_FORMAT.format(spike.ratio)}×</span>
          </Link>
        </li>
      ))}
    </ol>
  );
}
