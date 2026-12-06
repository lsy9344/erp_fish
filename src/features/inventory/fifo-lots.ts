import type { Prisma } from "../../../generated/prisma";
import {
  calculateInventoryAmount,
  calculateSystemInventoryQuantity,
} from "../../server/calculations/inventory.ts";
import { decimalToNumber } from "../../lib/decimal.ts";
import {
  MAX_VALIDATION_INTEGER,
  roundToTwoDecimals,
} from "../../lib/validation.ts";
import {
  loadResolvedLotSalesPricesInTx,
  lotSalesPriceKey,
  type LotPlannedUnitPriceSource,
} from "./lot-sales-price.ts";

type InventoryLotSourceValue =
  | "OPENING"
  | "PREVIOUS_CARRYOVER"
  | "PURCHASE"
  | "CONVERSION"
  | "LEGACY_OPENING";

export type FifoPreviousLotInput = {
  lotOriginKey: string;
  sourceType: InventoryLotSourceValue;
  sourceLedgerId: string | null;
  sourcePurchaseItemId: string | null;
  sourceConversionAllocationId?: string | null;
  unitPrice: number;
  remainingQuantity: number;
  remainingAmount?: number;
  // WO-G(2026-06-22): 이월 lot의 원천 영업 기준일. 이월 시에도 그대로 보존한다.
  sourceBusinessDate: Date | null;
};

export type FifoPurchaseLotInput = {
  id: string;
  lotOriginKey: string;
  unitPrice: number;
  quantity: number;
};

export type FifoConversionInLotInput = {
  allocationId: string;
  lotOriginKey: string;
  sourceBusinessDate: Date | null;
  unitPrice: number;
  quantity: number;
  costAmount: number;
};

export type FifoConversionOutInput = {
  allocationId: string;
  sourceLotOriginKey: string;
  quantity: number;
  costAmount: number;
};

export type FifoLegacyOpeningInput = {
  lotOriginKey: string;
  unitPrice: number;
  quantity: number;
};

export type FifoLossInput = {
  id: string;
  quantity: number;
};

export type FifoLossLotAllocation = {
  ledgerLossItemId: string;
  lotOriginKey: string;
  quantity: number;
  unitCost: number;
  costAmount: number;
};

export type FifoLotSnapshot = {
  lotOriginKey: string;
  sourceType: InventoryLotSourceValue;
  sourceLedgerId: string | null;
  sourcePurchaseItemId: string | null;
  sourceConversionAllocationId: string | null;
  sourceBusinessDate: Date | null;
  unitPrice: number;
  originalQuantity: number;
  consumedQuantity: number;
  lossQuantity: number;
  soldQuantity: number;
  conversionOutQuantity: number;
  remainingQuantity: number;
  originalAmount: number;
  consumedAmount: number;
  lossAmount: number;
  soldAmount: number;
  conversionOutAmount: number;
  remainingAmount: number;
  sortOrder: number;
};

function amount(quantity: number, unitPrice: number) {
  const result = calculateInventoryAmount(quantity, unitPrice);

  if (result === null) {
    throw new Error("FIFO_AMOUNT_UNAVAILABLE");
  }

  return result;
}

function addBoundedAmount(total: number, value: number) {
  const result = total + value;

  if (!Number.isSafeInteger(result) || result > MAX_VALIDATION_INTEGER) {
    throw new Error("FIFO_AMOUNT_UNAVAILABLE");
  }

  return result;
}

export function calculateInventoryTransferCostAmount({
  quantity,
  availableQuantity,
  availableAmount,
}: {
  quantity: number;
  availableQuantity: number;
  availableAmount: number;
}) {
  if (
    !Number.isFinite(quantity) ||
    !Number.isFinite(availableQuantity) ||
    !Number.isSafeInteger(availableAmount) ||
    quantity <= 0 ||
    availableQuantity <= 0 ||
    quantity > availableQuantity ||
    availableAmount < 0 ||
    availableAmount > MAX_VALIDATION_INTEGER
  ) {
    return null;
  }

  const result = Math.round((availableAmount * quantity) / availableQuantity);

  return Number.isSafeInteger(result) &&
    result >= 0 &&
    result <= availableAmount &&
    result <= MAX_VALIDATION_INTEGER
    ? result
    : null;
}

function positiveQuantity(value: number) {
  return Number.isFinite(value) && value > 0;
}

