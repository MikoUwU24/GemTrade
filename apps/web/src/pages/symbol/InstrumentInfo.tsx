import type { CwDetail, FutureDetail, InstrumentDetail } from "@gemtrade/contracts";
import { useMemo } from "react";

import { createPriceFormatter, formatNumber } from "../../lib/format-number";
import { futuresBasis } from "../../lib/futures-basis";
import { useQuote } from "../../realtime/use-quote";
import { cwMoneyness } from "./cw-moneyness";

const DECIMAL_BASE = 10;
const VN30_INDEX_SCALE = 2;
const BASIS_FORMAT = new Intl.NumberFormat("vi-VN", {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});

function CwInfoPanel({ cw, priceScale }: { readonly cw: CwDetail; readonly priceScale: number }) {
  const underlyingQuote = useQuote(cw.underlying);
  const formatPrice = useMemo(() => createPriceFormatter(priceScale), [priceScale]);
  const divisor = DECIMAL_BASE ** priceScale;
  const underlyingPx = underlyingQuote?.px ?? 0;
  const moneyness =
    underlyingPx > 0
      ? cwMoneyness({ underlyingPx, exercisePrice: cw.exercisePrice })
      : null;

  return (
    <section aria-label="Thông tin chứng quyền" className="flex flex-wrap items-center gap-4 rounded border p-3 text-xs">
      <span>
        Tổ chức phát hành: <strong>{cw.issuer}</strong>
      </span>
      <span>
        Mã cơ sở:{" "}
        <a href={`/symbol/${encodeURIComponent(cw.underlying)}`} className="font-semibold underline">
          {cw.underlying}
        </a>
      </span>
      <span>
        Tỷ lệ chuyển đổi: <strong>{formatNumber(cw.conversionRatio)}:1</strong>
      </span>
      <span>
        Giá thực hiện: <strong>{formatPrice(cw.exercisePrice / divisor)}</strong>
      </span>
      <span>
        Ngày đáo hạn: <strong>{cw.maturityDate}</strong>
      </span>
      <span>
        GD cuối: <strong>{cw.lastTradingDate}</strong>
      </span>
      {moneyness && (
        <span className="rounded border px-2 py-0.5 font-semibold">{moneyness}</span>
      )}
    </section>
  );
}

function FutureInfoPanel({
  liveSymbol,
  future,
  priceScale,
}: {
  readonly liveSymbol: string;
  readonly future: FutureDetail;
  readonly priceScale: number;
}) {
  const futureQuote = useQuote(liveSymbol);
  const indexQuote = useQuote(future.underlyingIndex);
  const hasBasis = (futureQuote?.px ?? 0) > 0 && (indexQuote?.px ?? 0) > 0;
  const basis = hasBasis
    ? futuresBasis(futureQuote?.px ?? 0, indexQuote?.px ?? 0, {
        future: priceScale,
        index: VN30_INDEX_SCALE,
      })
    : null;
  const formattedBasis =
    basis === null ? "—" : `${basis > 0 ? "+" : ""}${BASIS_FORMAT.format(basis)}`;

  return (
    <section aria-label="Thông tin hợp đồng tương lai" className="flex flex-wrap items-center gap-4 rounded border p-3 text-xs">
      <span>
        Chỉ số cơ sở: <strong>{future.underlyingIndex}</strong>
      </span>
      <span>
        Tháng đáo hạn: <strong>{future.contractMonth}</strong>
      </span>
      <span>
        Ngày GD cuối: <strong>{future.lastTradingDate}</strong>
      </span>
      <span>
        Hệ số nhân: <strong>{formatNumber(future.multiplier)}</strong>
      </span>
      <span>
        Độ lệch (Basis): <strong>{formattedBasis}</strong>
      </span>
    </section>
  );
}

export function InstrumentInfo({ detail }: { readonly detail: InstrumentDetail | undefined }) {
  if (!detail) return null;
  if (detail.cw) return <CwInfoPanel cw={detail.cw} priceScale={detail.priceScale} />;
  if (detail.future) {
    return (
      <FutureInfoPanel
        liveSymbol={detail.liveSymbol}
        future={detail.future}
        priceScale={detail.priceScale}
      />
    );
  }
  return null;
}
