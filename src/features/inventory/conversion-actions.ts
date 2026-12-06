"use server";

import { z } from "zod";

import type { DailyLedgerStatus, Prisma } from "../../../generated/prisma";
import { actionError, actionOk, type ActionResult } from "~/lib/action-result";
import { decimalToNumber } from "~/lib/decimal";
import { roundToTwoDecimals } from "~/lib/validation";
import {
  assertStoreManagerClosingDateIsToday,
  getKstLedgerDateParam,
} from "~/features/ledger/date";
import {
  editableLedgerStatuses,
  getEditableLedgerStatusesForActor,
} from "~/features/ledger/status-policy";
import {
  ledgerInventoryConversionCancelSchema,
  ledgerInventoryConversionSchema,
  ledgerInventoryStoreAccessSchema,
  toFieldErrors,
  type LedgerInventoryConversionCancelInput,
  type LedgerInventoryConversionInput,
} from "~/features/inventory/schemas";
import {
  getInventoryStepDataByLedgerIdInTx,
  toStoreManagerInventoryStepDataInTx,
} from "~/features/inventory/queries";
import { applyInventoryFormDisplayPolicy } from "~/features/inventory/inventory-zero-stock-display";
import {
  calculateInventoryTransferCostAmount,
  refreshLedgerInventoryFifoLots,
} from "~/features/inventory/fifo-lots";
import { reconcileLedgerInventoryAdjustments } from "~/features/inventory/adjustment-reconciliation";
import { getFrozenConversionAvailableQuantity } from "~/features/inventory/conversion-availability";
import { toInventoryFlowActionError } from "~/features/inventory/inventory-flow-error";
import { toFrozenConversionProductName } from "~/features/inventory/conversion-product";
import { calculateInventoryAmount } from "~/server/calculations/inventory";
import type {
  InventoryStepData,
  StoreManagerInventoryStepData,
} from "~/features/inventory/types";
import { withLedgerEditContext, writeAuditLog } from "~/server/audit";
import { supersedeCorrectionRecordsInTx } from "~/features/corrections/queries";
import {
  requireHeadquartersStoreScope,
  requireLedgerHqEditContext,
  requireStoreManagerLedgerEditAccess,
} from "~/server/authz";
import { db } from "~/server/db";
import {
  revalidateDashboardAndReports,
  revalidateLedgerDetailPath,
  revalidateMasterDataPaths,
  revalidateStoreEntryPaths,
} from "~/server/revalidation";

const hqReasonSchema = z
  .string()
  .transform((value) => value.trim())
  .pipe(
    z
      .string()
      .min(1, "본사 수정 사유를 입력해 주세요.")
      .max(500, "본사 수정 사유는 500자 이하여야 합니다."),
  );

type ConversionActor = {
  userId: string;
  auditAction: string;
  reason: string | null;
};

function parseConversionInput(input: unknown) {
  const parsed = ledgerInventoryConversionSchema.safeParse(input);

  return parsed.success
    ? actionOk(parsed.data)
    : actionError<LedgerInventoryConversionInput>(
        "VALIDATION_ERROR",
        "전환할 품목과 수량을 확인해 주세요.",
        toFieldErrors(parsed.error),
      );
}

function conversionError<T>(message: string, field?: string): ActionResult<T> {
  return actionError(
    "VALIDATION_ERROR",
    message,
    field ? { [field]: [message] } : undefined,
  );
}

function conversionFailure<T>(
  label: string,
  error: unknown,
  message: string,
): ActionResult<T> {
  console.error(`[${label}] failed`, error);
  return (
    toInventoryFlowActionError(error) ??
    actionError("LEDGER_SAVE_FAILED", message)
  );
}

function parseHqReason(input: unknown) {
  return hqReasonSchema.safeParse(
    typeof input === "object" && input !== null && "reason" in input
      ? input.reason
      : undefined,
  );
}

function revalidateConversionPaths(ledgerId: string) {
  revalidateStoreEntryPaths(["root", "inventory"]);
  revalidateLedgerDetailPath(ledgerId);
  revalidateDashboardAndReports();
  revalidateMasterDataPaths("products");
}