export function calculateFifoLotSnapshots({
  previousLots,
  legacyOpening,
  purchases,
  losses = [],
  conversionIns = [],
  conversionOuts = [],
  closingQuantity,
  businessDate = null,
}: {
  previousLots: FifoPreviousLotInput[];
  legacyOpening: FifoLegacyOpeningInput;
  purchases: FifoPurchaseLotInput[];
  losses?: FifoLossInput[];
  conversionIns?: FifoConversionInLotInput[];
  conversionOuts?: FifoConversionOutInput[];
  closingQuantity: number;
  // WO-G(2026-06-22): 현재 장부의 영업 기준일(closingDate). PURCHASE lot과
  // 원천 영업일이 없는 기초/LEGACY lot의 fallback 기준일로 쓴다.
  businessDate?: Date | null;
}) {
  const sourceLots: Array<{
    lotOriginKey: string;
    sourceType: InventoryLotSourceValue;
    sourceLedgerId: string | null;
    sourcePurchaseItemId: string | null;
    sourceConversionAllocationId: string | null;
    sourceBusinessDate: Date | null;
    unitPrice: number;
    quantity: number;
    originalAmount: number;
  }> = [];

  if (previousLots.length > 0) {
    for (const lot of previousLots) {
      if (!positiveQuantity(lot.remainingQuantity)) continue;

      sourceLots.push({
        lotOriginKey: lot.lotOriginKey,
        sourceType: lot.sourceType,
        sourceLedgerId: lot.sourceLedgerId,
        sourcePurchaseItemId: lot.sourcePurchaseItemId,
        sourceConversionAllocationId: lot.sourceConversionAllocationId ?? null,
        // 이월 lot은 원천 영업일을 보존한다. 없으면 현재 영업일로 보정한다.
        sourceBusinessDate: lot.sourceBusinessDate ?? businessDate,
        unitPrice: lot.unitPrice,
        quantity: lot.remainingQuantity,
        originalAmount:
          lot.remainingAmount ?? amount(lot.remainingQuantity, lot.unitPrice),
      });
    }
  } else if (positiveQuantity(legacyOpening.quantity)) {
    sourceLots.push({
      lotOriginKey: legacyOpening.lotOriginKey,
      sourceType: "LEGACY_OPENING",
      sourceLedgerId: null,
      sourcePurchaseItemId: null,
      sourceConversionAllocationId: null,
      sourceBusinessDate: businessDate,
      unitPrice: legacyOpening.unitPrice,
      quantity: legacyOpening.quantity,
      originalAmount: amount(legacyOpening.quantity, legacyOpening.unitPrice),
    });
  }

  for (const purchase of purchases) {
    if (!positiveQuantity(purchase.quantity)) continue;

    sourceLots.push({
      lotOriginKey: purchase.lotOriginKey,
      sourceType: "PURCHASE",
      sourceLedgerId: null,
      sourcePurchaseItemId: purchase.id,
      sourceConversionAllocationId: null,
      // 매입 lot의 영업일은 매입이 기록된 현재 장부의 closingDate다.
      sourceBusinessDate: businessDate,
      unitPrice: purchase.unitPrice,
      quantity: purchase.quantity,
      originalAmount: amount(purchase.quantity, purchase.unitPrice),
    });
  }

  for (const conversion of conversionIns) {
    if (!positiveQuantity(conversion.quantity)) continue;

    sourceLots.push({
      lotOriginKey: conversion.lotOriginKey,
      sourceType: "CONVERSION",
      sourceLedgerId: null,
      sourcePurchaseItemId: null,
      sourceConversionAllocationId: conversion.allocationId,
      sourceBusinessDate: conversion.sourceBusinessDate ?? businessDate,
      unitPrice: conversion.unitPrice,
      quantity: conversion.quantity,
      originalAmount: conversion.costAmount,
    });
  }

  const availableQuantity = roundToTwoDecimals(
    sourceLots.reduce((sum, lot) => sum + lot.quantity, 0),
  );

  const lossQuantityByLot = sourceLots.map(() => 0);
  const availableAfterLoss = sourceLots.map((lot) => lot.quantity);
  const conversionOutQuantityByLot = sourceLots.map(() => 0);
  const conversionOutAmountByLot = sourceLots.map(() => 0);

  // 전환 배분은 전환 시점에 원천 lot과 원가가 확정된다(ADR 0001). 손실·판매가 그 lot을
  // 먼저 소진하면 재배분할 수 없어 저장이 막히므로(2026-12-06 안양/못골), 자기 lot에서
  // 가장 먼저 확보하고 손실·판매는 남은 수량에서 FIFO로 나눈다. 근거 미상 보정 lot은
  // 손실 뒤에 만들어지므로 그 lot에서 한 전환은 보정 lot을 만든 뒤 한 번 더 확보한다.
  const unreservedConversionQuantity = conversionOuts.map((conversion) =>
    roundToTwoDecimals(Math.max(0, conversion.quantity)),
  );
  const reserveConversionLots = () => {
    conversionOuts.forEach((conversion, conversionIndex) => {
      for (
        let index = 0;
        index < sourceLots.length &&
        (unreservedConversionQuantity[conversionIndex] ?? 0) > 0;
        index++
      ) {
        if (sourceLots[index]?.lotOriginKey !== conversion.sourceLotOriginKey) {
          continue;
        }

        const allocatedQuantity = roundToTwoDecimals(
          Math.min(
            availableAfterLoss[index] ?? 0,
            unreservedConversionQuantity[conversionIndex] ?? 0,
          ),
        );

        if (allocatedQuantity <= 0) continue;

        availableAfterLoss[index] = roundToTwoDecimals(
          (availableAfterLoss[index] ?? 0) - allocatedQuantity,
        );
        conversionOutQuantityByLot[index] = roundToTwoDecimals(
          (conversionOutQuantityByLot[index] ?? 0) + allocatedQuantity,
        );
        conversionOutAmountByLot[index] = addBoundedAmount(
          conversionOutAmountByLot[index] ?? 0,
          conversion.costAmount,
        );
        unreservedConversionQuantity[conversionIndex] = roundToTwoDecimals(
          (unreservedConversionQuantity[conversionIndex] ?? 0) -
            allocatedQuantity,
        );
      }
    });
  };

  reserveConversionLots();

  const lossAllocations: FifoLossLotAllocation[] = [];
  let lossLotIndex = 0;

  for (const loss of losses) {
    let remainingLoss = roundToTwoDecimals(Math.max(0, loss.quantity));

    while (remainingLoss > 0 && lossLotIndex < sourceLots.length) {
      const lot = sourceLots[lossLotIndex]!;
      const allocatedQuantity = roundToTwoDecimals(
        Math.min(availableAfterLoss[lossLotIndex] ?? 0, remainingLoss),
      );

      if (allocatedQuantity <= 0) {
        lossLotIndex += 1;
        continue;
      }

      availableAfterLoss[lossLotIndex] = roundToTwoDecimals(
        (availableAfterLoss[lossLotIndex] ?? 0) - allocatedQuantity,
      );
      lossQuantityByLot[lossLotIndex] = roundToTwoDecimals(
        (lossQuantityByLot[lossLotIndex] ?? 0) + allocatedQuantity,
      );
      remainingLoss = roundToTwoDecimals(remainingLoss - allocatedQuantity);
      lossAllocations.push({
        ledgerLossItemId: loss.id,
        lotOriginKey: lot.lotOriginKey,
        quantity: allocatedQuantity,
        unitCost: lot.unitPrice,
        costAmount: 0,
      });

      if ((availableAfterLoss[lossLotIndex] ?? 0) <= 0) {
        lossLotIndex += 1;
      }
    }
  }

  const allocatedLossQuantity = roundToTwoDecimals(
    lossQuantityByLot.reduce((sum, quantity) => sum + quantity, 0),
  );
  const availablePostLossQuantity = roundToTwoDecimals(
    availableQuantity - allocatedLossQuantity,
  );

  // 손실을 먼저 차감한 뒤에도 마감 재고가 더 크면, 그 차이만 근거 미상 재고로
  // 보정한다. 손실 전 수량과 비교하면 손실 2개·마감 9개 같은 경우 1개가 사라진다.
  const requestedConversionOutQuantity = roundToTwoDecimals(
    conversionOuts.reduce(
      (sum, conversion) => sum + Math.max(0, conversion.quantity),
      0,
    ),
  );
  const availablePostConversionQuantity = roundToTwoDecimals(
    availablePostLossQuantity - requestedConversionOutQuantity,
  );

  if (closingQuantity > availablePostConversionQuantity) {
    const adjustmentQuantity = roundToTwoDecimals(
      closingQuantity - availablePostConversionQuantity,
    );
    sourceLots.push({
      lotOriginKey: `${legacyOpening.lotOriginKey}:adjustment`,
      sourceType: "LEGACY_OPENING",
      sourceLedgerId: null,
      sourcePurchaseItemId: null,
      sourceConversionAllocationId: null,
      sourceBusinessDate: businessDate,
      unitPrice: legacyOpening.unitPrice,
      quantity: adjustmentQuantity,
      originalAmount: amount(adjustmentQuantity, legacyOpening.unitPrice),
    });
    lossQuantityByLot.push(0);
    availableAfterLoss.push(adjustmentQuantity);
    conversionOutQuantityByLot.push(0);
    conversionOutAmountByLot.push(0);
    reserveConversionLots();
  }

  if (unreservedConversionQuantity.some((quantity) => quantity > 0)) {
    throw new Error("FIFO_CONVERSION_ALLOCATION_UNAVAILABLE");
  }

  // availableAfterLoss는 이미 전환 확보분을 뺀 수량이다.
  let quantityToSell = roundToTwoDecimals(
    Math.max(
      0,
      availableAfterLoss.reduce((sum, quantity) => sum + quantity, 0) -
        closingQuantity,
    ),
  );
  const soldQuantityByLot = sourceLots.map(() => 0);

  for (
    let index = 0;
    index < sourceLots.length && quantityToSell > 0;
    index++
  ) {
    const soldQuantity = roundToTwoDecimals(
      Math.min(availableAfterLoss[index] ?? 0, quantityToSell),
    );
    soldQuantityByLot[index] = soldQuantity;
    availableAfterLoss[index] = roundToTwoDecimals(
      (availableAfterLoss[index] ?? 0) - soldQuantity,
    );
    quantityToSell = roundToTwoDecimals(quantityToSell - soldQuantity);
  }

  let consumedAmount = 0;
  let lossAmount = 0;
  let soldAmount = 0;
  let conversionOutAmount = 0;
  let remainingAmount = 0;
  const lots: FifoLotSnapshot[] = sourceLots.map((lot, index) => {
    const lotLossQuantity = lossQuantityByLot[index] ?? 0;
    const soldQuantity = soldQuantityByLot[index] ?? 0;
    const conversionOutQuantity = conversionOutQuantityByLot[index] ?? 0;
    const consumedQuantity = roundToTwoDecimals(
      lotLossQuantity + soldQuantity + conversionOutQuantity,
    );
    const remainingQuantity = roundToTwoDecimals(
      lot.quantity - consumedQuantity,
    );
    const lotConversionOutAmount = conversionOutAmountByLot[index] ?? 0;
    const quantityAfterConversion = roundToTwoDecimals(
      lot.quantity - conversionOutQuantity,
    );
    const amountAfterConversion = lot.originalAmount - lotConversionOutAmount;

    if (
      quantityAfterConversion < 0 ||
      !Number.isSafeInteger(amountAfterConversion) ||
      amountAfterConversion < 0
    ) {
      throw new Error("FIFO_AMOUNT_UNAVAILABLE");
    }

    const lotLossAmount =
      lotLossQuantity === 0
        ? 0
        : calculateInventoryTransferCostAmount({
            quantity: lotLossQuantity,
            availableQuantity: quantityAfterConversion,
            availableAmount: amountAfterConversion,
          });

    if (lotLossAmount === null) {
      throw new Error("FIFO_AMOUNT_UNAVAILABLE");
    }

    const quantityAfterLoss = roundToTwoDecimals(
      quantityAfterConversion - lotLossQuantity,
    );
    const amountAfterLoss = amountAfterConversion - lotLossAmount;
    const lotSoldAmount =
      soldQuantity === 0
        ? 0
        : calculateInventoryTransferCostAmount({
            quantity: soldQuantity,
            availableQuantity: quantityAfterLoss,
            availableAmount: amountAfterLoss,
          });

    if (lotSoldAmount === null) {
      throw new Error("FIFO_AMOUNT_UNAVAILABLE");
    }

    const lotConsumedAmount = addBoundedAmount(
      addBoundedAmount(lotLossAmount, lotSoldAmount),
      lotConversionOutAmount,
    );
    const lotRemainingAmount = lot.originalAmount - lotConsumedAmount;

    if (!Number.isSafeInteger(lotRemainingAmount) || lotRemainingAmount < 0) {
      throw new Error("FIFO_AMOUNT_UNAVAILABLE");
    }
    consumedAmount = addBoundedAmount(consumedAmount, lotConsumedAmount);
    lossAmount = addBoundedAmount(lossAmount, lotLossAmount);
    soldAmount = addBoundedAmount(soldAmount, lotSoldAmount);
    conversionOutAmount = addBoundedAmount(
      conversionOutAmount,
      lotConversionOutAmount,
    );
    remainingAmount = addBoundedAmount(remainingAmount, lotRemainingAmount);

    return {
      lotOriginKey: lot.lotOriginKey,
      sourceType: lot.sourceType,
      sourceLedgerId: lot.sourceLedgerId,
      sourcePurchaseItemId: lot.sourcePurchaseItemId,
      sourceConversionAllocationId: lot.sourceConversionAllocationId,
      sourceBusinessDate: lot.sourceBusinessDate,
      unitPrice: lot.unitPrice,
      originalQuantity: lot.quantity,
      consumedQuantity,
      lossQuantity: lotLossQuantity,
      soldQuantity,
      conversionOutQuantity,
      remainingQuantity,
      originalAmount: lot.originalAmount,
      consumedAmount: lotConsumedAmount,
      lossAmount: lotLossAmount,
      soldAmount: lotSoldAmount,
      conversionOutAmount: lotConversionOutAmount,
      remainingAmount: lotRemainingAmount,
      sortOrder: index,
    };
  });

  for (const lot of lots) {
    const allocations = lossAllocations.filter(
      (allocation) => allocation.lotOriginKey === lot.lotOriginKey,
    );
    let unallocatedQuantity = lot.lossQuantity;
    let unallocatedAmount = lot.lossAmount;

    for (const allocation of allocations) {
      const allocationAmount = calculateInventoryTransferCostAmount({
        quantity: allocation.quantity,
        availableQuantity: unallocatedQuantity,
        availableAmount: unallocatedAmount,
      });

      if (allocationAmount === null) {
        throw new Error("FIFO_AMOUNT_UNAVAILABLE");
      }

      allocation.costAmount = allocationAmount;
      unallocatedQuantity = roundToTwoDecimals(
        unallocatedQuantity - allocation.quantity,
      );
      unallocatedAmount -= allocationAmount;
    }
  }

  return {
    lots,
    lossAllocations,
    consumedAmount,
    lossAmount,
    soldAmount,
    conversionOutAmount,
    remainingAmount,
    containsLegacyOpening: lots.some(
      (lot) => lot.sourceType === "LEGACY_OPENING",
    ),
  };
}

