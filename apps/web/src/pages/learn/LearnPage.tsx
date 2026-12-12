import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { formatNumber } from "../../lib/format-number";
import { bpsToPercent, LEARN_RULES } from "./market-rules";

const PERCENT = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 2 });
const percent = (bps: number): string => `${PERCENT.format(bpsToPercent(bps))}%`;
const { hose, hnx, upcom, futures } = LEARN_RULES;

function Section({ id, title, brIds, children }: { readonly id: string; readonly title: string; readonly brIds: readonly string[]; readonly children: ReactNode }) {
  return (
    <section id={id} aria-labelledby={`${id}-title`} className="panel flex scroll-mt-20 flex-col gap-2 p-4">
      <h2 id={`${id}-title`} className="text-lg font-semibold">
        <a href={`#${id}`} className="hover:underline">{title}</a>
      </h2>
      {children}
      <p className="text-xs text-muted-foreground">Luật: {brIds.join(", ")}</p>
    </section>
  );
}

function TickTable() {
  return (
    <table className="w-full max-w-md text-sm">
      <thead className="text-left text-xs text-muted-foreground"><tr><th className="py-1">Giá từ (đồng)</th><th className="py-1">Bước giá HOSE (đồng)</th></tr></thead>
      <tbody className="figures">
        {hose.tickSizes.stock.map((entry) => (
          <tr key={entry.minPrice} className="border-t"><td className="py-1">{formatNumber(entry.minPrice)}</td><td className="py-1" data-tick>{formatNumber(entry.tick)}</td></tr>
        ))}
      </tbody>
    </table>
  );
}

/** F-28 /learn: the trading rules the simulator enforces, with numbers read from the seeded market rules. */
export function LearnPage() {
  return (
    <main className="mx-auto flex max-w-3xl flex-col gap-4 p-4">
      <h1 className="text-2xl font-semibold">Giải thích luật giao dịch</h1>
      <nav aria-label="Mục lục" className="flex flex-wrap gap-3 text-sm">
        {[["t2", "T+2"], ["bien-do", "Biên độ"], ["buoc-gia", "Bước giá"], ["ato-atc", "Phiên ATO/ATC"], ["ky-quy", "Ký quỹ phái sinh"]].map(([id, label]) => (
          <a key={id} href={`#${id ?? ""}`} className="text-primary hover:underline">{label}</a>
        ))}
      </nav>
      <Section id="t2" title="Thanh toán T+2" brIds={["BR-46", "BR-139"]}>
        <p>Cổ phiếu mua hôm nay về tài khoản và bán được từ phiên <strong data-rule="settlementDays">T+{hose.settlementDays}</strong> (tính theo ngày giao dịch). Trước đó chỉ bán được số lượng khả dụng, không bán khống.</p>
        <p className="text-sm"><Link to="/trade" className="text-primary hover:underline">Mở phiếu lệnh</Link> để xem số lượng khả dụng và chờ về.</p>
      </Section>
      <Section id="bien-do" title="Biên độ giá" brIds={["BR-36"]}>
        <p>Giá đặt phải nằm giữa giá sàn và giá trần của ngày, tính từ giá tham chiếu:</p>
        <ul className="list-disc pl-6">
          <li>HOSE ±<span data-rule="hoseBand">{percent(hose.bandBps)}</span></li>
          <li>HNX ±<span data-rule="hnxBand">{percent(hnx.bandBps)}</span></li>
          <li>UPCoM ±<span data-rule="upcomBand">{percent(upcom.bandBps)}</span></li>
          <li>Hợp đồng tương lai VN30 ±<span data-rule="futuresBand">{percent(futures.bandBps)}</span></li>
        </ul>
        <p className="text-sm"><Link to="/board" className="text-primary hover:underline">Bảng giá</Link> hiển thị trần, sàn, tham chiếu của từng mã.</p>
      </Section>
      <Section id="buoc-gia" title="Bước giá và lô" brIds={["BR-36"]}>
        <TickTable />
        <p>HNX và UPCoM: bước giá <span data-rule="hnxTick">{formatNumber(hnx.tickSizes.stock[0]?.tick ?? 0)}</span> đồng. Lô giao dịch <span data-rule="lotSize">{formatNumber(hose.lotSize)}</span> cổ phiếu; chưa hỗ trợ lô lẻ.</p>
      </Section>
      <Section id="ato-atc" title="Phiên ATO và ATC" brIds={["BR-34", "BR-35", "BR-42"]}>
        <p>Lệnh ATO chỉ đặt trong phiên mở cửa, ATC chỉ trong phiên đóng cửa; lệnh thị trường không đặt được trong hai phiên này. Lệnh ATO/ATC khớp toàn bộ tại giá mở cửa/đóng cửa chính thức. Ngoài giờ giao dịch, lệnh bị từ chối "ngoài phiên".</p>
        <p className="text-sm">Trạng thái phiên hiện tại hiển thị trên <Link to="/board" className="text-primary hover:underline">bảng giá</Link>.</p>
      </Section>
      <Section id="ky-quy" title="Ký quỹ phái sinh" brIds={["BR-52", "BR-54"]}>
        <p>Mở vị thế hợp đồng tương lai cần ký quỹ ban đầu <strong data-rule="initialMargin">{percent(futures.initialMarginBps)}</strong> giá trị hợp đồng. Tỷ lệ sử dụng ký quỹ từ <span data-rule="marginWarn">{percent(futures.marginWarnBps)}</span> sẽ có cảnh báo; từ <span data-rule="marginLiquidate">{percent(futures.marginLiquidateBps)}</span> trong phiên, hệ thống tự động đóng vị thế.</p>
        <p className="text-sm"><Link to="/trade" className="text-primary hover:underline">Tài khoản phái sinh</Link> hiển thị tỷ lệ ký quỹ đang dùng.</p>
      </Section>
    </main>
  );
}