async function ensureConversionSourceItem(
  tx: Prisma.TransactionClient,
  ledgerId: string,
  input: LedgerInventoryConversionInput,
  actorId: string,
): Promise<ActionResult<true>> {
  const existing = await tx.ledgerInventoryItem.findUnique({
    where: {
      dailyLedgerId_productId: {
        dailyLedgerId: ledgerId,
        productId: input.sourceProductId,
      },
    },
    select: { id: true },
  });

  if (existing) {
    return actionOk(true);
  }

  const stepData = await getInventoryStepDataByLedgerIdInTx(tx, ledgerId);
  const seed = stepData?.items.find(
    (item) => item.productId === input.sourceProductId,
  );

  if (seed?.productCategory !== "생물") {
    return conversionError(
      "생물 재고 품목을 확인해 주세요.",
      "sourceProductId",
    );
  }

  const available = getFrozenConversionAvailableQuantity(seed);

  if (available < input.quantity) {
    return conversionError(
      `전환 수량은 현재 재고 ${available}개를 넘을 수 없습니다.`,
      "quantity",
    );
  }

  await tx.ledgerInventoryItem.create({
    data: {
      dailyLedgerId: ledgerId,
      productId: seed.productId,
      productName: seed.productName,
      productCategory: seed.productCategory,
      productSpec: seed.productSpec,
      unitPrice: seed.unitPrice,
      previousQuantity: seed.previousQuantity,
      purchasedQuantity: seed.purchasedQuantity,
      conversionInQuantity: seed.conversionInQuantity,
      conversionOutQuantity: seed.conversionOutQuantity,
      currentQuantity: available,
      quantity: available,
      inventoryAmount: calculateInventoryAmount(available, seed.unitPrice),
      isModified: true,
      carryoverSource: seed.carryoverSource,
      carryoverStatus: seed.carryoverStatus,
      carryoverLedgerId: seed.carryoverLedgerId,
      createdById: actorId,
      updatedById: actorId,
    },
  });
  await refreshLedgerInventoryFifoLots(tx, ledgerId);

  return actionOk(true);
}