export type InventoryFifoLotView = {
  lotOriginKey: string;
  sourceType: InventoryLotSourceValue;
  sourceLedgerId: string | null;
  sourcePurchaseItemId: string | null;
  // purchaseDate는 매입 레코드 생성 시각(createdAt)이라 "며칠 자 입고분"을 정확히
  // 나타내지 못한다. sourceBusinessDate는 입고 영업일(매입 장부 closingDate / 이월 원천 영업일)을
  // 보존하므로, 팝업에서 "며칠 자에 입고된 물량인지"(point_summary.md:56) 추적의 근거로 쓴다.
  purchaseDate: string | null;
  sourceBusinessDate: string | null;
  unitPrice: number;
  originalQuantity: number;
  consumedQuantity: number;
  lossQuantity: number;
  soldQuantity: number;
  conversionOutQuantity: number;
  remainingQuantity: number;
  originalAmount: number;
  consumedAmount: number;
  lossAmount: number;
  soldAmount: number;
  conversionOutAmount: number;
  remainingAmount: number;
  plannedUnitPrice: number | null;
  plannedUnitPriceSource: LotPlannedUnitPriceSource | null;
  expectedRevenue: number | null;
  expectedProfit: number | null;
  expectedMarginRate: number | null;
  sortOrder: number;
};

