import { z } from "zod";

import {
  parseOptionalNonNegativeInteger,
  parseOptionalNonNegativeTwoDecimal,
  parseRequiredNonNegativeInteger,
  parseRequiredNonNegativeTwoDecimal,
  toFieldErrors,
} from "../../lib/validation.ts";

const productError = "품목을 확인해 주세요.";
const inventoryQuantityError =
  "재고 수량은 0 이상이고 소수점 둘째 자리까지 입력할 수 있습니다.";
const actualQuantityError =
  "실제 재고 수량은 0 이상이고 소수점 둘째 자리까지 입력할 수 있습니다.";
const closingDateError = "영업일을 확인해 주세요.";
const ledgerVersionError = "장부 상태를 확인해 주세요.";
const inventoryUnitPriceError = "매입단가는 0원 이상의 정수여야 합니다.";
const plannedUnitPriceError = "판매한 가격은 0원 이상의 정수여야 합니다.";

function parseOptionalInventoryQuantity(
  value: unknown,
  context: z.RefinementCtx,
) {
  return parseOptionalNonNegativeTwoDecimal(
    value,
    context,
    inventoryQuantityError,
  );
}

function parseRequiredInventoryQuantity(
  value: unknown,
  context: z.RefinementCtx,
) {
  return parseRequiredNonNegativeTwoDecimal(
    value,
    context,
    actualQuantityError,
  );
}

const storeSchema = z
  .string()
  .transform((value) => value.trim())
  .pipe(z.string().min(1, "지점을 확인해 주세요."));

const ledgerIdSchema = z
  .string()
  .transform((value) => value.trim())
  .pipe(z.string().min(1, "장부를 확인해 주세요."));

const closingDateSchema = z
  .string()
  .transform((value) => value.trim())
  .pipe(z.string().regex(/^\d{4}-\d{2}-\d{2}$/, closingDateError));

const versionSchema = z
  .unknown()
  .optional()
  .transform((value, context) => {
    const parsed =
      typeof value === "number"
        ? value
        : typeof value === "string" && /^\d+$/.test(value.trim())
          ? Number(value.trim())
          : Number.NaN;

    if (Number.isSafeInteger(parsed) && parsed > 0) {
      return parsed;
    }

    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: ledgerVersionError,
    });

    return z.NEVER;
  });

const ledgerMutationContextSchema = z.object({
  storeId: storeSchema,
  ledgerId: ledgerIdSchema,
  closingDate: closingDateSchema,
  version: versionSchema,
});

export const ledgerInventoryStoreAccessSchema = z.object({
  storeId: storeSchema,
});

export type LedgerInventoryStoreAccessInput = z.infer<
  typeof ledgerInventoryStoreAccessSchema
>;

const ledgerInventoryItemSchema = z.object({
  productId: z
    .string()
    .transform((value) => value.trim())
    .pipe(z.string().min(1, productError)),
  currentQuantity: z
    .unknown()
    .optional()
    .transform((value, context) =>
      parseOptionalInventoryQuantity(value, context),
    ),
  quantity: z
    .unknown()
    .optional()
    .transform((value, context) =>
      parseOptionalInventoryQuantity(value, context),
    ),
  unitPrice: z
    .unknown()
    .optional()
    .transform((value, context) =>
      parseOptionalNonNegativeInteger(value, context, inventoryUnitPriceError),
    ),
  // 당일재고가 기준재고와 다른 행의 "고친 이유". 지점장이 일반 저장과 함께 보내면 서버가
  // 조정 레코드를 생성한다(단독 본사 전용 조정 액션과 별개로, 지점 실사 차이 사유 입력 경로).
  // 빈 값은 null(사유 없음)로 해석한다.
  adjustmentReason: z
    .unknown()
    .optional()
    .transform((value) =>
      typeof value === "string" && value.trim() ? value.trim() : null,
    ),
  // 과거 품목 단위 판매가. 새 화면은 lotPrices를 권위 값으로 보내며, 이 값은
  // 기존 자료와 입고분이 없는 예외 행을 위한 선택적 기본값으로만 남긴다.
  plannedUnitPrice: z
    .unknown()
    .optional()
    .transform((value, context) =>
      parseOptionalNonNegativeInteger(value, context, plannedUnitPriceError),
    ),
});

