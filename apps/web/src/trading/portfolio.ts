import type { PendingLotDto, Position, Quote } from "@gemtrade/contracts";
import { formatNumber } from "../lib/format-number";

const PERCENT_SCALE = 100;

export interface PositionValuation {
  readonly totalQuantity: number;
  readonly marketPrice: number | null;
  readonly marketValue: number | null;
  readonly unrealizedPnl: number | null;
  readonly unrealizedPct: number | null;
  readonly frozen: boolean;
}

export function valuePosition(input: {
  readonly position: Position;
  readonly quote: Quote | undefined;
}): PositionValuation {
  const { position, quote } = input;
  const totalQuantity = position.available + position.held + position.pending;
  const frozen = position.instrumentStatus === "delisted";
  const marketPrice = frozen ? position.lastClose : (quote?.px ?? position.lastClose);
  if (marketPrice === null) {
    return {
      totalQuantity,
      marketPrice: null,
      marketValue: null,
      unrealizedPnl: null,
      unrealizedPct: null,
      frozen,
    };
  }
  const marketValue = totalQuantity * marketPrice;
  const costBasis = totalQuantity * position.avgCost;
  const unrealizedPnl = marketValue - costBasis;
  const unrealizedPct = costBasis > 0 ? (unrealizedPnl / costBasis) * PERCENT_SCALE : null;
  return {
    totalQuantity,
    marketPrice,
    marketValue,
    unrealizedPnl,
    unrealizedPct,
    frozen,
  };
}

export function pendingLabel(lots: readonly PendingLotDto[]): string {
  return lots
    .map((lot) => {
      const [, month, day] = lot.availableOn.split("-");
      return `${formatNumber(lot.quantity)} về ${day}/${month}`;
    })
    .join(", ");
}