async function convertInventoryInTx(
  tx: Prisma.TransactionClient,
  input: LedgerInventoryConversionInput,
  actor: ConversionActor,
): Promise<ActionResult<InventoryStepData>> {
  const ledger = await tx.dailyLedger.findUnique({
    where: { id: input.ledgerId },
    select: {
      id: true,
      storeId: true,
      closingDate: true,
      status: true,
      version: true,
    },
  });

  if (ledger?.storeId !== input.storeId) {
    return actionError("LEDGER_NOT_FOUND", "장부를 찾을 수 없습니다.");
  }

  if (getKstLedgerDateParam(ledger.closingDate) !== input.closingDate) {
    return conversionError("장부 영업일을 확인해 주세요.", "closingDate");
  }

  if (
    ledger.version !== input.version ||
    !editableLedgerStatuses.includes(
      ledger.status as (typeof editableLedgerStatuses)[number],
    )
  ) {
    return actionError(
      "LEDGER_CONFLICT",
      "다른 변경이 먼저 저장되었습니다. 새로고침 후 다시 시도해 주세요.",
    );
  }

  const ensured = await ensureConversionSourceItem(
    tx,
    ledger.id,
    input,
    actor.userId,
  );

  if (!ensured.ok) {
    return ensured;
  }

  const [sourceItem, sourceLots] = await Promise.all([
    tx.ledgerInventoryItem.findUnique({
      where: {
        dailyLedgerId_productId: {
          dailyLedgerId: ledger.id,
          productId: input.sourceProductId,
        },
      },
    }),
    tx.ledgerInventoryFifoLot.findMany({
      where: {
        dailyLedgerId: ledger.id,
        productId: input.sourceProductId,
        remainingQuantity: { gt: 0 },
      },
      select: {
        lotOriginKey: true,
        sourceBusinessDate: true,
        unitPrice: true,
        remainingQuantity: true,
        remainingAmount: true,
        sortOrder: true,
      },
      orderBy: { sortOrder: "asc" },
    }),
  ]);

  if (sourceItem?.productCategory !== "생물") {
    return conversionError(
      "생물 재고 품목을 확인해 주세요.",
      "sourceProductId",
    );
  }

  const sourceBefore = decimalToNumber(
    sourceItem.currentQuantity ?? sourceItem.quantity ?? 0,
  );
  const sourceAfter = roundToTwoDecimals(sourceBefore - input.quantity);

  if (sourceAfter < 0) {
    return conversionError(
      `전환 수량은 현재 재고 ${sourceBefore}개를 넘을 수 없습니다.`,
      "quantity",
    );
  }

  let remainingToAllocate = input.quantity;
  const allocations: Array<{
    sourceLotOriginKey: string;
    sourceBusinessDate: Date | null;
    unitCost: number;
    quantity: number;
    costAmount: number;
    sortOrder: number;
  }> = [];

  for (const lot of sourceLots) {
    if (remainingToAllocate <= 0) break;

    const quantity = roundToTwoDecimals(
      Math.min(decimalToNumber(lot.remainingQuantity), remainingToAllocate),
    );
    const costAmount = calculateInventoryTransferCostAmount({
      quantity,
      availableQuantity: decimalToNumber(lot.remainingQuantity),
      availableAmount: lot.remainingAmount,
    });

    if (quantity <= 0 || costAmount === null) continue;

    allocations.push({
      sourceLotOriginKey: lot.lotOriginKey,
      sourceBusinessDate: lot.sourceBusinessDate,
      unitCost: lot.unitPrice,
      quantity,
      costAmount,
      sortOrder: allocations.length,
    });
    remainingToAllocate = roundToTwoDecimals(remainingToAllocate - quantity);
  }

  if (remainingToAllocate > 0 || allocations.length === 0) {
    return conversionError(
      "저장된 재고 흐름이 부족합니다. 재고를 먼저 저장한 뒤 다시 시도해 주세요.",
      "quantity",
    );
  }

  const totalCost = allocations.reduce(
    (sum, allocation) => sum + allocation.costAmount,
    0,
  );
  const updated = await tx.dailyLedger.updateMany({
    where: {
      id: ledger.id,
      version: input.version,
      status: { in: [...editableLedgerStatuses] },
    },
    data: { updatedById: actor.userId, version: { increment: 1 } },
  });

  if (updated.count !== 1) {
    return actionError(
      "LEDGER_CONFLICT",
      "다른 변경이 먼저 저장되었습니다. 새로고침 후 다시 시도해 주세요.",
    );
  }

  const targetIdentity = {
    name: toFrozenConversionProductName(sourceItem.productName),
    category: "냉동",
    spec: sourceItem.productSpec,
  };
  const targetWhere = { name_category_spec: targetIdentity };
  const createdTargetProduct = await tx.product.createMany({
    data: {
      ...targetIdentity,
      defaultUnitPrice: null,
      isActive: true,
      updatedById: actor.userId,
    },
    skipDuplicates: true,
  });
  const targetProduct = await tx.product.findUniqueOrThrow({
    where: targetWhere,
    select: {
      id: true,
      name: true,
      category: true,
      spec: true,
      defaultUnitPrice: true,
      isActive: true,
    },
  });

  if (createdTargetProduct.count === 1) {
    await writeAuditLog(tx, {
      action: "product.created",
      targetType: "Product",
      targetId: targetProduct.id,
      actorId: actor.userId,
      before: null,
      after: {
        name: targetProduct.name,
        category: targetProduct.category,
        spec: targetProduct.spec,
        defaultUnitPrice: targetProduct.defaultUnitPrice,
        isActive: targetProduct.isActive,
      },
      reason: "생물 재고 냉동 전환 자동 품목 생성",
    });
  }

  const targetItem = await tx.ledgerInventoryItem.findUnique({
    where: {
      dailyLedgerId_productId: {
        dailyLedgerId: ledger.id,
        productId: targetProduct.id,
      },
    },
  });
  const targetBefore = targetItem
    ? decimalToNumber(targetItem.currentQuantity ?? targetItem.quantity ?? 0)
    : 0;
  const targetAfter = roundToTwoDecimals(targetBefore + input.quantity);
  const targetUnitPrice = Math.round(totalCost / input.quantity);

  await tx.ledgerInventoryItem.update({
    where: { id: sourceItem.id },
    data: {
      currentQuantity: sourceAfter,
      quantity: sourceAfter,
      isModified: true,
      updatedById: actor.userId,
    },
  });

  if (targetItem) {
    await tx.ledgerInventoryItem.update({
      where: { id: targetItem.id },
      data: {
        currentQuantity: targetAfter,
        quantity: targetAfter,
        isModified: true,
        updatedById: actor.userId,
      },
    });
  } else {
    await tx.ledgerInventoryItem.create({
      data: {
        dailyLedgerId: ledger.id,
        productId: targetProduct.id,
        productName: targetProduct.name,
        productCategory: targetProduct.category,
        productSpec: targetProduct.spec,
        unitPrice: targetUnitPrice,
        previousQuantity: 0,
        currentQuantity: targetAfter,
        quantity: targetAfter,
        inventoryAmount: totalCost,
        isModified: true,
        carryoverSource: "CONVERSION",
        carryoverStatus: "CARRYOVER_EMPTY",
        createdById: actor.userId,
        updatedById: actor.userId,
      },
    });
  }

  const conversion = await tx.ledgerInventoryConversion.create({
    data: {
      dailyLedgerId: ledger.id,
      sourceProductId: sourceItem.productId,
      targetProductId: targetProduct.id,
      quantity: input.quantity,
      sourceQuantityBefore: sourceBefore,
      sourceQuantityAfter: sourceAfter,
      targetQuantityBefore: targetBefore,
      targetQuantityAfter: targetAfter,
      createdById: actor.userId,
      allocations: { create: allocations },
    },
  });

  await refreshLedgerInventoryFifoLots(tx, ledger.id);
  await reconcileLedgerInventoryAdjustments(tx, ledger.id, actor.userId);

  const after = await getInventoryStepDataByLedgerIdInTx(tx, ledger.id);

  if (!after) {
    return actionError("LEDGER_NOT_FOUND", "장부를 찾을 수 없습니다.");
  }

  await writeAuditLog(tx, {
    action: actor.auditAction,
    targetType: "LedgerInventoryConversion",
    targetId: conversion.id,
    actorId: actor.userId,
    before: {
      sourceProductId: sourceItem.productId,
      sourceQuantity: sourceBefore,
      targetProductId: targetProduct.id,
      targetQuantity: targetBefore,
    },
    after: {
      quantity: input.quantity,
      sourceQuantity: sourceAfter,
      targetQuantity: targetAfter,
      transferredCostAmount: totalCost,
    },
    reason: actor.reason,
  });

  return actionOk(after);
}