export function toInventoryFifoLotViews(
  lots: readonly FifoLotSnapshot[],
): InventoryFifoLotView[] {
  return lots.map((lot) => ({
    lotOriginKey: lot.lotOriginKey,
    sourceType: lot.sourceType,
    sourceLedgerId: lot.sourceLedgerId,
    sourcePurchaseItemId: lot.sourcePurchaseItemId,
    purchaseDate: null,
    sourceBusinessDate: lot.sourceBusinessDate?.toISOString() ?? null,
    unitPrice: lot.unitPrice,
    originalQuantity: lot.originalQuantity,
    consumedQuantity: lot.consumedQuantity,
    lossQuantity: lot.lossQuantity,
    soldQuantity: lot.soldQuantity,
    conversionOutQuantity: lot.conversionOutQuantity,
    remainingQuantity: lot.remainingQuantity,
    originalAmount: lot.originalAmount,
    consumedAmount: lot.consumedAmount,
    lossAmount: lot.lossAmount,
    soldAmount: lot.soldAmount,
    conversionOutAmount: lot.conversionOutAmount,
    remainingAmount: lot.remainingAmount,
    plannedUnitPrice: null,
    plannedUnitPriceSource: null,
    expectedRevenue: null,
    expectedProfit: null,
    expectedMarginRate: null,
    sortOrder: lot.sortOrder,
  }));
}

const fifoLotViewSelect = {
  lotOriginKey: true,
  ledgerInventoryItemId: true,
  productId: true,
  sourceType: true,
  sourceLedgerId: true,
  sourcePurchaseItemId: true,
  sourceBusinessDate: true,
  unitPrice: true,
  originalQuantity: true,
  consumedQuantity: true,
  lossQuantity: true,
  soldQuantity: true,
  conversionOutQuantity: true,
  remainingQuantity: true,
  originalAmount: true,
  consumedAmount: true,
  lossAmount: true,
  soldAmount: true,
  conversionOutAmount: true,
  remainingAmount: true,
  sortOrder: true,
  sourcePurchaseItem: {
    select: {
      createdAt: true,
    },
  },
} as const;

// 재고 화면의 "어떤 lot을 팔았는지" 판매 lot 이력 팝업용 read 경로.
// 품목별로 매입(또는 이월) lot의 단가·원수량·소진수량·잔량을 sortOrder(FIFO 순서)대로 반환한다.
export async function getLedgerInventoryFifoLotsByProductId(
  tx: Prisma.TransactionClient,
  dailyLedgerId: string,
): Promise<Map<string, InventoryFifoLotView[]>> {
  const lots = await tx.ledgerInventoryFifoLot.findMany({
    where: { dailyLedgerId },
    select: fifoLotViewSelect,
    orderBy: [{ productId: "asc" }, { sortOrder: "asc" }],
  });

  const byProductId = new Map<string, InventoryFifoLotView[]>();

  for (const lot of lots) {
    const rows = byProductId.get(lot.productId) ?? [];

    rows.push({
      lotOriginKey: lot.lotOriginKey,
      sourceType: lot.sourceType,
      sourceLedgerId: lot.sourceLedgerId,
      sourcePurchaseItemId: lot.sourcePurchaseItemId,
      purchaseDate: lot.sourcePurchaseItem?.createdAt.toISOString() ?? null,
      sourceBusinessDate: lot.sourceBusinessDate?.toISOString() ?? null,
      unitPrice: lot.unitPrice,
      originalQuantity: decimalToNumber(lot.originalQuantity),
      consumedQuantity: decimalToNumber(lot.consumedQuantity),
      lossQuantity: decimalToNumber(lot.lossQuantity),
      soldQuantity: decimalToNumber(lot.soldQuantity),
      conversionOutQuantity: decimalToNumber(lot.conversionOutQuantity),
      remainingQuantity: decimalToNumber(lot.remainingQuantity),
      originalAmount: lot.originalAmount,
      consumedAmount: lot.consumedAmount,
      lossAmount: lot.lossAmount,
      soldAmount: lot.soldAmount,
      conversionOutAmount: lot.conversionOutAmount,
      remainingAmount: lot.remainingAmount,
      plannedUnitPrice: null,
      plannedUnitPriceSource: null,
      expectedRevenue: null,
      expectedProfit: null,
      expectedMarginRate: null,
      sortOrder: lot.sortOrder,
    });
    byProductId.set(lot.productId, rows);
  }

  return byProductId;
}

