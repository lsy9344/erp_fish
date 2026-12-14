import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

import { getHqMonthlyCashSalesReport } from "../../src/features/reports/cash-sales.ts";

const moduleUrl = (source) =>
  `data:text/javascript,${encodeURIComponent(source)}`;

test("monthly cash sales totals corrected cash per store and separates missing stores from zero cash", async () => {
  const stores = [
    { id: "anyang", name: "안양참수산" },
    { id: "guro", name: "구로참수산" },
    { id: "gangseo", name: "강서수산" },
  ];
  const ledgers = [
    { id: "anyang-1", storeId: "anyang", cashAmount: 100_000 },
    { id: "anyang-2", storeId: "anyang", cashAmount: 250_000 },
    { id: "guro-1", storeId: "guro", cashAmount: 0 },
  ];
  // 현금만 정정값을 쓴다. 같은 장부의 카드·총매출 정정은 현금 합계를 바꾸지 않는다.
  const corrections = ["cashAmount", "cardAmount", "totalSalesAmount"].map(
    (fieldKey, index) => ({
      targetType: "PAYMENT_FIELD",
      targetId: "anyang-2",
      fieldKey,
      latestAppliedValue: {
        kind: "money",
        value: [300_000, 999, 888][index],
        label: fieldKey,
      },
    }),
  );
  const replacements = {
    "/server/authz.ts": moduleUrl(`
      export async function requireReportAccess() {}
      export async function getHeadquartersStoreScope() {
        return { stores: ${JSON.stringify(stores)} };
      }`),
    "/server/db.ts": moduleUrl(`
      export const db = { dailyLedger: { findMany: async ({ where }) => {
        globalThis.__cashSalesWhere = where;
        if (where.closingDate.gte.toISOString().startsWith("2026-01")) return [];
        return ${JSON.stringify(ledgers)};
      } } };`),
    "/corrections/queries.ts": moduleUrl(`
      export async function getLatestCorrectionValuesForLedgers() {
        return new Map([["anyang-2", new Map(${JSON.stringify(
          corrections.map((correction) => [correction.fieldKey, correction]),
        )})]]);
      }`),
  };
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      const match = Object.keys(replacements).find((suffix) =>
        specifier.endsWith(suffix),
      );
      return match
        ? { url: replacements[match], shortCircuit: true }
        : nextResolve(specifier, context);
    },
  });

  try {
    const report = await getHqMonthlyCashSalesReport({ month: "2026-11" });

    assert.equal(report.monthRange.monthInput, "2026-11");
    assert.deepEqual(report.rows, [
      { storeId: "anyang", storeName: "안양참수산", cashAmount: 400_000 },
      { storeId: "guro", storeName: "구로참수산", cashAmount: 0 },
      { storeId: "gangseo", storeName: "강서수산", cashAmount: null },
    ]);
    assert.equal(report.totalCashAmount, 400_000);

    const where = globalThis.__cashSalesWhere;
    assert.deepEqual(where.storeId, { in: ["anyang", "guro", "gangseo"] });
    assert.equal(
      where.closingDate.gte.toISOString().slice(0, 10),
      "2026-11-01",
    );
    assert.equal(
      where.closingDate.lte.toISOString().slice(0, 10),
      "2026-11-30",
    );
    assert.deepEqual(where.status, { not: "HOLIDAY" });

    // 어느 지점도 입력하지 않은 달의 합계는 0원이 아니라 입력 없음이다.
    const emptyMonth = await getHqMonthlyCashSalesReport({ month: "2026-01" });
    assert.equal(emptyMonth.totalCashAmount, null);
  } finally {
    hooks.deregister();
    delete globalThis.__cashSalesWhere;
  }
});