export async function convertLedgerInventoryToFrozen(
  input: unknown,
): Promise<ActionResult<StoreManagerInventoryStepData>> {
  const access = ledgerInventoryStoreAccessSchema.safeParse(input);

  if (!access.success) {
    return actionError(
      "VALIDATION_ERROR",
      "지점을 확인해 주세요.",
      toFieldErrors(access.error),
    );
  }

  const actor = await requireStoreManagerLedgerEditAccess(access.data.storeId);
  const parsed = parseConversionInput(input);

  if (!parsed.ok) return parsed;

  const dateGuard = assertStoreManagerClosingDateIsToday(
    parsed.data.closingDate,
  );

  if (!dateGuard.ok) {
    return actionError(dateGuard.code, dateGuard.message);
  }

  try {
    const result = await db.$transaction(
      (tx) =>
        convertInventoryInTx(tx, parsed.data, {
          userId: actor.user.id,
          auditAction: "ledger.inventory.converted",
          reason: null,
        }),
      { timeout: 60_000 },
    );

    if (!result.ok) return result;

    const data = await db.$transaction((tx) =>
      toStoreManagerInventoryStepDataInTx(
        tx,
        applyInventoryFormDisplayPolicy(result.data),
      ),
    );
    revalidateConversionPaths(parsed.data.ledgerId);
    return actionOk(data);
  } catch (error: unknown) {
    return conversionFailure(
      "inventory.conversion",
      error,
      "냉동 전환에 실패했습니다. 다시 시도해 주세요.",
    );
  }
}