function groupByProductId<T extends { productId: string }>(items: T[]) {
  const grouped = new Map<string, T[]>();

  for (const item of items) {
    const current = grouped.get(item.productId) ?? [];
    current.push(item);
    grouped.set(item.productId, current);
  }

  return grouped;
}

function sumQuantity(items: Array<{ quantity: number }>) {
  return items.reduce((sum, item) => sum + item.quantity, 0);
}

async function loadInventoryConversionInputs(
  tx: Prisma.TransactionClient,
  dailyLedgerId: string,
) {
  const conversions = await tx.ledgerInventoryConversion.findMany({
    where: { dailyLedgerId },
    select: {
      sourceProductId: true,
      targetProductId: true,
      dailyLedger: { select: { closingDate: true } },
      allocations: {
        select: {
          id: true,
          sourceLotOriginKey: true,
          sourceBusinessDate: true,
          unitCost: true,
          quantity: true,
          costAmount: true,
          sortOrder: true,
        },
        orderBy: { sortOrder: "asc" },
      },
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  const incomingByProductId = new Map<string, FifoConversionInLotInput[]>();
  const outgoingByProductId = new Map<string, FifoConversionOutInput[]>();

  for (const conversion of conversions) {
    const incoming = incomingByProductId.get(conversion.targetProductId) ?? [];
    const outgoing = outgoingByProductId.get(conversion.sourceProductId) ?? [];

    for (const allocation of conversion.allocations) {
      const quantity = decimalToNumber(allocation.quantity);
      incoming.push({
        allocationId: allocation.id,
        lotOriginKey: `conversion:${allocation.id}`,
        sourceBusinessDate: conversion.dailyLedger.closingDate,
        unitPrice: allocation.unitCost,
        quantity,
        costAmount: allocation.costAmount,
      });
      outgoing.push({
        allocationId: allocation.id,
        sourceLotOriginKey: allocation.sourceLotOriginKey,
        quantity,
        costAmount: allocation.costAmount,
      });
    }

    incomingByProductId.set(conversion.targetProductId, incoming);
    outgoingByProductId.set(conversion.sourceProductId, outgoing);
  }

  return { incomingByProductId, outgoingByProductId };
}

type FifoAmountValidationItem = {
  productId: string;
  unitPrice: number;
  previousQuantity: number;
  currentQuantity: number | null;
  quantity: number | null;
  carryoverLedgerId: string | null;
};

export type LedgerInventoryFifoSnapshot = {
  purchasedQuantity: number;
  conversionInQuantity: number;
  conversionOutQuantity: number;
  lossItems: Array<{ id: string; recoveredAmount: number }>;
  fifo: ReturnType<typeof calculateFifoLotSnapshots>;
};

export type LedgerInventoryFifoPreflight = {
  invalidProductIds: string[];
  snapshotsByProductId: Map<string, LedgerInventoryFifoSnapshot>;
};

// 저장과 같은 원천 lot/매입/손실을 읽고 같은 순수 FIFO 계산을 실행한다. mutation 전
// Int 금액 경계를 행 오류로 바꾸기 위한 preflight이며 DB에는 아무것도 쓰지 않는다.
export async function getLedgerInventoryFifoAmountErrorProductIdsInTx(
  tx: Prisma.TransactionClient,
  dailyLedgerId: string,
  businessDate: Date,
  items: FifoAmountValidationItem[],
): Promise<LedgerInventoryFifoPreflight> {
  if (items.length === 0) {
    return { invalidProductIds: [], snapshotsByProductId: new Map() };
  }

  const productIds = items.map((item) => item.productId);
  const carryoverLedgerIds = [
    ...new Set(
      items
        .map((item) => item.carryoverLedgerId)
        .filter((id): id is string => Boolean(id)),
    ),
  ];
  const [purchases, losses, previousLots, conversionInputs] = await Promise.all(
    [
      tx.ledgerPurchaseItem.findMany({
        where: { dailyLedgerId, productId: { in: productIds } },
        select: {
          id: true,
          lotOriginKey: true,
          productId: true,
          unitPrice: true,
          quantity: true,
        },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      }),
      tx.ledgerLossItem.findMany({
        where: { dailyLedgerId, productId: { in: productIds } },
        select: {
          id: true,
          productId: true,
          quantity: true,
          recoveredAmount: true,
        },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      }),
      carryoverLedgerIds.length === 0
        ? Promise.resolve([])
        : tx.ledgerInventoryFifoLot.findMany({
            where: {
              dailyLedgerId: { in: carryoverLedgerIds },
              productId: { in: productIds },
              remainingQuantity: { gt: 0 },
            },
            select: {
              dailyLedgerId: true,
              productId: true,
              lotOriginKey: true,
              sourceType: true,
              sourcePurchaseItemId: true,
              sourceConversionAllocationId: true,
              sourceBusinessDate: true,
              unitPrice: true,
              remainingQuantity: true,
              remainingAmount: true,
            },
            orderBy: [{ dailyLedgerId: "asc" }, { sortOrder: "asc" }],
          }),
      loadInventoryConversionInputs(tx, dailyLedgerId),
    ],
  );
  const purchasesByProductId = groupByProductId(
    purchases.flatMap((purchase) =>
      purchase.productId
        ? [
            {
              ...purchase,
              productId: purchase.productId,
              quantity: decimalToNumber(purchase.quantity),
            },
          ]
        : [],
    ),
  );
  const lossesByProductId = groupByProductId(
    losses.map((loss) => ({
      ...loss,
      quantity: decimalToNumber(loss.quantity),
    })),
  );
  const previousLotsByProductId = groupByProductId(
    previousLots.map((lot) => ({
      productId: lot.productId,
      lotOriginKey: lot.lotOriginKey,
      sourceType: lot.sourceType,
      sourceLedgerId: lot.dailyLedgerId,
      sourcePurchaseItemId: lot.sourcePurchaseItemId,
      sourceConversionAllocationId: lot.sourceConversionAllocationId,
      sourceBusinessDate: lot.sourceBusinessDate,
      unitPrice: lot.unitPrice,
      remainingQuantity: decimalToNumber(lot.remainingQuantity),
      remainingAmount: lot.remainingAmount,
    })),
  );
  const invalidProductIds: string[] = [];
  const snapshotsByProductId = new Map<string, LedgerInventoryFifoSnapshot>();

  for (const item of items) {
    const productPurchases = purchasesByProductId.get(item.productId) ?? [];
    const purchasedQuantity = sumQuantity(productPurchases);
    const conversionIns =
      conversionInputs.incomingByProductId.get(item.productId) ?? [];
    const conversionOuts =
      conversionInputs.outgoingByProductId.get(item.productId) ?? [];
    const conversionInQuantity = sumQuantity(conversionIns);
    const conversionOutQuantity = sumQuantity(conversionOuts);
    const systemQuantity = calculateSystemInventoryQuantity({
      previousQuantity: item.previousQuantity,
      purchasedQuantity,
      lossQuantity: sumQuantity(lossesByProductId.get(item.productId) ?? []),
      conversionInQuantity,
      conversionOutQuantity,
    });
    const closingQuantity =
      item.currentQuantity ??
      item.quantity ??
      systemQuantity ??
      item.previousQuantity;

    try {
      const fifo = calculateFifoLotSnapshots({
        previousLots: previousLotsByProductId.get(item.productId) ?? [],
        legacyOpening: {
          lotOriginKey: `legacy:${item.carryoverLedgerId ?? dailyLedgerId}:${item.productId}`,
          unitPrice: item.unitPrice,
          quantity: item.previousQuantity,
        },
        purchases: productPurchases.map((purchase) => ({
          id: purchase.id,
          lotOriginKey: purchase.lotOriginKey,
          unitPrice: purchase.unitPrice,
          quantity: purchase.quantity,
        })),
        losses: (lossesByProductId.get(item.productId) ?? []).map((loss) => ({
          id: loss.id,
          quantity: loss.quantity,
        })),
        conversionIns,
        conversionOuts,
        closingQuantity,
        businessDate,
      });
      snapshotsByProductId.set(item.productId, {
        purchasedQuantity,
        conversionInQuantity,
        conversionOutQuantity,
        lossItems: (lossesByProductId.get(item.productId) ?? []).map(
          (loss) => ({
            id: loss.id,
            recoveredAmount: loss.recoveredAmount,
          }),
        ),
        fifo,
      });
    } catch (error) {
      if (
        error instanceof Error &&
        error.message === "FIFO_AMOUNT_UNAVAILABLE"
      ) {
        invalidProductIds.push(item.productId);
        continue;
      }

      throw error;
    }
  }

  return { invalidProductIds, snapshotsByProductId };
}

export async function refreshLedgerInventoryFifoLots(
  tx: Prisma.TransactionClient,
  dailyLedgerId: string,
  preflightSnapshotsByProductId?: ReadonlyMap<
    string,
    LedgerInventoryFifoSnapshot
  >,
) {
  // WO-G(2026-06-22): lot의 영업 기준일은 현재 장부의 closingDate를 사용한다.
  const currentLedger = preflightSnapshotsByProductId
    ? null
    : await tx.dailyLedger.findUnique({
        where: { id: dailyLedgerId },
        select: { storeId: true, closingDate: true },
      });
  const businessDate = currentLedger?.closingDate ?? null;

  const items = await tx.ledgerInventoryItem.findMany({
    where: { dailyLedgerId },
    select: {
      id: true,
      productId: true,
      unitPrice: true,
      previousQuantity: true,
      currentQuantity: true,
      quantity: true,
      carryoverLedgerId: true,
    },
    orderBy: [{ productName: "asc" }, { productId: "asc" }],
  });

  await Promise.all([
    tx.ledgerLossLotAllocation.deleteMany({ where: { dailyLedgerId } }),
    tx.ledgerInventoryFifoLot.deleteMany({ where: { dailyLedgerId } }),
  ]);

  if (items.length === 0) {
    return;
  }

  const itemInputs = items.map((item) => ({
    ...item,
    previousQuantity: decimalToNumber(item.previousQuantity),
    currentQuantity:
      item.currentQuantity === null
        ? null
        : decimalToNumber(item.currentQuantity),
    quantity: item.quantity === null ? null : decimalToNumber(item.quantity),
  }));
  const productIds = itemInputs.map((item) => item.productId);
  const carryoverLedgerIds = [
    ...new Set(
      itemInputs
        .map((item) => item.carryoverLedgerId)
        .filter((id): id is string => Boolean(id)),
    ),
  ];
  const [purchases, losses, previousLots, conversionInputs] =
    preflightSnapshotsByProductId
      ? ([
          [],
          [],
          [],
          {
            incomingByProductId: new Map<string, FifoConversionInLotInput[]>(),
            outgoingByProductId: new Map<string, FifoConversionOutInput[]>(),
          },
        ] as const)
      : await Promise.all([
          tx.ledgerPurchaseItem.findMany({
            where: { dailyLedgerId, productId: { in: productIds } },
            select: {
              id: true,
              lotOriginKey: true,
              productId: true,
              unitPrice: true,
              quantity: true,
            },
            orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          }),
          tx.ledgerLossItem.findMany({
            where: { dailyLedgerId, productId: { in: productIds } },
            select: {
              id: true,
              productId: true,
              quantity: true,
              recoveredAmount: true,
            },
            orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          }),
          carryoverLedgerIds.length === 0
            ? Promise.resolve([])
            : tx.ledgerInventoryFifoLot.findMany({
                where: {
                  dailyLedgerId: { in: carryoverLedgerIds },
                  productId: { in: productIds },
                  remainingQuantity: { gt: 0 },
                },
                select: {
                  dailyLedgerId: true,
                  productId: true,
                  lotOriginKey: true,
                  sourceType: true,
                  sourcePurchaseItemId: true,
                  sourceConversionAllocationId: true,
                  sourceBusinessDate: true,
                  unitPrice: true,
                  remainingQuantity: true,
                  remainingAmount: true,
                  sortOrder: true,
                },
                orderBy: [{ dailyLedgerId: "asc" }, { sortOrder: "asc" }],
              }),
          loadInventoryConversionInputs(tx, dailyLedgerId),
        ]);

  const purchasesByProductId = groupByProductId(
    purchases.flatMap((purchase) =>
      purchase.productId
        ? [
            {
              ...purchase,
              productId: purchase.productId,
              quantity: decimalToNumber(purchase.quantity),
            },
          ]
        : [],
    ),
  );
  const lossesByProductId = groupByProductId(
    losses.map((loss) => ({
      ...loss,
      quantity: decimalToNumber(loss.quantity),
    })),
  );
  const previousLotsByProductId = groupByProductId(
    previousLots.map((lot) => ({
      productId: lot.productId,
      lotOriginKey: lot.lotOriginKey,
      sourceType: lot.sourceType,
      sourceLedgerId: lot.dailyLedgerId,
      sourcePurchaseItemId: lot.sourcePurchaseItemId,
      sourceConversionAllocationId: lot.sourceConversionAllocationId,
      sourceBusinessDate: lot.sourceBusinessDate,
      unitPrice: lot.unitPrice,
      remainingQuantity: decimalToNumber(lot.remainingQuantity),
      remainingAmount: lot.remainingAmount,
    })),
  );
  const rowsToCreate: Array<Prisma.LedgerInventoryFifoLotCreateManyInput> = [];
  const lossAllocationsToCreate: Array<
    FifoLossLotAllocation & { productId: string }
  > = [];
  const lossItemsForAmount = new Map<
    string,
    { recoveredAmount: number; productId: string }
  >();
  // 품목별 update를 개별 호출하면 DB 왕복이 품목 수만큼 늘어난다. Prisma는 인터랙티브
  // 트랜잭션 안의 동시 요청을 한 왕복으로 묶어주지 않으므로 Promise.all도 소용없다
  // (프로덕션 Neon 측정: 41행 순차 9.1s / Promise.all 8.3s / 단일 statement 0.8s).
  // 저장 트랜잭션이 30s 타임아웃(P2028)을 넘기는 주원인이었다. 루프는 계산만 하고
  // 아래에서 벌크 UPDATE 한 번으로 보낸다.
  const itemUpdates: Array<{
    id: string;
    purchasedQuantity: number;
    conversionInQuantity: number;
    conversionOutQuantity: number;
    inventoryAmount: number;
  }> = [];

  for (const item of itemInputs) {
    const preflightSnapshot = preflightSnapshotsByProductId?.get(
      item.productId,
    );

    if (preflightSnapshotsByProductId && !preflightSnapshot) {
      throw new Error("FIFO_AMOUNT_UNAVAILABLE");
    }

    const productPurchases = purchasesByProductId.get(item.productId) ?? [];
    const purchasedQuantity =
      preflightSnapshot?.purchasedQuantity ?? sumQuantity(productPurchases);
    const conversionIns =
      conversionInputs.incomingByProductId.get(item.productId) ?? [];
    const conversionOuts =
      conversionInputs.outgoingByProductId.get(item.productId) ?? [];
    const conversionInQuantity =
      preflightSnapshot?.conversionInQuantity ?? sumQuantity(conversionIns);
    const conversionOutQuantity =
      preflightSnapshot?.conversionOutQuantity ?? sumQuantity(conversionOuts);
    const lossQuantity = sumQuantity(
      lossesByProductId.get(item.productId) ?? [],
    );
    const systemQuantity = calculateSystemInventoryQuantity({
      previousQuantity: item.previousQuantity,
      purchasedQuantity,
      lossQuantity,
      conversionInQuantity,
      conversionOutQuantity,
    });
    const closingQuantity =
      item.currentQuantity ??
      item.quantity ??
      systemQuantity ??
      item.previousQuantity;
    const fifo =
      preflightSnapshot?.fifo ??
      calculateFifoLotSnapshots({
        previousLots: previousLotsByProductId.get(item.productId) ?? [],
        legacyOpening: {
          lotOriginKey: `legacy:${item.carryoverLedgerId ?? dailyLedgerId}:${item.productId}`,
          unitPrice: item.unitPrice,
          quantity: item.previousQuantity,
        },
        purchases: productPurchases.map((purchase) => ({
          id: purchase.id,
          lotOriginKey: purchase.lotOriginKey,
          unitPrice: purchase.unitPrice,
          quantity: purchase.quantity,
        })),
        losses: (lossesByProductId.get(item.productId) ?? []).map((loss) => ({
          id: loss.id,
          quantity: loss.quantity,
        })),
        conversionIns,
        conversionOuts,
        closingQuantity,
        businessDate,
      });

    itemUpdates.push({
      id: item.id,
      purchasedQuantity,
      conversionInQuantity,
      conversionOutQuantity,
      inventoryAmount: fifo.remainingAmount,
    });

    rowsToCreate.push(
      ...fifo.lots.map((lot) => ({
        lotOriginKey: lot.lotOriginKey,
        dailyLedgerId,
        ledgerInventoryItemId: item.id,
        productId: item.productId,
        sourceType: lot.sourceType,
        sourceLedgerId: lot.sourceLedgerId,
        sourcePurchaseItemId: lot.sourcePurchaseItemId,
        sourceConversionAllocationId: lot.sourceConversionAllocationId,
        sourceBusinessDate: lot.sourceBusinessDate,
        unitPrice: lot.unitPrice,
        originalQuantity: lot.originalQuantity,
        consumedQuantity: lot.consumedQuantity,
        lossQuantity: lot.lossQuantity,
        soldQuantity: lot.soldQuantity,
        conversionOutQuantity: lot.conversionOutQuantity,
        remainingQuantity: lot.remainingQuantity,
        originalAmount: lot.originalAmount,
        consumedAmount: lot.consumedAmount,
        lossAmount: lot.lossAmount,
        soldAmount: lot.soldAmount,
        conversionOutAmount: lot.conversionOutAmount,
        remainingAmount: lot.remainingAmount,
        sortOrder: lot.sortOrder,
      })),
    );

    lossAllocationsToCreate.push(
      ...(fifo.lossAllocations ?? []).map((allocation) => ({
        ...allocation,
        productId: item.productId,
      })),
    );
    const productLossItems = preflightSnapshot
      ? (preflightSnapshot.lossItems ?? [])
      : (lossesByProductId.get(item.productId) ?? []).map((loss) => ({
          id: loss.id,
          recoveredAmount: loss.recoveredAmount,
        }));
    for (const lossItem of productLossItems) {
      lossItemsForAmount.set(lossItem.id, {
        recoveredAmount: lossItem.recoveredAmount,
        productId: item.productId,
      });
    }
  }

  if (itemUpdates.length > 0) {
    // 자리표시자는 배열 길이로만 만들고 값은 전부 바인딩 파라미터다(입력값이 SQL에
    // 섞이지 않는다). purchasedQuantity는 Decimal(12,2)이므로 부동소수 왕복을 피해
    // 문자열로 넘겨 numeric으로 캐스팅한다. raw는 @updatedAt을 트리거하지 않아
    // Prisma update와 같게 updatedAt을 직접 갱신한다.
    const rowValues = itemUpdates
      .map((_, index) => {
        const base = index * 5;

        return `($${base + 1}, $${base + 2}::numeric, $${base + 3}::numeric, $${base + 4}::numeric, $${base + 5}::int)`;
      })
      .join(", ");

    await tx.$executeRawUnsafe(
      `UPDATE "LedgerInventoryItem" AS item
          SET "purchasedQuantity" = source."purchasedQuantity",
              "conversionInQuantity" = source."conversionInQuantity",
              "conversionOutQuantity" = source."conversionOutQuantity",
              "inventoryAmount" = source."inventoryAmount",
              "updatedAt" = now()
         FROM (VALUES ${rowValues})
           AS source(id, "purchasedQuantity", "conversionInQuantity", "conversionOutQuantity", "inventoryAmount")
        WHERE item.id = source.id`,
      ...itemUpdates.flatMap((update) => [
        update.id,
        String(update.purchasedQuantity),
        String(update.conversionInQuantity),
        String(update.conversionOutQuantity),
        update.inventoryAmount,
      ]),
    );
  }

  if (rowsToCreate.length > 0) {
    await tx.ledgerInventoryFifoLot.createMany({
      data: rowsToCreate,
    });
  }

  if (lossAllocationsToCreate.length > 0) {
    const ledgerForPrices =
      currentLedger ??
      (await tx.dailyLedger.findUniqueOrThrow({
        where: { id: dailyLedgerId },
        select: { storeId: true, closingDate: true },
      }));
    const resolvedPrices = await loadResolvedLotSalesPricesInTx(tx, {
      dailyLedgerId,
      storeId: ledgerForPrices.storeId,
      businessDate: ledgerForPrices.closingDate,
      lots: lossAllocationsToCreate.map((allocation) => ({
        productId: allocation.productId,
        lotOriginKey: allocation.lotOriginKey,
      })),
    });
    const persistedAllocations = lossAllocationsToCreate.map((allocation) => {
      const resolved = resolvedPrices.get(
        lotSalesPriceKey(allocation.productId, allocation.lotOriginKey),
      );
      const plannedUnitPrice = resolved?.plannedUnitPrice ?? 0;

      return {
        dailyLedgerId,
        ledgerLossItemId: allocation.ledgerLossItemId,
        productId: allocation.productId,
        lotOriginKey: allocation.lotOriginKey,
        quantity: allocation.quantity,
        unitCost: allocation.unitCost,
        plannedUnitPrice,
        costAmount: allocation.costAmount,
        grossLossAmount: amount(allocation.quantity, plannedUnitPrice),
        hasPlannedPrice: resolved?.plannedUnitPrice != null,
      };
    });

    await tx.ledgerLossLotAllocation.createMany({
      data: persistedAllocations.map(({ hasPlannedPrice, ...allocation }) => {
        void hasPlannedPrice;
        return allocation;
      }),
    });

    const allocationsByLossId = new Map<string, typeof persistedAllocations>();
    for (const allocation of persistedAllocations) {
      const rows = allocationsByLossId.get(allocation.ledgerLossItemId) ?? [];
      rows.push(allocation);
      allocationsByLossId.set(allocation.ledgerLossItemId, rows);
    }

    await Promise.all(
      [...lossItemsForAmount.entries()].map(([lossItemId, lossItem]) => {
        const allocations = allocationsByLossId.get(lossItemId) ?? [];
        const grossLossAmount = allocations.reduce(
          (sum, allocation) => sum + allocation.grossLossAmount,
          0,
        );
        const allocatedQuantity = allocations.reduce(
          (sum, allocation) => sum + allocation.quantity,
          0,
        );
        const usedPlannedPrice =
          allocations.length > 0 &&
          allocations.every((allocation) => allocation.hasPlannedPrice);

        return tx.ledgerLossItem.update({
          where: { id: lossItemId },
          data: {
            unitPrice:
              allocatedQuantity > 0
                ? Math.round(grossLossAmount / allocatedQuantity)
                : 0,
            amount: Math.max(0, grossLossAmount - lossItem.recoveredAmount),
            usedPlannedPrice,
          },
        });
      }),
    );
  }
}
