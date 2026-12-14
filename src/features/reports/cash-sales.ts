import { applyCorrectionValuesToLedgerReviewInput } from "../../server/calculations/ledger.ts";
import { excludeEmptyLedgers } from "./empty-ledger.ts";
import { getMonthlyClosingAnomalyReportMonthRange } from "./queries.ts";
import type { MonthlyClosingAnomalyReportMonthRange } from "./types.ts";

export type MonthlyCashSalesReportData = {
  monthRange: MonthlyClosingAnomalyReportMonthRange;
  // 선택 월에 입력된 장부가 없는 지점과, 전 지점이 그런 달의 합계는 0원과 구분해 null로 둔다.
  rows: Array<{
    storeId: string;
    storeName: string;
    cashAmount: number | null;
  }>;
  totalCashAmount: number | null;
};

// 지점장이 매출/결제 단계에 입력한 현금의 지점별 월 합계(정정 반영).
// 대상 장부는 월간 요약 리포트의 현금 합계와 같다(휴무·빈 장부 제외).
export async function getHqMonthlyCashSalesReport({
  month,
}: { month?: unknown } = {}): Promise<MonthlyCashSalesReportData> {
  const { getHeadquartersStoreScope, requireReportAccess } =
    await import("../../server/authz.ts");
  await requireReportAccess();
  const { stores } = await getHeadquartersStoreScope();
  const monthRange = getMonthlyClosingAnomalyReportMonthRange(month);
  const { db } = await import("../../server/db.ts");
  const { getLatestCorrectionValuesForLedgers } =
    await import("../corrections/queries.ts");

  const ledgers = await db.dailyLedger.findMany({
    where: {
      storeId: { in: stores.map((store) => store.id) },
      closingDate: { gte: monthRange.startDate, lte: monthRange.endDate },
      status: { not: "HOLIDAY" },
      ...excludeEmptyLedgers,
    },
    select: { id: true, storeId: true, cashAmount: true },
  });
  const correctionValuesByLedgerId = await getLatestCorrectionValuesForLedgers(
    ledgers.map((ledger) => ledger.id),
  );
  const cashByStoreId = new Map<string, number>();

  for (const ledger of ledgers) {
    // 정정 적용 규칙을 다른 리포트와 공유한다. 현금 외 입력값은 결과에 쓰지 않는다.
    const { reviewInput } = applyCorrectionValuesToLedgerReviewInput({
      ledgerId: ledger.id,
      reviewInput: {
        totalSalesAmount: 0,
        cashAmount: ledger.cashAmount,
        cardAmount: 0,
        otherPaymentAmount: 0,
        workerCount: null,
        expenseTotal: 0,
        inventoryItems: [],
      },
      corrections: correctionValuesByLedgerId.get(ledger.id)?.values() ?? [],
    });

    cashByStoreId.set(
      ledger.storeId,
      (cashByStoreId.get(ledger.storeId) ?? 0) + reviewInput.cashAmount,
    );
  }

  return {
    monthRange,
    rows: stores.map((store) => ({
      storeId: store.id,
      storeName: store.name,
      cashAmount: cashByStoreId.get(store.id) ?? null,
    })),
    totalCashAmount:
      cashByStoreId.size === 0
        ? null
        : [...cashByStoreId.values()].reduce(
            (sum, cashAmount) => sum + cashAmount,
            0,
          ),
  };
}