export async function convertHqLedgerInventoryToFrozen(
  input: unknown,
): Promise<ActionResult<InventoryStepData>> {
  const parsed = parseConversionInput(input);
  const reason = parseHqReason(input);

  if (!parsed.ok) return parsed;
  if (!reason.success) {
    return actionError("VALIDATION_ERROR", "본사 수정 사유를 입력해 주세요.", {
      reason: reason.error.issues.map((issue) => issue.message),
    });
  }

  const actor = await requireLedgerHqEditContext();
  await requireHeadquartersStoreScope(parsed.data.storeId);

  try {
    const result = await db.$transaction(
      (tx) =>
        convertInventoryInTx(tx, parsed.data, {
          userId: actor.user.id,
          auditAction: "ledger.hq.inventory.converted",
          reason: reason.data,
        }),
      { timeout: 60_000 },
    );

    if (result.ok) revalidateConversionPaths(parsed.data.ledgerId);
    return result;
  } catch (error: unknown) {
    return conversionFailure(
      "inventory.hq.conversion",
      error,
      "냉동 전환에 실패했습니다. 다시 시도해 주세요.",
    );
  }
}

const conversionCancelFailedMessage =
  "냉동 전환 취소에 실패했습니다. 다시 시도해 주세요.";

// 전환을 기록 그대로 되돌린다: 원천 생물 재고에 전환 수량을 더하고 활냉 재고에서
// 뺀 뒤, 전환·배분과 전환 lot 판매가를 지우고 FIFO를 다시 계산한다. 전환 후 활냉
// 재고를 이미 줄였다면 음수가 되므로 막고 먼저 고치게 한다.
async function cancelInventoryConversionInTx(
  tx: Prisma.TransactionClient,
  input: LedgerInventoryConversionCancelInput,
  actor: ConversionActor,
  editableStatuses: readonly DailyLedgerStatus[],
): Promise<ActionResult<InventoryStepData>> {
  const ledger = await tx.dailyLedger.findUnique({
    where: { id: input.ledgerId },
    select: {
      id: true,
      storeId: true,
      closingDate: true,
      status: true,
      version: true,
    },
  });

  if (ledger?.storeId !== input.storeId) {
    return actionError("LEDGER_NOT_FOUND", "장부를 찾을 수 없습니다.");
  }

  if (getKstLedgerDateParam(ledger.closingDate) !== input.closingDate) {
    return conversionError("장부 영업일을 확인해 주세요.", "closingDate");
  }

  if (
    ledger.version !== input.version ||
    !editableStatuses.includes(ledger.status)
  ) {
    return actionError(
      "LEDGER_CONFLICT",
      "다른 변경이 먼저 저장되었습니다. 새로고침 후 다시 시도해 주세요.",
    );
  }

  const conversions = await tx.ledgerInventoryConversion.findMany({
    where: { dailyLedgerId: ledger.id, sourceProductId: input.sourceProductId },
    select: {
      id: true,
      targetProductId: true,
      quantity: true,
      allocations: { select: { id: true } },
    },
  });

  if (conversions.length === 0) {
    return conversionError("취소할 냉동 전환이 없습니다.", "sourceProductId");
  }

  // 활냉 품목 손실은 전환 입고분에서 나간 것이라 전환만 지우면 근거 없는 손실이 남는다.
  const targetLoss = await tx.ledgerLossItem.findFirst({
    where: {
      dailyLedgerId: ledger.id,
      productId: {
        in: conversions.map((conversion) => conversion.targetProductId),
      },
    },
    select: { productName: true },
  });

  if (targetLoss) {
    return conversionError(
      `${targetLoss.productName} 손실이 있어 전환을 되돌릴 수 없습니다. 손실을 먼저 지워 저장해 주세요.`,
      "sourceProductId",
    );
  }

  const deltaByProductId = new Map<string, number>();
  const addDelta = (productId: string, delta: number) =>
    deltaByProductId.set(
      productId,
      roundToTwoDecimals((deltaByProductId.get(productId) ?? 0) + delta),
    );

  for (const conversion of conversions) {
    const quantity = decimalToNumber(conversion.quantity);
    addDelta(input.sourceProductId, quantity);
    addDelta(conversion.targetProductId, -quantity);
  }

  const items = await tx.ledgerInventoryItem.findMany({
    where: {
      dailyLedgerId: ledger.id,
      productId: { in: [...deltaByProductId.keys()] },
    },
  });
  const restored = items.map((item) => {
    const before = decimalToNumber(item.currentQuantity ?? item.quantity ?? 0);

    return {
      item,
      before,
      after: roundToTwoDecimals(
        before + (deltaByProductId.get(item.productId) ?? 0),
      ),
    };
  });
  const short = restored.find((entry) => entry.after < 0);

  if (short) {
    return conversionError(
      `${short.item.productName} 재고가 ${short.before}개라 전환을 되돌릴 수 없습니다. ${short.item.productName} 재고를 먼저 고쳐 저장해 주세요.`,
      "sourceProductId",
    );
  }

  const updated = await tx.dailyLedger.updateMany({
    where: {
      id: ledger.id,
      version: input.version,
      status: { in: [...editableStatuses] },
    },
    data: { updatedById: actor.userId, version: { increment: 1 } },
  });

  if (updated.count !== 1) {
    return actionError(
      "LEDGER_CONFLICT",
      "다른 변경이 먼저 저장되었습니다. 새로고침 후 다시 시도해 주세요.",
    );
  }

  await tx.ledgerLotSalesPricePlan.deleteMany({
    where: {
      dailyLedgerId: ledger.id,
      lotOriginKey: {
        in: conversions.flatMap((conversion) =>
          conversion.allocations.map(
            (allocation) => `conversion:${allocation.id}`,
          ),
        ),
      },
    },
  });
  // 배분은 cascade로 지워지고, 그 배분을 가리키던 lot은 아래 FIFO 재계산이 다시 만든다.
  await tx.ledgerInventoryConversion.deleteMany({
    where: { id: { in: conversions.map((conversion) => conversion.id) } },
  });

  for (const { item, after } of restored) {
    // 전환이 만든 활냉 행이 비면 지운다. 이월·매입이 있는 행은 수량만 되돌린다.
    const createdByConversion =
      item.carryoverSource === "CONVERSION" &&
      decimalToNumber(item.previousQuantity) === 0 &&
      decimalToNumber(item.purchasedQuantity) === 0;

    if (
      item.productId !== input.sourceProductId &&
      createdByConversion &&
      after === 0
    ) {
      await tx.ledgerInventoryItem.delete({ where: { id: item.id } });
      continue;
    }

    await tx.ledgerInventoryItem.update({
      where: { id: item.id },
      data: {
        currentQuantity: after,
        quantity: after,
        isModified: true,
        updatedById: actor.userId,
      },
    });
  }

  // DESIGN.md D8: 되돌린 행의 수량 정정은 이 직접 수정으로 대체된다.
  await supersedeCorrectionRecordsInTx(tx, {
    dailyLedgerId: ledger.id,
    targetTypes: ["INVENTORY_ROW"],
    targetIds: restored.map(({ item }) => item.id),
    fieldKeys: ["currentQuantity", "quantity"],
  });
  await refreshLedgerInventoryFifoLots(tx, ledger.id);
  await reconcileLedgerInventoryAdjustments(tx, ledger.id, actor.userId);

  const after = await getInventoryStepDataByLedgerIdInTx(tx, ledger.id);

  if (!after) {
    return actionError("LEDGER_NOT_FOUND", "장부를 찾을 수 없습니다.");
  }

  await writeAuditLog(tx, {
    action: actor.auditAction,
    targetType: "DailyLedger",
    targetId: ledger.id,
    actorId: actor.userId,
    before: {
      conversions: conversions.map((conversion) => ({
        id: conversion.id,
        targetProductId: conversion.targetProductId,
        quantity: decimalToNumber(conversion.quantity),
      })),
      quantities: restored.map(({ item, before }) => ({
        productId: item.productId,
        quantity: before,
      })),
    },
    after: withLedgerEditContext(
      {
        quantities: restored.map(({ item, after }) => ({
          productId: item.productId,
          quantity: after,
        })),
      },
      {
        ledgerStatusAtEdit: ledger.status,
        closedEdit: ledger.status === "HEADQUARTERS_CLOSED",
      },
    ),
    reason: actor.reason,
  });

  return actionOk(after);
}