const ledgerLotSalesPriceSchema = z.object({
  productId: z
    .string()
    .transform((value) => value.trim())
    .pipe(z.string().min(1, productError)),
  lotOriginKey: z
    .string()
    .transform((value) => value.trim())
    .pipe(z.string().min(1, "입고분을 확인해 주세요.")),
  plannedUnitPrice: z
    .unknown()
    .optional()
    .transform((value, context) =>
      parseRequiredNonNegativeInteger(value, context, plannedUnitPriceError),
    ),
});

function arrayOrEmpty(value: unknown): unknown[] {
  const values: unknown[] = Array.isArray(value) ? value : [];
  return values;
}

const ledgerStoreManagerInventoryItemSchema = ledgerInventoryItemSchema.extend({
  // 지점장 저장도 수량은 입력 전 null/빈칸을 허용한다. 필수 입력 검증은
  // 저장 단계의 required-entry guard가 담당하고, schema는 기존 optional 계약을 유지한다.
  currentQuantity: z
    .unknown()
    .optional()
    .transform((value, context) =>
      parseOptionalInventoryQuantity(value, context),
    ),
  quantity: z
    .unknown()
    .optional()
    .transform((value, context) =>
      parseOptionalInventoryQuantity(value, context),
    ),
});

export const ledgerInventorySchema = ledgerMutationContextSchema.extend({
  items: z.array(ledgerInventoryItemSchema),
  lotPrices: z.preprocess(arrayOrEmpty, z.array(ledgerLotSalesPriceSchema)),
});

// 본사와 지점장 재고 저장은 둘째 자리 수량과 별도 lotPrices 배열을 공통으로 받는다.
export const ledgerStoreManagerInventorySchema =
  ledgerMutationContextSchema.extend({
    items: z.array(ledgerStoreManagerInventoryItemSchema),
    lotPrices: z.preprocess(arrayOrEmpty, z.array(ledgerLotSalesPriceSchema)),
  });

export const ledgerInventoryAdjustmentSchema =
  ledgerMutationContextSchema.extend({
    productId: z
      .string()
      .transform((value) => value.trim())
      .pipe(z.string().min(1, productError)),
    actualQuantity: z
      .unknown()
      .optional()
      .transform((value, context) =>
        parseRequiredInventoryQuantity(value, context),
      ),
    reason: z
      .string()
      .transform((value) => value.trim())
      .pipe(z.string().min(1, "바꾼 이유를 입력해 주세요.")),
  });

export const ledgerInventoryConversionSchema =
  ledgerMutationContextSchema.extend({
    sourceProductId: z
      .string()
      .transform((value) => value.trim())
      .pipe(z.string().min(1, productError)),
    quantity: z
      .unknown()
      .optional()
      .transform((value, context) =>
        parseRequiredNonNegativeTwoDecimal(
          value,
          context,
          "전환 수량은 0보다 크고 소수점 둘째 자리까지 입력할 수 있습니다.",
        ),
      )
      .refine((value) => typeof value === "number" && value > 0, {
        message: "전환 수량은 0보다 커야 합니다.",
      }),
  });

// 냉동 전환 취소는 원천 생물 품목 단위로 그 장부의 전환을 모두 되돌린다.
export const ledgerInventoryConversionCancelSchema =
  ledgerMutationContextSchema.extend({
    sourceProductId: z
      .string()
      .transform((value) => value.trim())
      .pipe(z.string().min(1, productError)),
  });

export type LedgerInventoryInput = z.infer<typeof ledgerInventorySchema>;
export type LedgerStoreManagerInventoryInput = z.infer<
  typeof ledgerStoreManagerInventorySchema
>;
export type LedgerInventoryAdjustmentInput = z.infer<
  typeof ledgerInventoryAdjustmentSchema
>;
export type LedgerInventoryConversionInput = z.infer<
  typeof ledgerInventoryConversionSchema
>;
export type LedgerInventoryConversionCancelInput = z.infer<
  typeof ledgerInventoryConversionCancelSchema
>;
export { toFieldErrors };