function parseConversionCancelInput(input: unknown) {
  const parsed = ledgerInventoryConversionCancelSchema.safeParse(input);

  return parsed.success
    ? actionOk(parsed.data)
    : actionError<LedgerInventoryConversionCancelInput>(
        "VALIDATION_ERROR",
        "취소할 품목을 확인해 주세요.",
        toFieldErrors(parsed.error),
      );
}

export async function cancelLedgerInventoryFrozenConversion(
  input: unknown,
): Promise<ActionResult<StoreManagerInventoryStepData>> {
  const access = ledgerInventoryStoreAccessSchema.safeParse(input);

  if (!access.success) {
    return actionError(
      "VALIDATION_ERROR",
      "지점을 확인해 주세요.",
      toFieldErrors(access.error),
    );
  }

  const actor = await requireStoreManagerLedgerEditAccess(access.data.storeId);
  const parsed = parseConversionCancelInput(input);

  if (!parsed.ok) return parsed;

  const dateGuard = assertStoreManagerClosingDateIsToday(
    parsed.data.closingDate,
  );

  if (!dateGuard.ok) {
    return actionError(dateGuard.code, dateGuard.message);
  }

  try {
    const result = await db.$transaction(
      (tx) =>
        cancelInventoryConversionInTx(
          tx,
          parsed.data,
          {
            userId: actor.user.id,
            auditAction: "ledger.inventory.conversion_cancelled",
            reason: null,
          },
          editableLedgerStatuses,
        ),
      { timeout: 60_000 },
    );

    if (!result.ok) return result;

    const data = await db.$transaction((tx) =>
      toStoreManagerInventoryStepDataInTx(
        tx,
        applyInventoryFormDisplayPolicy(result.data),
      ),
    );
    revalidateConversionPaths(parsed.data.ledgerId);
    return actionOk(data);
  } catch (error: unknown) {
    return conversionFailure(
      "inventory.conversion.cancel",
      error,
      conversionCancelFailedMessage,
    );
  }
}

// 본사는 마감 편집 권한이 있으면 본사 마감 장부의 전환도 취소할 수 있다.
export async function cancelHqLedgerInventoryFrozenConversion(
  input: unknown,
): Promise<ActionResult<InventoryStepData>> {
  const parsed = parseConversionCancelInput(input);
  const reason = parseHqReason(input);

  if (!parsed.ok) return parsed;
  if (!reason.success) {
    return actionError("VALIDATION_ERROR", "본사 수정 사유를 입력해 주세요.", {
      reason: reason.error.issues.map((issue) => issue.message),
    });
  }

  const actor = await requireLedgerHqEditContext();
  await requireHeadquartersStoreScope(parsed.data.storeId);

  try {
    const result = await db.$transaction(
      (tx) =>
        cancelInventoryConversionInTx(
          tx,
          parsed.data,
          {
            userId: actor.user.id,
            auditAction: "ledger.hq.inventory.conversion_cancelled",
            reason: reason.data,
          },
          getEditableLedgerStatusesForActor(actor),
        ),
      { timeout: 60_000 },
    );

    if (!result.ok) return result;

    revalidateConversionPaths(parsed.data.ledgerId);
    return actionOk(applyInventoryFormDisplayPolicy(result.data));
  } catch (error: unknown) {
    return conversionFailure(
      "inventory.hq.conversion.cancel",
      error,
      conversionCancelFailedMessage,
    );
  }
}
