"use client";

import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import {
  CheckCircle2Icon,
  SearchIcon,
  SnowflakeIcon,
  Trash2Icon,
  Undo2Icon,
} from "lucide-react";
import { toast } from "sonner";

import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Card, CardContent } from "~/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "~/components/ui/dialog";
import { Field, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "~/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "~/components/ui/tabs";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "~/components/ui/tooltip";
import {
  notifyLedgerUpdated,
  useLedgerSync,
} from "~/features/ledger/components/ledger-updated-at-sync";
import { HqEditReasonField } from "~/features/ledger/components/hq-edit-reason-field";
import { LedgerContextHeader } from "~/features/ledger/components/ledger-context-header";
import { LedgerSaveStatus } from "~/features/ledger/components/ledger-save-status";
import { PreviousStockButton } from "~/features/inventory/components/previous-stock-button";
import { toPreviousStockViewItem } from "~/features/inventory/previous-stock-view";
import {
  formatKrwInput,
  toRawKrwInputValue,
} from "~/features/ledger/components/krw-input-format";
import { SaveConflictDialog } from "~/features/ledger/components/save-conflict-dialog";
import { StoreEntryStepNavigation } from "~/features/ledger/components/store-entry-step-navigation";
import { UnsavedChangeDialog } from "~/features/ledger/components/unsaved-change-dialog";
import { useSaveConflictDialog } from "~/features/ledger/components/use-save-conflict-dialog";
import { useUnsavedStepGuard } from "~/features/ledger/components/use-unsaved-step-guard";
import { getKstLedgerDateParam } from "~/features/ledger/date";
import { type StoreEntryStep } from "~/features/ledger/step-completion";
import { inventoryTerms } from "~/features/inventory/terms";
import {
  getLedgerEditBlockReason,
  isLedgerEditable,
  isLedgerEditableForActor,
} from "~/features/ledger/status-policy";
import {
  saveLedgerInventoryAdjustment,
  saveLedgerInventoryItems,
} from "~/features/inventory/actions";
import {
  cancelLedgerInventoryFrozenConversion,
  convertLedgerInventoryToFrozen,
} from "~/features/inventory/conversion-actions";
import { getFrozenConversionAvailableQuantity } from "~/features/inventory/conversion-availability";
import { toFrozenConversionProductName } from "~/features/inventory/conversion-product";
import {
  describeAdjustmentReason,
  missingAdjustmentReasonMessage,
  notOverstockAdjustmentMessage,
  requiresCurrentQuantityEntry,
  toHqCurrentQuantitySaveInput,
} from "~/features/inventory/adjustment-save-guard";
import {
  getInventoryQuantityRelation,
  isManualFirstInventoryEntry,
} from "~/features/inventory/inventory-persist-policy";
import {
  mapInventorySaveErrors,
  type InventoryErrorFocusTarget,
} from "~/features/inventory/inventory-save-errors";
import { getNextInventoryQuantityTarget } from "~/features/inventory/inventory-enter-navigation";
import { findInventorySearchMatches } from "~/features/inventory/inventory-search";
import {
  buildInventoryEntryBlock,
  type InventoryEntryBlock,
} from "~/features/inventory/inventory-entry-block";
import {
  buildInventorySaveReceipt,
  type InventorySaveReceiptEntry,
} from "~/features/inventory/inventory-save-receipt";
import {
  calculatePlannedMarginRate,
  formatPlannedMarginRate,
} from "~/features/inventory/planned-margin";
import {
  type InventoryAdjustmentView,
  type InventoryStepData,
  type InventoryStepLine,
  type StoreManagerInventoryStepData,
} from "~/features/inventory/types";
import { type ActionResult, type FieldErrors } from "~/lib/action-result";
import {
  parseStockQuantityDraft,
  parseStoreInventoryQuantityDraft,
  toStoreInventoryQuantitySaveInput,
} from "~/lib/decimal";
import { formatQuantityValue } from "~/lib/format";
import { hasAtMostTwoDecimals } from "~/lib/validation";
import { cn } from "~/lib/utils";

type InventoryStepClientProps = {
  storeName: string;
  initialData: InventoryDisplayData;
  saveItemsAction?: (
    input: unknown,
  ) => Promise<ActionResult<InventoryDisplayData>>;
  saveAdjustmentAction?: (
    input: unknown,
  ) => Promise<ActionResult<InventoryDisplayData>>;
  convertInventoryAction?: (
    input: unknown,
  ) => Promise<ActionResult<InventoryDisplayData>>;
  cancelConversionAction?: (
    input: unknown,
  ) => Promise<ActionResult<InventoryDisplayData>>;
  ledgerLabel?: string;
  showStepNavigation?: boolean;
  hqEditReasonRequired?: boolean;
  // DESIGN.md D5: 서버가 판정한 마감 편집 허용 여부. 표시 제어만 하며 기본 false.
  closedEditAllowed?: boolean;
};

type InventoryDisplayData = InventoryStepData | StoreManagerInventoryStepData;

type InventoryLineState = InventoryDisplayData["items"][number] & {
  currentQuantityInput: string;
  manualUnitPriceInput: string;
  plannedUnitPriceInput: string;
  lotPriceInputs: Record<string, string>;
  adjustmentReasonInput: string;
};

type BlockedEntryItem = InventoryLineState & { index: number };

const categories = ["전체", "냉동", "생물"] as const;
const MAX_INVENTORY_QUANTITY = 9_999_999_999.99;
const ROW_PAGING_THRESHOLD = 30;
const ROW_PAGE_SIZE = 50;
const carryoverLoadedMessage =
  "전일 이월 재고를 불러왔습니다. 변경된 품목만 수정하세요.";
const carryoverManualMessage =
  "전날 재고를 자동으로 가져오지 못했습니다. 실제 재고를 확인해 입력해 주세요.";
const adjustmentQuantityContractMessage =
  "단독 재고 조정은 소수점 둘째 자리까지만 저장할 수 있습니다.";
const fifoLotSourceLabels: Record<
  InventoryStepLine["fifoLots"][number]["sourceType"],
  string
> = {
  OPENING: "기초 재고",
  PREVIOUS_CARRYOVER: "전일 이월",
  PURCHASE: "매입",
  CONVERSION: "냉동 전환",
  LEGACY_OPENING: "기존 재고",
};

function formatKrw(value: number | null) {
  if (value === null) {
    return "계산 불가";
  }

  return `${new Intl.NumberFormat("ko-KR").format(value)}원`;
}

function roundQuantity(value: number) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function isAdjustmentQuantityWithinServerContract(value: string) {
  return parseStoreInventoryQuantityDraft(value) !== null;
}

function isValidQuantity(value: number) {
  return (
    Number.isFinite(value) &&
    value >= 0 &&
    value <= MAX_INVENTORY_QUANTITY &&
    hasAtMostTwoDecimals(value)
  );
}

function parseQuantityInput(
  value: string,
  storedQuantity: number | null | undefined = null,
  allowTwoDecimals = false,
) {
  const parsed = allowTwoDecimals
    ? parseStoreInventoryQuantityDraft(value)
    : parseStockQuantityDraft(value, storedQuantity);

  return parsed !== null && isValidQuantity(parsed)
    ? roundQuantity(parsed)
    : null;
}

function hasSensitiveInventoryAmounts(
  item: InventoryDisplayData["items"][number],
): item is InventoryStepLine {
  return "unitPrice" in item;
}

type InventoryLotPriceEntry = {
  key: string;
  lotOriginKey: string;
  arrivalLabel: string;
  unitPrice: number;
  remainingQuantity: number;
  soldQuantity: number;
  lossQuantity: number;
  conversionOutQuantity: number;
  plannedUnitPrice: number | null;
  plannedUnitPriceSource: InventoryDisplayData["items"][number]["fifoLots"][number]["plannedUnitPriceSource"];
  expectedMarginRate: number | null;
};

function getInventoryLotArrivalLabel(
  lot: InventoryDisplayData["items"][number]["fifoLots"][number],
) {
  if (lot.sourceType === "OPENING") {
    return "월초 재고";
  }

  if (lot.sourceType === "LEGACY_OPENING") {
    return "기존 재고";
  }

  const value = lot.sourceBusinessDate ?? lot.purchaseDate;
  const [year, month, day] = value?.slice(0, 10).split("-") ?? [];

  if (!year || !month || !day) {
    return "입고일 미상";
  }

  return `${Number(month)}월 ${Number(day)}일 입고`;
}

function getInventoryLotPriceEntries(
  item: InventoryDisplayData["items"][number],
): InventoryLotPriceEntry[] {
  const baseLabels = item.fifoLots.map(getInventoryLotArrivalLabel);
  const labelTotals = new Map<string, number>();
  const labelIndexes = new Map<string, number>();
  for (const label of baseLabels) {
    labelTotals.set(label, (labelTotals.get(label) ?? 0) + 1);
  }

  return item.fifoLots.map((lot, index) => {
    const baseLabel = baseLabels[index]!;
    const occurrence = (labelIndexes.get(baseLabel) ?? 0) + 1;
    labelIndexes.set(baseLabel, occurrence);
    const arrivalLabel =
      (labelTotals.get(baseLabel) ?? 0) > 1
        ? `${baseLabel} #${occurrence}`
        : baseLabel;

    return {
      key: lot.lotOriginKey,
      lotOriginKey: lot.lotOriginKey,
      arrivalLabel,
      unitPrice: lot.unitPrice,
      remainingQuantity: lot.remainingQuantity,
      soldQuantity: lot.soldQuantity,
      lossQuantity: lot.lossQuantity,
      conversionOutQuantity: lot.conversionOutQuantity,
      plannedUnitPrice: lot.plannedUnitPrice,
      plannedUnitPriceSource: lot.plannedUnitPriceSource,
      expectedMarginRate: lot.expectedMarginRate,
    };
  });
}

function getLatestInventoryArrivalDate(
  item: InventoryDisplayData["items"][number],
) {
  return item.fifoLots.reduce<string | null>((latest, lot) => {
    const value = (lot.sourceBusinessDate ?? lot.purchaseDate)?.slice(0, 10);

    return value && (!latest || value > latest) ? value : latest;
  }, null);
}

function toLotPriceInputs(
  item: InventoryDisplayData["items"][number],
): Record<string, string> {
  return Object.fromEntries(
    item.fifoLots.map((lot) => [
      lot.lotOriginKey,
      lot.plannedUnitPrice === null
        ? ""
        : formatKrwInput(String(lot.plannedUnitPrice)),
    ]),
  );
}

function hasSensitiveAdjustmentAmounts(
  adjustment: InventoryLineState["adjustment"],
): adjustment is InventoryAdjustmentView {
  return Boolean(
    adjustment &&
    "differenceAmount" in adjustment &&
    adjustment.amountStatus === "CONFIRMED",
  );
}

// 당일 매입/손실이 있는 품목은 판매량(전일+매입-당일재고)이 잡히므로, 당일재고를
// 사용자가 직접 확인/입력해야 한다. 아직 저장된 적 없는 seed 행(id===productId)은
// 전일재고가 디폴트로 들어오는데, 매입 품목은 그 값이 0이라 화면에 "0"으로 보여
// "전량 판매"로 오해되기 쉽다. 이런 행은 입력란을 빈칸으로 시작해 직접 입력을 요구한다.
function toLineState(data: InventoryDisplayData): InventoryLineState[] {
  return data.items.map((item) => ({
    ...item,
    currentQuantityInput:
      item.currentQuantity === null || requiresCurrentQuantityEntry(item)
        ? ""
        : String(item.currentQuantity),
    manualUnitPriceInput: "",
    plannedUnitPriceInput:
      item.plannedUnitPrice === null
        ? ""
        : formatKrwInput(String(item.plannedUnitPrice)),
    lotPriceInputs: toLotPriceInputs(item),
    adjustmentReasonInput: item.adjustment?.reason ?? "",
  }));
}

// "품목 추가"로 직접 넣은 행. 근거가 없으므로 전일/매입/손실은 0, 상태는 이월 공백,
// 입력값은 빈 값으로 시작한다(0개 재고처럼 보이지 않게). id=productId로 두어 저장
// 정책(shouldPersistInventoryLine)이 미입력 행을 건너뛰게 한다. 저장 액션은
// before.items에 없는 이 행을 입력값이 있을 때만 별도로 기록한다.
function toManualLineState(
  option: InventoryDisplayData["manualProductOptions"][number],
): InventoryLineState {
  return {
    id: option.productId,
    productId: option.productId,
    productName: option.productName,
    productCategory: option.productCategory,
    productSpec: option.productSpec,
    purchasePrice: option.purchasePrice,
    plannedUnitPrice: option.plannedUnitPrice,
    unitPrice: 0,
    previousQuantity: 0,
    purchasedQuantity: 0,
    conversionInQuantity: 0,
    conversionOutQuantity: 0,
    purchaseAmount: 0,
    lossQuantity: 0,
    lossAmount: 0,
    currentQuantity: null,
    quantity: null,
    inventoryAmount: null,
    fifoLots: [],
    carryoverSource: "MANUAL",
    carryoverStatus: "CARRYOVER_EMPTY",
    carryoverLedgerId: null,
    previousQuantityDetail: {
      source: "MANUAL",
      status: "CARRYOVER_EMPTY",
      resolvedQuantity: 0,
      sourceLedgerId: null,
      sourceLedgerClosingDate: null,
      sourceLedgerStatus: null,
      sourceYearMonth: null,
      sourceSnapshotId: null,
      sourcePreviousQuantity: null,
      sourcePurchasedQuantity: null,
      sourceLossQuantity: null,
      sourceCurrentQuantity: null,
      sourceQuantity: null,
      sourceSalesQuantity: null,
      sourceLastArrivalDate: null,
      message:
        "직접 추가한 품목입니다. 전일/매입/손실 근거가 없으니 실제 재고를 입력해 주세요.",
      history: [],
    },
    isModified: false,
    adjustment: null,
    currentQuantityInput: "",
    manualUnitPriceInput: "",
    plannedUnitPriceInput:
      option.plannedUnitPrice === null
        ? ""
        : formatKrwInput(String(option.plannedUnitPrice)),
    lotPriceInputs: {},
    adjustmentReasonInput: "",
  };
}

// 표시 정책으로 숨겼던 0재고 행을 다시 표에 올릴 때 서버 스냅샷을 그대로 복원한다.
// addedManualIds에 넣지 않아 신규 수동 행의 단가 입력/조정 면제와 섞이지 않게 한다.
function toRestoredHiddenZeroStockLineState(
  item: InventoryDisplayData["items"][number],
): InventoryLineState {
  return {
    ...item,
    currentQuantityInput:
      item.currentQuantity === null || requiresCurrentQuantityEntry(item)
        ? ""
        : String(item.currentQuantity),
    manualUnitPriceInput: "",
    plannedUnitPriceInput:
      item.plannedUnitPrice === null
        ? ""
        : formatKrwInput(String(item.plannedUnitPrice)),
    lotPriceInputs: toLotPriceInputs(item),
    adjustmentReasonInput: item.adjustment?.reason ?? "",
  };
}

function mergeAdjustedLineState(
  data: InventoryDisplayData,
  currentItems: InventoryLineState[],
  adjustedProductId: string,
) {
  const currentByProductId = new Map(
    currentItems.map((item) => [item.productId, item]),
  );

  return toLineState(data).map((item) => {
    if (item.productId === adjustedProductId) {
      return item;
    }

    const current = currentByProductId.get(item.productId);

    if (!current) {
      return item;
    }

    return {
      ...item,
      currentQuantityInput: current.currentQuantityInput,
      plannedUnitPriceInput: current.plannedUnitPriceInput,
      lotPriceInputs: current.lotPriceInputs,
      adjustmentReasonInput: current.adjustmentReasonInput,
    };
  });
}

function normalizeCategory(value: string): (typeof categories)[number] {
  if (value === "전체") return "전체";
  return value === "생물" ? "생물" : "냉동";
}

function areInventoryLinesEqual(
  left: InventoryLineState[],
  right: InventoryLineState[],
) {
  return JSON.stringify(left) === JSON.stringify(right);
}

export function InventoryStepClient({
  storeName,
  initialData,
  saveItemsAction = saveLedgerInventoryItems,
  saveAdjustmentAction = saveLedgerInventoryAdjustment,
  convertInventoryAction = convertLedgerInventoryToFrozen,
  cancelConversionAction = cancelLedgerInventoryFrozenConversion,
  ledgerLabel = "오늘 장부",
  showStepNavigation = true,
  hqEditReasonRequired = false,
  closedEditAllowed = false,
}: InventoryStepClientProps) {
  const formRef = useRef<HTMLFormElement>(null);
  const manualProductSelectRef = useRef<HTMLSelectElement>(null);
  const currentQuantityRefs = useRef<Record<string, HTMLInputElement | null>>(
    {},
  );
  const manualUnitPriceRefs = useRef<Record<string, HTMLInputElement | null>>(
    {},
  );
  const plannedUnitPriceRefs = useRef<Record<string, HTMLInputElement | null>>(
    {},
  );
  const lotPriceRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const reasonRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const pendingFocusTargetRef = useRef<InventoryErrorFocusTarget | null>(null);
  const pendingFocusOriginRef = useRef<Element | null>(null);
  const pendingNextQuantityProductIdRef = useRef<string | null>(null);
  const hqEditReasonInputRef = useRef<HTMLInputElement>(null);

  const [data, setData] = useState(initialData);
  const [items, setItems] = useState(() => toLineState(initialData));
  const [hqEditReason, setHqEditReason] = useState("");
  const [activeCategory, setActiveCategory] =
    useState<(typeof categories)[number]>("전체");
  const [pageByCategory, setPageByCategory] = useState<
    Record<(typeof categories)[number], number>
  >({
    전체: 1,
    냉동: 1,
    생물: 1,
  });
  const [selectedCarryoverItem, setSelectedCarryoverItem] =
    useState<InventoryLineState | null>(null);
  // WO-25(2026-07-25) #2: 남아있는 재고 클릭 → FIFO 매입 이력 팝업.
  const [selectedFifoLotItem, setSelectedFifoLotItem] =
    useState<InventoryLineState | null>(null);
  // 직접 추가했지만 아직 저장하지 않은 행. 상태 배지를 "이월 공백" 대신 "직접 입력"으로
  // 보여줘 0개 재고로 오해하지 않게 한다. 저장 후에는 실제 저장 행이 되므로 비운다.
  const [addedManualIds, setAddedManualIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [isSaving, setIsSaving] = useState(false);
  const [resultMessage, setResultMessage] = useState<string | null>(null);
  const [saveReceipt, setSaveReceipt] = useState<
    InventorySaveReceiptEntry[] | null
  >(null);
  const [recentlySavedProductIds, setRecentlySavedProductIds] = useState<
    ReadonlySet<string>
  >(() => new Set());
  const [editingAfterSaveProductIds, setEditingAfterSaveProductIds] = useState<
    ReadonlySet<string>
  >(() => new Set());
  const [quantityNavigationMessage, setQuantityNavigationMessage] = useState<
    string | null
  >(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [entryBlock, setEntryBlock] = useState<InventoryEntryBlock | null>(
    null,
  );
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [adjustmentErrors, setAdjustmentErrors] = useState<
    Record<string, string>
  >({});
  const [savingAdjustmentProductId, setSavingAdjustmentProductId] = useState<
    string | null
  >(null);
  // 지금 편집 중인 행. 카드가 모두 비슷해 포커스가 어디로 갔는지 헷갈리던
  // 문제를 해결하려고 활성 행에 강한 강조(ring/배경)를 준다.
  const [focusedProductId, setFocusedProductId] = useState<string | null>(null);
  const [inventorySearch, setInventorySearch] = useState("");
  // 검색 결과를 고르면 해당 탭·페이지로 옮긴 뒤 렌더가 끝난 행으로 스크롤한다.
  // 같은 품목을 다시 골라도 이동하도록 객체를 새로 만들어 effect를 재실행한다.
  const [jumpRequest, setJumpRequest] = useState<{
    productId: string;
  } | null>(null);
  const [conversionSourceItem, setConversionSourceItem] =
    useState<InventoryLineState | null>(null);
  const [conversionQuantityInput, setConversionQuantityInput] = useState("");
  const [conversionError, setConversionError] = useState<string | null>(null);
  const [isConverting, setIsConverting] = useState(false);
  const [conversionCancelItem, setConversionCancelItem] =
    useState<InventoryLineState | null>(null);
  const [conversionCancelError, setConversionCancelError] = useState<
    string | null
  >(null);
  const saveConflict = useSaveConflictDialog();
  const hqEditReasonError = fieldErrors.reason?.[0];

  useLedgerSync(data.id, (snapshot) => {
    setData((current) =>
      snapshot.version < current.version
        ? current
        : {
            ...current,
            updatedAt: snapshot.updatedAt,
            version: snapshot.version,
          },
    );
  });

  const carryoverMessage =
    data.carryover.message ||
    (data.carryover.status === "manual"
      ? carryoverManualMessage
      : carryoverLoadedMessage);
  const isOriginalEditBlocked = !isLedgerEditableForActor(data.status, {
    closedEditAllowed,
  });
  const isClosed = isOriginalEditBlocked;
  const originalEditBlockedMessage = getLedgerEditBlockReason(
    data.status,
    "inventory-adjustment",
  ).message;
  const nextStepHref = `/app/store-entry?${new URLSearchParams({
    storeId: data.storeId,
    date: getKstLedgerDateParam(data.closingDate),
    step: "sales",
  }).toString()}`;
  const isAdjustmentSavePending = savingAdjustmentProductId !== null;
  const isStoreManagerMode = !hqEditReasonRequired;
  // 판매가는 다른 장부 값과 같은 상태/권한 판정을 쓴다. 진행·검토는 편집 가능하고,
  // 본사 마감은 마감 편집 권한이 있을 때만 가능하며, 휴무는 항상 읽기 전용이다.
  const plannedUnitPriceEditable = !isOriginalEditBlocked;
  // Contract: disabled={isClosed || savingAdjustmentProductId !== null}
  // WO-03(2026-06-28): 미입력 필수 수량은 "사용자가 값을 바꾼 상태(dirty)"가 아니라
  // "저장 전에 막아야 하는 validation 상태"다. 둘을 분리한다. 예전엔 이걸 dirty에 섞어
  // 진입 직후(아무것도 안 바꾼 화면)에도 미저장 경고가 떴다(false positive).
  // 필수 수량 미입력은 saveCurrentDraft의 validateRequiredCurrentQuantities로 막고,
  // "다음 단계로" 버튼은 저장 성공 후에만 보이므로 그 경로에서도 이미 검증을 통과한다.
  const isDirty = !areInventoryLinesEqual(items, toLineState(data));
  const conversionPreconditionMessage = isDirty
    ? "바꾼 재고를 먼저 저장해 주세요."
    : hqEditReasonRequired && !hqEditReason.trim()
      ? "본사 수정 사유를 먼저 입력해 주세요."
      : null;
  const conversionTargetProductName = conversionSourceItem
    ? toFrozenConversionProductName(conversionSourceItem.productName)
    : null;
  const conversionTargetInventory = conversionSourceItem
    ? data.items.find(
        (item) =>
          item.productCategory === "냉동" &&
          item.productName === conversionTargetProductName &&
          item.productSpec === conversionSourceItem.productSpec,
      )
    : undefined;
  const conversionSourceQuantity = conversionSourceItem
    ? getFrozenConversionAvailableQuantity(conversionSourceItem)
    : 0;
  const conversionTargetQuantity =
    conversionTargetInventory?.currentQuantity ??
    conversionTargetInventory?.quantity ??
    0;
  const conversionQuantity = Number(conversionQuantityInput.trim());
  const canSubmitConversion =
    Boolean(conversionSourceItem) &&
    Number.isFinite(conversionQuantity) &&
    conversionQuantity > 0 &&
    hasAtMostTwoDecimals(conversionQuantity) &&
    conversionQuantity <= conversionSourceQuantity;
  const previousInitialDataRef = useRef(initialData);

  useEffect(() => {
    const previousInitialData = previousInitialDataRef.current;
    const previousItems = toLineState(previousInitialData);
    const nextItems = toLineState(initialData);

    setData(initialData);
    setItems((current) =>
      areInventoryLinesEqual(current, previousItems) ? nextItems : current,
    );
    previousInitialDataRef.current = initialData;
  }, [initialData]);

  function getCategoryItems(category: string) {
    if (category === "전체") {
      return items;
    }
    return items.filter((item) => item.productCategory === category);
  }

  function getCategoryPage(category: (typeof categories)[number]) {
    const visibleItems = getCategoryItems(category);
    const pageCount = Math.max(
      1,
      Math.ceil(visibleItems.length / ROW_PAGE_SIZE),
    );

    return Math.min(pageByCategory[category] ?? 1, pageCount);
  }

  function setCategoryPage(
    category: (typeof categories)[number],
    page: number,
  ) {
    setPageByCategory((current) => ({ ...current, [category]: page }));
  }

  function jumpToInventoryItem(productId: string) {
    const item = items.find((candidate) => candidate.productId === productId);

    if (!item) {
      return;
    }

    // 전체 탭이면 그대로 두고, 아니면 품목 분류 탭으로 옮긴다.
    const category =
      activeCategory === "전체"
        ? "전체"
        : normalizeCategory(item.productCategory);
    const categoryIndex = getCategoryItems(category).findIndex(
      (candidate) => candidate.productId === productId,
    );
    setActiveCategory(category);
    setCategoryPage(category, Math.floor(categoryIndex / ROW_PAGE_SIZE) + 1);
    setInventorySearch("");
    setJumpRequest({ productId });
  }

  useEffect(() => {
    if (!jumpRequest) {
      return;
    }

    // 탭을 바꾸면 Radix 탭 내용이 다음 렌더에 붙으므로 한 프레임 뒤에 찾는다.
    const frame = window.requestAnimationFrame(() => {
      const input = currentQuantityRefs.current[jumpRequest.productId];
      input?.closest("tr")?.scrollIntoView({ block: "center" });

      if (input && !input.disabled) {
        input.focus({ preventScroll: true });
      }
    });

    return () => window.cancelAnimationFrame(frame);
  }, [jumpRequest]);

  function focusInventoryError(target?: InventoryErrorFocusTarget) {
    if (!target) {
      return;
    }

    const item = items.find(
      (candidate) => candidate.productId === target.productId,
    );

    if (!item) {
      return;
    }

    const category = normalizeCategory(item.productCategory);
    const categoryIndex = getCategoryItems(category).findIndex(
      (candidate) => candidate.productId === target.productId,
    );
    setActiveCategory(category);
    setCategoryPage(
      category,
      Math.floor(Math.max(0, categoryIndex) / ROW_PAGE_SIZE) + 1,
    );
    pendingFocusTargetRef.current = target;
    pendingFocusOriginRef.current = document.activeElement;
  }

  useEffect(() => {
    const target = pendingFocusTargetRef.current;

    if (!target || isSaving) {
      return;
    }

    const refs =
      target.field === "reason"
        ? reasonRefs
        : target.field === "plannedUnitPrice"
          ? plannedUnitPriceRefs
          : target.field === "unitPrice"
            ? manualUnitPriceRefs
            : currentQuantityRefs;
    const input = refs.current[target.productId];
    const activeElement = document.activeElement;

    if (
      input &&
      !input.disabled &&
      (activeElement === document.body ||
        activeElement === pendingFocusOriginRef.current ||
        activeElement === input)
    ) {
      input.focus();
    }

    window.setTimeout(() => {
      const currentInput = refs.current[target.productId];
      const activeElement = document.activeElement;

      if (pendingFocusTargetRef.current === target) {
        if (
          currentInput &&
          !currentInput.disabled &&
          (activeElement === document.body ||
            activeElement === pendingFocusOriginRef.current ||
            activeElement === input)
        ) {
          currentInput.focus();
        }

        pendingFocusTargetRef.current = null;
        pendingFocusOriginRef.current = null;
      }
    }, 250);
    // entryBlock: 경고 모달을 닫는 순간 재실행돼야 대상 입력칸으로 포커스가 간다.
    // 이미 그 탭·페이지에 있으면 activeCategory/pageByCategory가 안 바뀌기 때문이다.
  }, [
    activeCategory,
    adjustmentErrors,
    entryBlock,
    fieldErrors,
    isSaving,
    pageByCategory,
  ]);

  useEffect(() => {
    const productId = pendingNextQuantityProductIdRef.current;
    if (!productId) return;

    const input = currentQuantityRefs.current[productId];
    if (input && !input.disabled) {
      input.focus();
      pendingNextQuantityProductIdRef.current = null;
    }
  }, [activeCategory, pageByCategory]);

  function focusFirstError(errors: FieldErrors) {
    for (let index = 0; index < items.length; index += 1) {
      const item = items[index]!;

      if (errors[`items.${index}.plannedUnitPrice`]?.length) {
        focusInventoryError({
          productId: item.productId,
          currentIndex: index,
          field: "plannedUnitPrice",
        });
        return;
      }

      if (errors[`items.${index}.unitPrice`]?.length) {
        focusInventoryError({
          productId: item.productId,
          currentIndex: index,
          field: "unitPrice",
        });
        return;
      }

      if (
        errors[`items.${index}.currentQuantity`]?.length ||
        errors[`items.${index}.quantity`]?.length
      ) {
        focusInventoryError({
          productId: item.productId,
          currentIndex: index,
          field: "quantity",
        });
        return;
      }
    }

    if (errors.reason?.length) {
      window.setTimeout(() => {
        hqEditReasonInputRef.current?.focus();
      }, 0);
    }
  }

  // 매입/손실이 있어 판매량이 잡히는 품목은 당일재고를 직접 입력해야 한다. 빈칸으로 두면
  // (디폴트값 그대로 넘어가면) 판매량이 전일+매입으로 잡혀 "전량 판매"로 오해되므로,
  // 저장/다음단계로 넘어가기 전에 막는다.
  function validateRequiredCurrentQuantities() {
    const nextErrors: FieldErrors = {};
    const blockedItems: BlockedEntryItem[] = [];

    items.forEach((item, index) => {
      if (!requiresCurrentQuantityEntry(item)) {
        return;
      }

      const raw =
        currentQuantityRefs.current[item.productId]?.value ??
        item.currentQuantityInput;

      if (raw.trim() !== "") {
        return;
      }

      nextErrors[`items.${index}.currentQuantity`] = [
        "당일재고를 입력해 주세요. 매입·손실이 있는 품목은 남은 재고를 직접 확인해야 합니다.",
      ];
      blockedItems.push({ ...item, index });
    });

    const block = buildInventoryEntryBlock("currentQuantity", blockedItems);

    if (!block) {
      return true;
    }

    setFieldErrors(nextErrors);
    setFormError(
      "당일재고를 입력하지 않은 매입·손실 품목이 있습니다. 남은 재고를 입력해 주세요.",
    );
    setEntryBlock(block);

    return false;
  }

  function validateRequiredPlannedUnitPrices() {
    if (!isStoreManagerMode) {
      return true;
    }

    const nextErrors: FieldErrors = {};
    const blockedItems: BlockedEntryItem[] = [];

    items.forEach((item, index) => {
      if (item.fifoLots.length > 0) {
        for (const lot of item.fifoLots) {
          // 판매가 input은 React 상태가 화면에 보이는 값의 기준이다. 탭 전환이나
          // 재렌더 뒤 남아 있는 DOM ref를 먼저 읽으면, 화면에는 값이 있어도 이전
          // 빈 input을 읽어 저장을 막을 수 있다.
          const raw = item.lotPriceInputs[lot.lotOriginKey] ?? "";

          if (toRawKrwInputValue(raw) === "") {
            nextErrors[`items.${index}.plannedUnitPrice`] = [
              "입고분별 판매가를 입력해 주세요.",
            ];
            blockedItems.push({ ...item, index });
            break;
          }
        }
        return;
      }

      const raw =
        plannedUnitPriceRefs.current[item.productId]?.value ??
        item.plannedUnitPriceInput;

      if (raw.trim() === "") {
        nextErrors[`items.${index}.plannedUnitPrice`] = [
          "판매한 가격을 입력해 주세요.",
        ];
        blockedItems.push({ ...item, index });
      }
    });

    const block = buildInventoryEntryBlock("plannedUnitPrice", blockedItems);

    if (!block) {
      return true;
    }

    setFieldErrors(nextErrors);
    setFormError("모든 품목의 판매한 가격을 입력해 주세요.");
    setEntryBlock(block);
    return false;
  }

  function validateInventorySaveAdjustments() {
    const nextErrors: Record<string, string> = {};
    let firstInvalidItem: InventoryLineState | null = null;

    for (const item of items) {
      // 직접 추가한 신규 행은 조정할 기준 재고가 없다(매입/이월 0). 차이를 "고친 이유"로
      // 막지 않고 일반 저장으로 처음 입력하게 둔다. 서버는 before.items에 없는 이 행을
      // buildManualInventoryRows로 직접 기록한다.
      if (addedManualIds.has(item.productId)) {
        continue;
      }

      if (isManualFirstInventoryEntry(item)) {
        continue;
      }

      const systemQuantity = getSystemQuantity(item);
      // HQ bulk 저장과 품목별 adjustment action 모두 서버와 같은 둘째 자리
      // 수량 계약을 사용한다.
      const currentQuantity = parseQuantityInput(
        currentQuantityRefs.current[item.productId]?.value ??
          item.currentQuantityInput,
        item.currentQuantity,
        true,
      );

      if (
        getInventoryQuantityRelation({ ...item, currentQuantity }) !==
        "OVERSTOCK"
      ) {
        continue;
      }

      // 행별 "고친 이유"가 입력돼 있으면 통과(일반 저장이 이 사유로 조정을 만든다).
      const reasonInput = (
        reasonRefs.current[item.productId]?.value ??
        item.adjustmentReasonInput ??
        ""
      ).trim();

      if (
        systemQuantity === null ||
        currentQuantity === null ||
        item.adjustment?.afterQuantity === currentQuantity ||
        reasonInput
      ) {
        continue;
      }

      // 왜 사유를 묻는지 숫자로 보여준다(손실 외 추가 차이 = 판매인지 재고 오차인지 사람만 앎).
      nextErrors[item.productId] = describeAdjustmentReason(
        systemQuantity,
        currentQuantity,
        item.lossQuantity,
      );
      firstInvalidItem ??= item;
    }

    if (!firstInvalidItem) {
      return true;
    }

    const firstSystemQuantity = getSystemQuantity(firstInvalidItem);
    const firstCurrentQuantity = parseQuantityInput(
      currentQuantityRefs.current[firstInvalidItem.productId]?.value ??
        firstInvalidItem.currentQuantityInput,
      firstInvalidItem.currentQuantity,
      true,
    );
    const firstMessage =
      firstSystemQuantity !== null && firstCurrentQuantity !== null
        ? describeAdjustmentReason(
            firstSystemQuantity,
            firstCurrentQuantity,
            firstInvalidItem.lossQuantity,
          )
        : missingAdjustmentReasonMessage;

    setAdjustmentErrors(nextErrors);
    setFormError(firstMessage);
    focusInventoryError({
      productId: firstInvalidItem.productId,
      currentIndex: items.findIndex(
        (item) => item.productId === firstInvalidItem.productId,
      ),
      field: "reason",
    });
    toast.error(firstMessage);

    return false;
  }

  async function saveCurrentDraft() {
    if (isClosed) {
      setFormError(originalEditBlockedMessage);
      setAdjustmentErrors({});
      toast.error(originalEditBlockedMessage);
      return false;
    }

    if (isAdjustmentSavePending) {
      const message = "재고를 고친 이유 저장이 끝난 뒤 다시 저장해 주세요.";
      setFormError(message);
      toast.error(message);
      return false;
    }

    if (!validateRequiredCurrentQuantities()) {
      return false;
    }

    if (!validateRequiredPlannedUnitPrices()) {
      return false;
    }

    if (!validateInventorySaveAdjustments()) {
      return false;
    }

    setIsSaving(true);
    setFormError(null);
    setFieldErrors({});
    setAdjustmentErrors({});

    const submittedItems = items.map((item) => {
      const quantityInput = toHqCurrentQuantitySaveInput(
        currentQuantityRefs.current[item.productId]?.value ??
          item.currentQuantityInput,
        item,
      );
      const storeQuantityInput = toStoreInventoryQuantitySaveInput(
        currentQuantityRefs.current[item.productId]?.value ??
          item.currentQuantityInput,
      );

      const rawPlannedUnitPrice = toRawKrwInputValue(
        plannedUnitPriceRefs.current[item.productId]?.value ??
          item.plannedUnitPriceInput,
      );

      return {
        productId: item.productId,
        currentQuantity: isStoreManagerMode
          ? storeQuantityInput
          : quantityInput,
        quantity: isStoreManagerMode ? storeQuantityInput : quantityInput,
        // 지점장은 기존 필수 계약대로 항상 전송한다. 본사 마감 편집은 값이
        // 있을 때만 전송하고 빈칸은 키 자체를 보내지 않는다(변경 없음, 삭제 아님).
        ...(isStoreManagerMode
          ? { plannedUnitPrice: rawPlannedUnitPrice }
          : plannedUnitPriceEditable && rawPlannedUnitPrice !== ""
            ? { plannedUnitPrice: rawPlannedUnitPrice }
            : {}),
        unitPrice: addedManualIds.has(item.productId)
          ? toRawKrwInputValue(
              manualUnitPriceRefs.current[item.productId]?.value ??
                item.manualUnitPriceInput,
            )
          : null,
        adjustmentReason:
          reasonRefs.current[item.productId]?.value ??
          item.adjustmentReasonInput,
      };
    });
    const submittedLotPrices = items.flatMap((item) =>
      item.fifoLots.flatMap((lot) => {
        const raw = toRawKrwInputValue(
          item.lotPriceInputs[lot.lotOriginKey] ?? "",
        );

        return raw === ""
          ? []
          : [
              {
                productId: item.productId,
                lotOriginKey: lot.lotOriginKey,
                plannedUnitPrice: raw,
              },
            ];
      }),
    );
    const pendingReceipt = buildInventorySaveReceipt({
      baselineItems: data.items.map((item) => ({
        productId: item.productId,
        productName: item.productName,
        currentQuantity: item.currentQuantity,
        plannedUnitPrice: item.plannedUnitPrice,
        adjustmentReason: item.adjustment?.reason ?? "",
      })),
      submittedItems: submittedItems.map((submittedItem, index) => ({
        ...submittedItem,
        productName: items[index]?.productName,
        currentQuantity:
          currentQuantityRefs.current[submittedItem.productId]?.value ??
          items[index]?.currentQuantityInput ??
          submittedItem.currentQuantity,
      })),
      addedProductIds: addedManualIds,
    });
    const submittedProductIds = submittedItems.map((item) => item.productId);

    try {
      const result = await saveItemsAction({
        ledgerId: data.id,
        storeId: data.storeId,
        closingDate: getKstLedgerDateParam(data.closingDate),
        version: data.version,
        ledgerUpdatedAt: data.updatedAt,
        items: submittedItems,
        lotPrices: submittedLotPrices,
        ...(hqEditReasonRequired ? { reason: hqEditReason } : {}),
      });

      if (!result.ok) {
        if (saveConflict.captureConflict(result)) {
          setFormError(result.error.message);
          toast.error(result.error.message);
          return false;
        }

        const mappedErrors = mapInventorySaveErrors(
          result.error.fieldErrors ?? {},
          submittedProductIds,
          items.map((item) => item.productId),
        );
        setFieldErrors(mappedErrors.fieldErrors);
        setAdjustmentErrors(mappedErrors.adjustmentErrors);
        setFormError(result.error.message);
        if (mappedErrors.firstFocusTarget) {
          focusInventoryError(mappedErrors.firstFocusTarget);
        } else {
          focusFirstError(mappedErrors.fieldErrors);
        }
        toast.error(result.error.message);
        return false;
      }

      setData(result.data);
      setItems(toLineState(result.data));
      setAddedManualIds(new Set());
      pendingFocusTargetRef.current = null;
      pendingFocusOriginRef.current = null;
      notifyLedgerUpdated(result.data);
      setAdjustmentErrors({});
      setSaveReceipt(pendingReceipt.entries);
      setRecentlySavedProductIds(
        new Set(pendingReceipt.entries.map((entry) => entry.productId)),
      );
      setEditingAfterSaveProductIds(new Set());
      setResultMessage(
        pendingReceipt.entries.length > 0
          ? `저장됐습니다. 방금 저장한 재고 ${pendingReceipt.entries.length}건`
          : "저장됐습니다. 변경된 재고가 없습니다.",
      );
      toast.success("재고 정보를 저장했습니다.");
      return true;
    } catch (error: unknown) {
      // 서버 액션 응답 자체를 못 받은 경우(네트워크 끊김·함수 시간 초과)다. 서버가
      // 돌려준 저장 실패와 구분해야 현장 보고만으로 원인을 좁힐 수 있다.
      console.error("[inventory.save] request failed", error);
      const message =
        "서버 응답을 받지 못해 저장되지 않았습니다. 네트워크를 확인한 뒤 다시 저장해 주세요.";
      setFormError(message);
      toast.error(message);
      return false;
    } finally {
      setIsSaving(false);
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await saveCurrentDraft();
  }

  function normalizeNumericInput(value: string) {
    if (value === "" || value === "0") return value;
    // 숫자만 있는 경우 선행 0 제거 (예: "01" → "1", "007" → "7")
    if (/^\d+$/.test(value)) return String(Number(value));
    return value;
  }

  function updateCurrentQuantity(productId: string, value: string) {
    pendingFocusTargetRef.current = null;
    pendingFocusOriginRef.current = null;
    setFieldErrors({});
    setFormError(null);
    setAdjustmentErrors({});
    clearRecentlySavedProduct(productId);
    const normalized = normalizeNumericInput(value);
    setItems((current) =>
      current.map((item) =>
        item.productId === productId
          ? { ...item, currentQuantityInput: normalized }
          : item,
      ),
    );
  }

  function updateManualUnitPrice(productId: string, value: string) {
    pendingFocusTargetRef.current = null;
    pendingFocusOriginRef.current = null;
    setFieldErrors({});
    setFormError(null);
    clearRecentlySavedProduct(productId);
    setItems((current) =>
      current.map((item) =>
        item.productId === productId
          ? { ...item, manualUnitPriceInput: formatKrwInput(value) }
          : item,
      ),
    );
  }

  function updatePlannedUnitPrice(productId: string, value: string) {
    pendingFocusTargetRef.current = null;
    pendingFocusOriginRef.current = null;
    setFieldErrors({});
    setFormError(null);
    clearRecentlySavedProduct(productId);
    setItems((current) =>
      current.map((item) =>
        item.productId === productId
          ? { ...item, plannedUnitPriceInput: formatKrwInput(value) }
          : item,
      ),
    );
  }

  function updateLotPlannedUnitPrice(
    productId: string,
    lotOriginKey: string,
    value: string,
  ) {
    pendingFocusTargetRef.current = null;
    pendingFocusOriginRef.current = null;
    setFieldErrors({});
    setFormError(null);
    clearRecentlySavedProduct(productId);
    setItems((current) =>
      current.map((item) =>
        item.productId === productId
          ? {
              ...item,
              lotPriceInputs: {
                ...item.lotPriceInputs,
                [lotOriginKey]: formatKrwInput(value),
              },
            }
          : item,
      ),
    );
  }

  const visibleProductIds = new Set(items.map((item) => item.productId));
  const availableManualOptions = data.manualProductOptions.filter(
    (option) => !visibleProductIds.has(option.productId),
  );

  function handleAddManualProduct() {
    const selectedProductId = manualProductSelectRef.current?.value ?? "";
    const option = availableManualOptions.find(
      (candidate) => candidate.productId === selectedProductId,
    );

    if (!option) {
      setFormError("추가할 품목을 선택해 주세요.");
      return;
    }

    if (option.source === "HIDDEN_ZERO_STOCK" && option.restoredItem) {
      const line = toRestoredHiddenZeroStockLineState(option.restoredItem);
      setItems((current) => [...current, line]);
    } else {
      const line = toManualLineState(option);
      setItems((current) => [...current, line]);
      setAddedManualIds((current) => new Set(current).add(option.productId));
    }

    if (manualProductSelectRef.current) {
      manualProductSelectRef.current.value = "";
    }
    setActiveCategory(normalizeCategory(option.productCategory));
    window.setTimeout(() => {
      currentQuantityRefs.current[option.productId]?.focus();
    }, 0);
  }

  function handleRemoveManualProduct(productId: string) {
    if (!addedManualIds.has(productId)) {
      return;
    }

    const target = items.find((item) => item.productId === productId);

    setItems((current) =>
      current.filter((item) => item.productId !== productId),
    );
    setAddedManualIds((current) => {
      const next = new Set(current);
      next.delete(productId);
      return next;
    });
    setFieldErrors({});
    setAdjustmentErrors({});
    setFormError(null);
    delete currentQuantityRefs.current[productId];
    delete manualUnitPriceRefs.current[productId];
    delete plannedUnitPriceRefs.current[productId];
    for (const lot of target?.fifoLots ?? []) {
      delete lotPriceRefs.current[lot.lotOriginKey];
    }
    delete reasonRefs.current[productId];
  }

  function updateAdjustmentReason(productId: string, value: string) {
    pendingFocusTargetRef.current = null;
    pendingFocusOriginRef.current = null;
    clearRecentlySavedProduct(productId);
    setAdjustmentErrors((current) => {
      const next = { ...current };
      delete next[productId];
      return next;
    });
    setItems((current) =>
      current.map((item) =>
        item.productId === productId
          ? { ...item, adjustmentReasonInput: value }
          : item,
      ),
    );
  }

  function clearRecentlySavedProduct(productId: string) {
    if (!recentlySavedProductIds.has(productId)) return;

    setRecentlySavedProductIds((current) => {
      const next = new Set(current);
      next.delete(productId);
      return next;
    });
    setEditingAfterSaveProductIds((current) => new Set(current).add(productId));
  }

  function handleQuantityKeyDown(
    event: KeyboardEvent<HTMLInputElement>,
    productId: string,
  ) {
    if (event.key !== "Enter" || event.nativeEvent.isComposing) return;

    event.preventDefault();
    const orderedProductIds = getCategoryItems(activeCategory).map(
      (item) => item.productId,
    );
    const target = getNextInventoryQuantityTarget(
      orderedProductIds,
      productId,
      ROW_PAGE_SIZE,
    );

    if (!target) {
      setQuantityNavigationMessage("마지막 재고 항목입니다.");
      return;
    }

    setQuantityNavigationMessage(null);
    pendingNextQuantityProductIdRef.current = target.productId;
    setCategoryPage(activeCategory, target.page);
    window.setTimeout(() => {
      const input = currentQuantityRefs.current[target.productId];
      if (input && !input.disabled) {
        input.focus();
        pendingNextQuantityProductIdRef.current = null;
      }
    }, 0);
  }

  function openFrozenConversion(item: InventoryLineState) {
    setConversionSourceItem(item);
    setConversionQuantityInput("");
    setConversionError(conversionPreconditionMessage);
  }

  function openConversionCancel(item: InventoryLineState) {
    setConversionCancelItem(item);
    setConversionCancelError(conversionPreconditionMessage);
  }

  function closeConversionCancel() {
    if (isConverting) return;
    setConversionCancelItem(null);
    setConversionCancelError(null);
  }

  async function handleConversionCancel() {
    if (!conversionCancelItem) return;

    if (conversionPreconditionMessage) {
      setConversionCancelError(conversionPreconditionMessage);
      if (!isDirty) hqEditReasonInputRef.current?.focus();
      return;
    }

    setIsConverting(true);
    setConversionCancelError(null);

    try {
      const result = await cancelConversionAction({
        ledgerId: data.id,
        storeId: data.storeId,
        closingDate: getKstLedgerDateParam(data.closingDate),
        version: data.version,
        ledgerUpdatedAt: data.updatedAt,
        sourceProductId: conversionCancelItem.productId,
        ...(hqEditReasonRequired ? { reason: hqEditReason } : {}),
      });

      if (!result.ok) {
        setConversionCancelError(result.error.message);
        toast.error(result.error.message);
        return;
      }

      setData(result.data);
      setItems(toLineState(result.data));
      setAddedManualIds(new Set());
      notifyLedgerUpdated(result.data);
      setResultMessage(
        `${conversionCancelItem.productName} 냉동 전환을 취소했습니다.`,
      );
      setSaveReceipt(null);
      setConversionCancelItem(null);
      toast.success("냉동 전환을 취소했습니다.");
    } finally {
      setIsConverting(false);
    }
  }

  function closeFrozenConversion() {
    if (isConverting) return;
    setConversionSourceItem(null);
    setConversionQuantityInput("");
    setConversionError(null);
  }

  async function handleFrozenConversion() {
    if (!conversionSourceItem) return;

    const quantity = Number(conversionQuantityInput.trim());
    const sourceQuantity =
      getFrozenConversionAvailableQuantity(conversionSourceItem);

    if (isDirty) {
      setConversionError("바꾼 재고를 먼저 저장해 주세요.");
      return;
    }

    if (
      !Number.isFinite(quantity) ||
      quantity <= 0 ||
      !hasAtMostTwoDecimals(quantity) ||
      quantity > sourceQuantity
    ) {
      setConversionError(
        `0보다 크고 현재 재고 ${formatQuantity(sourceQuantity)} 이하로 입력해 주세요.`,
      );
      return;
    }

    if (hqEditReasonRequired && !hqEditReason.trim()) {
      setConversionError("본사 수정 사유를 먼저 입력해 주세요.");
      hqEditReasonInputRef.current?.focus();
      return;
    }

    setIsConverting(true);
    setConversionError(null);

    try {
      const result = await convertInventoryAction({
        ledgerId: data.id,
        storeId: data.storeId,
        closingDate: getKstLedgerDateParam(data.closingDate),
        version: data.version,
        ledgerUpdatedAt: data.updatedAt,
        sourceProductId: conversionSourceItem.productId,
        quantity: conversionQuantityInput,
        ...(hqEditReasonRequired ? { reason: hqEditReason } : {}),
      });

      if (!result.ok) {
        setConversionError(result.error.message);
        toast.error(result.error.message);
        return;
      }

      setData(result.data);
      setItems(toLineState(result.data));
      setAddedManualIds(new Set());
      notifyLedgerUpdated(result.data);
      setResultMessage(
        `${conversionSourceItem.productName} ${formatQuantity(quantity)}를 냉동 재고로 옮겼습니다.`,
      );
      setSaveReceipt(null);
      setConversionSourceItem(null);
      setConversionQuantityInput("");
      toast.success("일부 수량을 냉동 재고로 옮겼습니다.");
    } finally {
      setIsConverting(false);
    }
  }

  function getSystemQuantity(item: InventoryLineState) {
    const quantity = roundQuantity(
      item.previousQuantity +
        item.purchasedQuantity +
        item.conversionInQuantity -
        item.lossQuantity -
        item.conversionOutQuantity,
    );

    return isValidQuantity(quantity) ? quantity : null;
  }

  function formatSignedQuantity(value: number) {
    const prefix = value > 0 ? "+" : "";

    return `${prefix}${formatQuantityValue(value)}`;
  }

  function isAdjustmentNeeded(item: InventoryLineState) {
    // 직접 추가한 신규 행은 기준 재고(0)와의 차이를 "조정"으로 보지 않는다. 첫 입력이므로
    // 일반 저장으로 기록한다.
    if (addedManualIds.has(item.productId)) {
      return false;
    }

    if (isManualFirstInventoryEntry(item)) {
      return false;
    }

    const systemQuantity = getSystemQuantity(item);
    const actualQuantity = parseQuantityInput(
      item.currentQuantityInput,
      item.currentQuantity,
      true,
    );

    return (
      systemQuantity !== null &&
      getInventoryQuantityRelation({
        ...item,
        currentQuantity: actualQuantity,
      }) === "OVERSTOCK"
    );
  }

  async function handleAdjustmentSave(item: InventoryLineState) {
    const reason = hqEditReasonRequired
      ? hqEditReason.trim()
      : item.adjustmentReasonInput.trim();

    setFormError(null);
    setFieldErrors({});
    setAdjustmentErrors((current) => {
      const next = { ...current };
      delete next[item.productId];
      return next;
    });

    // 기준재고 이하(판매)는 단독 조정 대상이 아니다. 서버 왕복 없이 일반 저장으로 안내한다.
    const adjustmentSystemQuantity = getSystemQuantity(item);
    const adjustmentActualQuantity = parseQuantityInput(
      currentQuantityRefs.current[item.productId]?.value ??
        item.currentQuantityInput,
      item.currentQuantity,
      true,
    );

    if (
      adjustmentSystemQuantity !== null &&
      getInventoryQuantityRelation({
        ...item,
        currentQuantity: adjustmentActualQuantity,
      }) === "NORMAL"
    ) {
      const message = notOverstockAdjustmentMessage(adjustmentSystemQuantity);
      const globalIndex = items.findIndex(
        (candidate) => candidate.productId === item.productId,
      );

      if (globalIndex >= 0) {
        setFieldErrors({
          [`items.${globalIndex}.currentQuantity`]: [message],
        });
      }

      setFormError(message);
      toast.error(message);
      return;
    }

    if (!reason) {
      if (hqEditReasonRequired) {
        setFieldErrors({
          reason: ["본사 수정 사유를 입력해 주세요."],
        });
        setFormError("본사 수정 사유를 입력해 주세요.");
      } else {
        setAdjustmentErrors((current) => ({
          ...current,
          [item.productId]: inventoryTerms.adjustmentReasonRequired,
        }));
      }

      window.setTimeout(() => {
        if (hqEditReasonRequired) {
          hqEditReasonInputRef.current?.focus();
          return;
        }

        reasonRefs.current[item.productId]?.focus();
      }, 0);
      return;
    }

    const actualQuantityInput =
      currentQuantityRefs.current[item.productId]?.value ??
      item.currentQuantityInput;

    if (!isAdjustmentQuantityWithinServerContract(actualQuantityInput)) {
      const globalIndex = items.findIndex(
        (candidate) => candidate.productId === item.productId,
      );

      if (globalIndex >= 0) {
        setFieldErrors({
          [`items.${globalIndex}.currentQuantity`]: [
            adjustmentQuantityContractMessage,
          ],
        });
      }

      setFormError(adjustmentQuantityContractMessage);
      toast.error(adjustmentQuantityContractMessage);
      focusInventoryError({
        productId: item.productId,
        currentIndex: globalIndex,
        field: "quantity",
      });
      return;
    }

    setSavingAdjustmentProductId(item.productId);

    try {
      const result = await saveAdjustmentAction({
        ledgerId: data.id,
        storeId: data.storeId,
        closingDate: getKstLedgerDateParam(data.closingDate),
        version: data.version,
        ledgerUpdatedAt: data.updatedAt,
        productId: item.productId,
        actualQuantity: actualQuantityInput,
        reason: hqEditReasonRequired ? hqEditReason : reason,
      });

      if (!result.ok) {
        if (saveConflict.captureConflict(result)) {
          setFormError(result.error.message);
          toast.error(result.error.message);
          return;
        }

        const reasonError = result.error.fieldErrors?.reason?.[0];
        const actualQuantityError =
          result.error.fieldErrors?.actualQuantity?.[0];

        if (reasonError) {
          if (!hqEditReasonRequired) {
            setAdjustmentErrors((current) => ({
              ...current,
              [item.productId]: reasonError,
            }));
          }

          window.setTimeout(() => {
            if (hqEditReasonRequired) {
              hqEditReasonInputRef.current?.focus();
              return;
            }

            reasonRefs.current[item.productId]?.focus();
          }, 0);
        }

        if (actualQuantityError) {
          const globalIndex = items.findIndex(
            (candidate) => candidate.productId === item.productId,
          );

          if (globalIndex >= 0) {
            setFieldErrors((current) => ({
              ...current,
              [`items.${globalIndex}.currentQuantity`]: [actualQuantityError],
            }));
          }

          setActiveCategory(normalizeCategory(item.productCategory));
          window.setTimeout(() => {
            currentQuantityRefs.current[item.productId]?.focus();
          }, 0);
        }

        setFormError(result.error.message);
        toast.error(result.error.message);
        return;
      }

      setData(result.data);
      notifyLedgerUpdated(result.data);
      setItems((current) =>
        mergeAdjustedLineState(result.data, current, item.productId),
      );
      setFieldErrors({});
      setAdjustmentErrors({});
      setResultMessage("고친 내용이 저장됐습니다.");
      toast.success("재고를 고친 이유를 저장했습니다.");
    } catch {
      setFormError("저장에 실패했습니다. 다시 시도해 주세요.");
      toast.error("저장에 실패했습니다. 다시 시도해 주세요.");
    } finally {
      setSavingAdjustmentProductId(null);
    }
  }

  function isLineModified(item: InventoryLineState) {
    const currentQuantity = parseQuantityInput(
      item.currentQuantityInput,
      item.currentQuantity,
      true,
    );

    return (
      currentQuantity !== null && currentQuantity !== item.previousQuantity
    );
  }

  function formatQuantity(value: number | null) {
    if (value === null) {
      return "계산 불가";
    }

    return `${formatQuantityValue(value)}개`;
  }

  function formatOptionalQuantity(value: number | null) {
    return value === null ? "-" : formatQuantity(value);
  }

  function formatCarryoverBasisDate(
    detail: InventoryLineState["previousQuantityDetail"],
  ) {
    if (detail.sourceLedgerClosingDate) {
      return formatDate(detail.sourceLedgerClosingDate);
    }

    if (detail.sourceYearMonth) {
      return `${detail.sourceYearMonth} 기준`;
    }

    return "-";
  }

  function getCarryoverQuantityTimeline(item: InventoryLineState) {
    const detail = item.previousQuantityDetail;
    const basisDate = formatCarryoverBasisDate(detail);
    const currentLedgerDate = formatDate(data.closingDate);
    const rows: {
      label: string;
      date: string;
      quantity: number | null;
      note: string;
    }[] = [];

    if (detail.source === "OPENING_SNAPSHOT") {
      rows.push({
        label: "월초 스냅샷 수량",
        date: basisDate,
        quantity:
          detail.sourceQuantity ??
          detail.sourcePreviousQuantity ??
          detail.resolvedQuantity,
        note: "월초 기준으로 저장된 시작 재고입니다.",
      });
    } else {
      rows.push({
        label: "기준 장부 시작 수량",
        date: basisDate,
        quantity: detail.sourcePreviousQuantity,
        note: "근거 장부가 시작할 때의 재고입니다.",
      });
      rows.push({
        label: "기준 장부 매입 수량",
        date: basisDate,
        quantity: detail.sourcePurchasedQuantity,
        note: "근거 장부에 저장된 매입 수량입니다.",
      });
      rows.push({
        label: "기준 장부 손실 수량",
        date: basisDate,
        quantity: detail.sourceLossQuantity,
        note: "근거 장부에 저장된 손실/폐기 수량입니다.",
      });
      rows.push({
        label: "기준 장부 마감 수량",
        date: basisDate,
        quantity: detail.sourceCurrentQuantity ?? detail.sourceQuantity,
        note: "현재 장부로 넘어온 마감 기준 수량입니다.",
      });

      if (
        detail.sourceQuantity !== null &&
        detail.sourceCurrentQuantity !== null &&
        detail.sourceQuantity !== detail.sourceCurrentQuantity
      ) {
        rows.push({
          label: "기준 장부 표시 수량",
          date: basisDate,
          quantity: detail.sourceQuantity,
          note: "근거 장부 화면에 표시된 재고 수량입니다.",
        });
      }
    }

    rows.push({
      label: "현재 장부 전일재고",
      date: currentLedgerDate,
      quantity: detail.resolvedQuantity,
      note: "현재 재고 입력 화면에 표시되는 이월 수량입니다.",
    });

    return rows;
  }

  function getQuantityDifference(item: InventoryLineState) {
    const systemQuantity = getSystemQuantity(item);
    const actualQuantity = parseQuantityInput(
      item.currentQuantityInput,
      item.currentQuantity,
      true,
    );

    if (systemQuantity === null || actualQuantity === null) {
      return null;
    }

    return systemQuantity - actualQuantity;
  }

  function formatDifference(value: number | null) {
    if (value === null) {
      return "계산 불가";
    }

    if (value < 0) {
      return formatSignedQuantity(value);
    }

    return formatQuantity(value);
  }

  function formatDate(value: string | null) {
    return value ? value.slice(0, 10) : "-";
  }

  function formatSourceLabel(source: InventoryLineState["carryoverSource"]) {
    switch (source) {
      case "PREVIOUS_CLOSED_LEDGER":
        return "직전 본사 마감 장부";
      case "PREVIOUS_SAVED_LEDGER":
        return "직전 저장 장부";
      case "OPENING_SNAPSHOT":
        return "월초 스냅샷";
      case "CONVERSION":
        return "냉동 전환";
      case "MANUAL":
      default:
        return "수동/근거 부족";
    }
  }

  function formatStatusLabel(status: InventoryLineState["carryoverStatus"]) {
    switch (status) {
      case "PREVIOUS_CARRYOVER":
        return "전일 이월";
      case "REVIEW_REQUIRED":
        return "검토 필요";
      case "CARRYOVER_EMPTY":
        return "전날 재고 확인";
      case "CARRYOVER_RECHECK_REQUIRED":
        return "이월 재확인 필요";
      case "OPENING_CARRYOVER":
        return "월초 이월";
      case "POLICY_UNCONFIRMED":
        return "기준 확인 필요";
      case "DATA_INSUFFICIENT":
      default:
        return "데이터 부족";
    }
  }

  function formatLedgerStatus(
    status: InventoryLineState["previousQuantityDetail"]["sourceLedgerStatus"],
  ) {
    switch (status) {
      case "HEADQUARTERS_CLOSED":
        return "본사 마감";
      case "IN_REVIEW":
        return "검토 대기";
      case "IN_PROGRESS":
        return "저장 중";
      case "HOLIDAY":
        return "휴무";
      default:
        return "-";
    }
  }

  function shouldWarnCarryoverDetail(item: InventoryLineState) {
    if (item.carryoverSource === "CONVERSION") return false;

    return [
      "REVIEW_REQUIRED",
      "CARRYOVER_EMPTY",
      "CARRYOVER_RECHECK_REQUIRED",
      "DATA_INSUFFICIENT",
      "POLICY_UNCONFIRMED",
    ].includes(item.previousQuantityDetail.status);
  }

  function getSourceBadges(item: InventoryLineState) {
    const badges: {
      label: string;
      detail: string;
      className?: string;
    }[] = [];

    if (item.carryoverSource === "CONVERSION") {
      badges.push({
        label: "냉동 전환",
        detail: `생물 재고에서 냉동으로 옮긴 수량입니다. 전환 입고 ${formatQuantity(item.conversionInQuantity)}.`,
        className:
          "border-sky-600 text-sky-700 dark:border-sky-400 dark:text-sky-300",
      });

      return badges;
    }

    // 직접 추가했지만 미저장인 행은 "이월 공백"(0 오해) 대신 "직접 입력·근거 없음"으로
    // 표시한다. 추가 후보는 당일 매입/손실이 없는 품목뿐이라 다른 배지는 붙지 않는다.
    if (
      addedManualIds.has(item.productId) ||
      isManualFirstInventoryEntry(item)
    ) {
      badges.push({
        label: "직접 입력",
        detail:
          "직접 추가한 품목입니다. 전일/매입/손실 근거가 없으니 실제 재고를 직접 입력해 주세요. 입력 전에는 저장되지 않습니다.",
        className:
          "border-slate-500 text-slate-700 dark:border-slate-400 dark:text-slate-300",
      });

      return badges;
    }

    switch (item.carryoverStatus) {
      case "PREVIOUS_CARRYOVER":
        badges.push({
          label: "전일 이월",
          detail: `직전 본사 마감 장부의 당일재고 후보입니다. 전일재고 ${formatQuantity(item.previousQuantity)}.`,
          className:
            "border-blue-600 text-blue-700 dark:border-blue-400 dark:text-blue-300",
        });
        break;
      case "REVIEW_REQUIRED":
        badges.push({
          label: "검토 필요",
          detail: `직전 저장 장부의 당일재고 후보입니다. 본사 마감 전 값이므로 확인이 필요합니다. 전일재고 ${formatQuantity(item.previousQuantity)}.`,
          className:
            "border-amber-600 text-amber-700 dark:border-amber-400 dark:text-amber-300",
        });
        break;
      case "CARRYOVER_EMPTY":
        badges.push({
          label: "전날 재고 확인",
          detail:
            "전날 남은 재고 기록이 없어 0으로 표시됩니다. 실제 재고가 있으면 수량을 직접 입력해 주세요.",
          className:
            "border-rose-600 text-rose-700 dark:border-rose-400 dark:text-rose-300",
        });
        break;
      case "CARRYOVER_RECHECK_REQUIRED":
        badges.push({
          label: "이월 재확인 필요",
          detail:
            "마감 또는 정정으로 이월 기준이 바뀔 수 있습니다. 기존 입력값은 자동으로 덮어쓰지 않습니다.",
          className:
            "border-orange-600 text-orange-700 dark:border-orange-400 dark:text-orange-300",
        });
        break;
      case "OPENING_CARRYOVER":
        badges.push({
          label: "월초 이월",
          detail: `월초 재고 스냅샷에서 넘어온 품목입니다. 전일재고 ${formatQuantity(item.previousQuantity)}.`,
          className:
            "border-sky-600 text-sky-700 dark:border-sky-400 dark:text-sky-300",
        });
        break;
      case "POLICY_UNCONFIRMED":
        badges.push({
          label: "기준 확인 필요",
          detail:
            "30%단가 같은 정책 미정 항목은 이 화면에서 계산하지 않습니다. 재고 근거는 선입선출(FIFO) 기준으로 추적합니다.",
          className:
            "border-purple-600 text-purple-700 dark:border-purple-400 dark:text-purple-300",
        });
        break;
      case "DATA_INSUFFICIENT":
      default:
        badges.push({
          label: "데이터 부족",
          detail:
            "이월 기준 데이터가 부족합니다. 0이나 정상값으로 확정하지 말고 근거를 확인해 주세요.",
          className:
            "border-slate-500 text-slate-700 dark:border-slate-400 dark:text-slate-300",
        });
        break;
    }

    if (item.purchasedQuantity > 0) {
      badges.push({
        label: "오늘 매입",
        detail: `1단계 매입에 저장된 수량입니다. 매입 ${formatQuantity(item.purchasedQuantity)}.`,
        className:
          "border-emerald-600 text-emerald-700 dark:border-emerald-400 dark:text-emerald-300",
      });
    }

    if (item.lossQuantity > 0) {
      const lossDetail = hasSensitiveInventoryAmounts(item)
        ? ` 손실 ${formatQuantity(item.lossQuantity)}, 손실액 ${formatKrw(item.lossAmount)}.`
        : ` 손실 ${formatQuantity(item.lossQuantity)}.`;

      badges.push({
        label: "오늘 손실",
        detail: `손실/폐기 입력에 저장된 수량입니다.${lossDetail}`,
        className:
          "border-amber-600 text-amber-700 dark:border-amber-400 dark:text-amber-300",
      });
    }

    return badges;
  }

  function renderBadgeWithTooltip({
    label,
    detail,
    className,
  }: {
    label: string;
    detail: string;
    className?: string;
  }) {
    return (
      <Tooltip key={`${label}-${detail}`}>
        <TooltipTrigger asChild>
          <span
            tabIndex={0}
            aria-label={`${label}: ${detail}`}
            className="inline-flex outline-none"
          >
            <Badge
              variant="outline"
              className={`text-[10px] ${className ?? ""}`}
            >
              {label}
            </Badge>
          </span>
        </TooltipTrigger>
        <TooltipContent side="top" className="max-w-64 leading-relaxed">
          {detail}
        </TooltipContent>
      </Tooltip>
    );
  }

  const dailySalesQuantityHelp = inventoryTerms.dailySalesQuantityHelp;

  function renderEntryBlockDialog() {
    if (!entryBlock) {
      return null;
    }

    return (
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) {
            setEntryBlock(null);
          }
        }}
      >
        <DialogContent
          className="sm:max-w-md"
          onCloseAutoFocus={(event) => {
            // "입력하러 가기"로 닫으면 대상 입력칸으로 포커스가 가야 한다. Radix가
            // 저장 버튼으로 포커스를 되돌리면 pending 포커스 가드(activeElement 비교)에
            // 걸려 이동이 취소되므로, 대기 중인 대상이 있을 때만 복원을 막는다.
            if (pendingFocusTargetRef.current) {
              event.preventDefault();
            }
          }}
        >
          <DialogHeader>
            <DialogTitle>{entryBlock.title}</DialogTitle>
            <DialogDescription>{entryBlock.description}</DialogDescription>
          </DialogHeader>
          <ul className="max-h-64 overflow-y-auto text-sm">
            {/* 같은 품목명·규격이 서로 다른 productId로 존재할 수 있어 라벨은 key로 못 쓴다. */}
            {entryBlock.itemLabels.map((label, index) => (
              <li key={index} className="border-b py-1.5 last:border-0">
                {label}
              </li>
            ))}
          </ul>
          <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
            <Button
              type="button"
              variant="outline"
              className="min-h-11"
              onClick={() => setEntryBlock(null)}
            >
              닫기
            </Button>
            <Button
              type="button"
              className="min-h-11"
              onClick={() => {
                focusInventoryError(entryBlock.focus);
                setEntryBlock(null);
              }}
            >
              입력하러 가기
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    );
  }

  function renderCarryoverDetailDialog() {
    if (!selectedCarryoverItem) {
      return null;
    }

    const detail = selectedCarryoverItem.previousQuantityDetail;
    const timelineRows = getCarryoverQuantityTimeline(selectedCarryoverItem);
    const basisLabel =
      detail.source === "OPENING_SNAPSHOT" ? "기준월" : "기준일";
    const basisDate = formatCarryoverBasisDate(detail);
    const summaryRows = [
      ["출처", formatSourceLabel(detail.source)],
      ["상태", formatStatusLabel(detail.status)],
      [basisLabel, basisDate],
      ["근거 장부 상태", formatLedgerStatus(detail.sourceLedgerStatus)],
    ];

    return (
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) {
            setSelectedCarryoverItem(null);
          }
        }}
      >
        <DialogContent className="h-[min(90vh,42rem)] grid-rows-[auto_minmax(0,1fr)] overflow-hidden p-0 sm:max-w-2xl">
          <DialogHeader className="px-4 pt-4 pr-12 pb-3">
            <DialogTitle>{inventoryTerms.carryoverHistoryTitle}</DialogTitle>
            <DialogDescription>
              {selectedCarryoverItem.productName} 전일재고가 어느 날짜의 몇
              개에서 넘어왔는지 확인합니다.
            </DialogDescription>
          </DialogHeader>
          <div className="min-h-0 overflow-y-auto overscroll-contain px-4 pb-4">
            <div className="grid gap-4">
              {shouldWarnCarryoverDetail(selectedCarryoverItem) ? (
                <p className="text-destructive border-destructive/30 bg-destructive/10 rounded-md border px-3 py-2 text-sm">
                  이 값은 확정값이 아니라 확인이 필요한 후보입니다.
                </p>
              ) : null}
              <section className="bg-muted/30 grid gap-3 rounded-md border p-3 sm:grid-cols-[1fr_auto] sm:items-center">
                <div className="grid gap-1">
                  <p className="text-muted-foreground text-xs">
                    현재 장부 전일재고
                  </p>
                  <p className="text-2xl font-semibold tabular-nums">
                    {formatQuantity(detail.resolvedQuantity)}
                  </p>
                  <p className="text-muted-foreground text-sm">
                    {formatDate(data.closingDate)} 재고 입력에 표시되는 수량
                  </p>
                </div>
                <Badge variant="outline" className="w-fit">
                  {formatStatusLabel(detail.status)}
                </Badge>
              </section>
              <p className="text-muted-foreground text-sm">{detail.message}</p>
              <dl className="grid grid-cols-[6.5rem_1fr] gap-x-3 gap-y-2 text-sm">
                {summaryRows.map(([label, value]) => (
                  <div key={label} className="contents">
                    <dt className="text-muted-foreground">{label}</dt>
                    <dd className="font-medium tabular-nums">{value}</dd>
                  </div>
                ))}
              </dl>
              <section className="grid gap-2">
                <h3 className="text-sm font-semibold">날짜별 수량 흐름</h3>
                <div className="overflow-hidden rounded-md border">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead scope="col">구분</TableHead>
                        <TableHead scope="col" className="w-28">
                          날짜
                        </TableHead>
                        <TableHead scope="col" className="w-24 text-right">
                          수량
                        </TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {timelineRows.map((row) => (
                        <TableRow key={`${row.label}-${row.date}`}>
                          <TableCell>
                            <div className="grid gap-0.5">
                              <span className="font-medium">{row.label}</span>
                              <span className="text-muted-foreground text-xs">
                                {row.note}
                              </span>
                            </div>
                          </TableCell>
                          <TableCell className="tabular-nums">
                            {row.date}
                          </TableCell>
                          <TableCell className="text-right font-medium tabular-nums">
                            {formatOptionalQuantity(row.quantity)}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              </section>
              {detail.history.length > 0 ? (
                <section className="grid gap-2">
                  <div className="flex flex-col gap-0.5 sm:flex-row sm:items-end sm:justify-between">
                    <h3 className="text-sm font-semibold">
                      이전 날짜 재고 이력
                    </h3>
                    <p className="text-muted-foreground text-xs tabular-nums">
                      최근 {detail.history.length}일
                    </p>
                  </div>
                  <div className="max-h-[18rem] overflow-auto overscroll-contain rounded-md border">
                    <Table className="min-w-[620px]">
                      <TableHeader className="bg-background sticky top-0 z-10">
                        <TableRow>
                          <TableHead scope="col" className="w-28">
                            날짜
                          </TableHead>
                          <TableHead scope="col" className="w-28">
                            상태
                          </TableHead>
                          <TableHead scope="col" className="w-24 text-right">
                            전일
                          </TableHead>
                          <TableHead scope="col" className="w-24 text-right">
                            매입
                          </TableHead>
                          <TableHead scope="col" className="w-24 text-right">
                            손실
                          </TableHead>
                          <TableHead scope="col" className="w-24 text-right">
                            마감
                          </TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {detail.history.map((row) => (
                          <TableRow key={row.ledgerId}>
                            <TableCell className="tabular-nums">
                              {formatDate(row.closingDate)}
                            </TableCell>
                            <TableCell>
                              {formatLedgerStatus(row.ledgerStatus)}
                            </TableCell>
                            <TableCell className="text-right tabular-nums">
                              {formatQuantity(row.previousQuantity)}
                            </TableCell>
                            <TableCell className="text-right tabular-nums">
                              {formatQuantity(row.purchasedQuantity)}
                            </TableCell>
                            <TableCell className="text-right tabular-nums">
                              {formatOptionalQuantity(row.lossQuantity)}
                            </TableCell>
                            <TableCell className="text-right font-medium tabular-nums">
                              {formatOptionalQuantity(
                                row.currentQuantity ?? row.quantity,
                              )}
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                </section>
              ) : null}
            </div>
          </div>
        </DialogContent>
      </Dialog>
    );
  }

  // 남아있는 재고(기준재고) 클릭 → FIFO 매입 이력 팝업.
  // 입고일·단가는 공통 표시하고, 원금액·잔액은 본사에만 표시한다.
  function renderFifoLotHistoryDialog() {
    if (!selectedFifoLotItem) {
      return null;
    }

    const item = selectedFifoLotItem;

    return (
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) {
            setSelectedFifoLotItem(null);
          }
        }}
      >
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{inventoryTerms.fifoLotHistoryTitle}</DialogTitle>
            <DialogDescription>
              {item.productName} · {inventoryTerms.fifoLotHistoryDescription}
            </DialogDescription>
          </DialogHeader>
          {item.fifoLots.length === 0 ? (
            <p className="text-muted-foreground py-8 text-center text-sm">
              {inventoryTerms.fifoLotEmpty}
            </p>
          ) : (
            <div className="max-h-[28rem] overflow-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{inventoryTerms.fifoLotSource}</TableHead>
                    <TableHead>{inventoryTerms.fifoLotPurchaseDate}</TableHead>
                    <TableHead className="text-right">
                      {inventoryTerms.fifoLotUnitPrice}
                    </TableHead>
                    <TableHead className="text-right">
                      {inventoryTerms.fifoLotOriginalQuantity}
                    </TableHead>
                    <TableHead className="text-right">
                      {inventoryTerms.fifoLotConsumedQuantity}
                    </TableHead>
                    <TableHead className="text-right">
                      {inventoryTerms.fifoLotRemainingQuantity}
                    </TableHead>
                    {hasSensitiveInventoryAmounts(item) ? (
                      <TableHead className="text-right">
                        {inventoryTerms.fifoLotRemainingAmount}
                      </TableHead>
                    ) : null}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {hasSensitiveInventoryAmounts(item)
                    ? item.fifoLots.map((lot) => (
                        <TableRow key={`${lot.sortOrder}-${lot.sourceType}`}>
                          <TableCell>
                            {fifoLotSourceLabels[lot.sourceType]}
                          </TableCell>
                          <TableCell className="tabular-nums">
                            {formatDate(
                              lot.sourceBusinessDate ?? lot.purchaseDate,
                            )}
                          </TableCell>
                          <TableCell className="text-right tabular-nums">
                            {formatKrw(lot.unitPrice)}
                          </TableCell>
                          <TableCell className="text-right tabular-nums">
                            {formatQuantity(lot.originalQuantity)}
                          </TableCell>
                          <TableCell className="text-right tabular-nums">
                            {formatQuantity(lot.consumedQuantity)}
                          </TableCell>
                          <TableCell className="text-right font-medium tabular-nums">
                            {formatQuantity(lot.remainingQuantity)}
                          </TableCell>
                          <TableCell className="text-right font-medium tabular-nums">
                            {formatKrw(lot.remainingAmount)}
                          </TableCell>
                        </TableRow>
                      ))
                    : item.fifoLots.map((lot) => (
                        <TableRow key={`${lot.sortOrder}-${lot.sourceType}`}>
                          <TableCell>
                            {fifoLotSourceLabels[lot.sourceType]}
                          </TableCell>
                          <TableCell className="tabular-nums">
                            {formatDate(
                              lot.sourceBusinessDate ?? lot.purchaseDate,
                            )}
                          </TableCell>
                          <TableCell className="text-right tabular-nums">
                            {formatKrw(lot.unitPrice)}
                          </TableCell>
                          <TableCell className="text-right tabular-nums">
                            {formatQuantity(lot.originalQuantity)}
                          </TableCell>
                          <TableCell className="text-right tabular-nums">
                            {formatQuantity(lot.consumedQuantity)}
                          </TableCell>
                          <TableCell className="text-right font-medium tabular-nums">
                            {formatQuantity(lot.remainingQuantity)}
                          </TableCell>
                        </TableRow>
                      ))}
                </TableBody>
              </Table>
            </div>
          )}
        </DialogContent>
      </Dialog>
    );
  }

  function renderInventorySearch() {
    const matches = findInventorySearchMatches(items, inventorySearch);

    return (
      <div
        className="relative"
        // 검색 밖을 누르면 결과창을 닫아 아래 행 클릭을 가리지 않는다.
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) {
            setInventorySearch("");
          }
        }}
      >
        <label htmlFor="inventory-search" className="sr-only">
          재고 품목 검색
        </label>
        <SearchIcon
          aria-hidden
          className="text-muted-foreground pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2"
        />
        <Input
          id="inventory-search"
          type="search"
          autoComplete="off"
          placeholder="품목명·규격으로 재고 찾기"
          value={inventorySearch}
          onChange={(event) => setInventorySearch(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              if (matches[0]) jumpToInventoryItem(matches[0].productId);
            } else if (event.key === "Escape") {
              setInventorySearch("");
            }
          }}
          className="h-11 pl-9"
        />
        {inventorySearch.trim() ? (
          <ul
            aria-label="재고 검색 결과"
            className="bg-popover text-popover-foreground absolute inset-x-0 top-full z-30 mt-1 max-h-72 overflow-y-auto rounded-md border shadow-md"
          >
            {matches.length === 0 ? (
              <li className="text-muted-foreground px-3 py-2 text-sm">
                일치하는 품목이 없습니다.
              </li>
            ) : (
              matches.map((item) => (
                <li key={item.productId}>
                  <button
                    type="button"
                    // 입력칸 포커스를 유지해 blur로 결과창이 먼저 닫히지 않게 한다.
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => jumpToInventoryItem(item.productId)}
                    className="hover:bg-muted flex min-h-11 w-full items-center gap-2 px-3 text-left text-sm"
                  >
                    <span className="font-medium">{item.productName}</span>
                    {item.productSpec ? (
                      <span className="text-muted-foreground text-xs">
                        {item.productSpec}
                      </span>
                    ) : null}
                    <Badge variant="secondary" className="ml-auto">
                      {item.productCategory}
                    </Badge>
                  </button>
                </li>
              ))
            )}
          </ul>
        ) : null}
      </div>
    );
  }

  function renderRows(category: string) {
    const visibleItems = getCategoryItems(category);
    const normalizedCategory = normalizeCategory(category);
    const page = getCategoryPage(normalizedCategory);
    const pagedItems =
      visibleItems.length > ROW_PAGING_THRESHOLD
        ? visibleItems.slice((page - 1) * ROW_PAGE_SIZE, page * ROW_PAGE_SIZE)
        : visibleItems;

    if (visibleItems.length === 0) {
      return (
        <TableRow className="lg:col-span-2">
          <TableCell className="text-muted-foreground h-24 text-center">
            표시할 품목이 없습니다.
          </TableCell>
        </TableRow>
      );
    }

    const pageOffset =
      visibleItems.length > ROW_PAGING_THRESHOLD
        ? (page - 1) * ROW_PAGE_SIZE
        : 0;

    return pagedItems.map((item, pagedIndex) => {
      const rowNumber = pageOffset + pagedIndex + 1;
      const globalIndex = items.findIndex(
        (candidate) => candidate.productId === item.productId,
      );
      const quantityError =
        fieldErrors[`items.${globalIndex}.currentQuantity`]?.[0];
      const unitPriceError = fieldErrors[`items.${globalIndex}.unitPrice`]?.[0];
      const plannedUnitPriceError =
        fieldErrors[`items.${globalIndex}.plannedUnitPrice`]?.[0];
      const plannedUnitPriceRaw = toRawKrwInputValue(
        item.plannedUnitPriceInput,
      );
      const plannedUnitPrice =
        plannedUnitPriceRaw === "" ? null : Number(plannedUnitPriceRaw);
      const plannedMargin = formatPlannedMarginRate(
        calculatePlannedMarginRate(
          item.purchasePrice?.unitPrice ?? null,
          plannedUnitPrice,
        ),
      );
      const lotPriceEntries = getInventoryLotPriceEntries(item);
      const latestArrivalDate = getLatestInventoryArrivalDate(item);
      const fallbackUnitPriceSummary = item.purchasePrice
        ? item.purchasePrice.kind === "AVERAGE"
          ? `재고 평균단가 · 당일 · ${formatKrw(item.purchasePrice.unitPrice)}/1박스`
          : item.purchasePrice.kind === "OPENING"
            ? `월초 재고단가 · ${item.purchasePrice.yearMonth} · ${formatKrw(item.purchasePrice.unitPrice)}/1박스`
            : item.purchasePrice.kind === "CARRYOVER"
              ? `이월 재고단가 · ${item.purchasePrice.businessDate} · ${formatKrw(item.purchasePrice.unitPrice)}/1박스`
              : `${item.purchasePrice.kind === "TODAY" ? "당일" : "최근"} 매입단가 · ${item.purchasePrice.businessDate} · ${formatKrw(item.purchasePrice.unitPrice)}/1박스`
        : "단가 근거 없음";
      const modified = isLineModified(item) || item.isModified;
      const recentlySaved = recentlySavedProductIds.has(item.productId);
      const editingAfterSave = editingAfterSaveProductIds.has(item.productId);
      const adjusted = Boolean(item.adjustment);
      const adjustmentNeeded = !adjusted && isAdjustmentNeeded(item);
      const systemQuantity = getSystemQuantity(item);
      const quantityDifference = getQuantityDifference(item);
      const reasonError = adjustmentErrors[item.productId];
      const isSavingThisAdjustment =
        savingAdjustmentProductId === item.productId;
      const sourceBadges = getSourceBadges(item);
      const adjustmentActionLabel = adjusted ? "조정 수정" : "조정 저장";
      const adjustmentButtonLabel = `${item.productName} 고친 이유 저장`;
      const adjustmentAmountPolicyUnconfirmed =
        item.adjustment?.amountStatus === "POLICY_UNCONFIRMED";
      const frozenConversionQuantity =
        getFrozenConversionAvailableQuantity(item);
      const isConversionBlockedByStatus = !isLedgerEditable(data.status);
      // 당일재고를 아직 저장하지 않았어도 기준재고가 있으면 버튼을 연다.
      // 저장하지 않은 수정과 본사 수정 사유는 버튼을 막지 않고, 옮길 때 안내한다.
      const frozenConversionDisabled =
        isSaving ||
        isConverting ||
        isAdjustmentSavePending ||
        isConversionBlockedByStatus ||
        frozenConversionQuantity <= 0;
      const frozenConversionHint = isConversionBlockedByStatus
        ? data.status === "HEADQUARTERS_CLOSED"
          ? "본사 마감된 장부에서는 냉동 전환할 수 없습니다."
          : "휴무 장부에서는 냉동 전환할 수 없습니다."
        : frozenConversionQuantity <= 0
          ? "옮길 생물 재고가 없습니다."
          : originalEditBlockedMessage;

      // 품목당 1행(<tr>)을 유지해 입력 포커스와 테스트 범위를 섞지 않는다.
      // tbody가 행을 순서대로 2열에 놓으므로 화면과 Enter 이동 순서도 같다.
      return (
        <TableRow
          key={item.productId}
          aria-label={`${item.productName} 재고 행${modified ? ", 수정됨" : ""}${recentlySaved ? ", 방금 저장됨" : ""}${editingAfterSave ? ", 수정 중" : ""}${adjusted ? ", 고침 완료" : ""}`}
          data-focused={focusedProductId === item.productId || undefined}
          className={cn(
            "h-full min-w-0 transition-colors lg:odd:border-r",
            (modified || adjusted) && "border-primary bg-primary/5 border-l-4",
            // 편집 중인 행: 강한 ring + 배경으로 "지금 이 행"임을 분명히 한다.
            // 모든 카드가 비슷해 포커스 이동 시 어디로 갔는지 헷갈리던 문제 해결.
            focusedProductId === item.productId &&
              "ring-primary bg-primary/10 relative z-10 rounded-sm shadow-sm ring-2 ring-inset",
          )}
        >
          <TableCell className="flex min-w-0 flex-1 p-3 align-top whitespace-normal">
            <div className="flex min-w-0 flex-1 flex-col gap-2.5">
              {/* 1줄: 행 번호 + 품목명 + 규격 + 상태 뱃지 */}
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span
                  aria-hidden
                  className="text-muted-foreground bg-muted inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded px-1 text-xs font-medium tabular-nums"
                >
                  {rowNumber}
                </span>
                <span className="min-w-0 font-medium break-words">
                  {item.productName}
                </span>
                {item.productSpec ? (
                  <span className="text-muted-foreground text-xs">
                    {item.productSpec}
                  </span>
                ) : null}
                <Badge variant="secondary">{item.productCategory}</Badge>
                <div className="flex flex-wrap gap-1">
                  {modified ? (
                    <Badge
                      variant="outline"
                      className="border-primary text-primary"
                    >
                      수정됨
                    </Badge>
                  ) : null}
                  {recentlySaved ? (
                    <Badge
                      variant="outline"
                      className="border-emerald-600 text-emerald-700 dark:border-emerald-400 dark:text-emerald-300"
                    >
                      방금 저장됨
                    </Badge>
                  ) : null}
                  {editingAfterSave ? (
                    <Badge
                      variant="outline"
                      className="border-amber-600 text-amber-700 dark:border-amber-400 dark:text-amber-300"
                    >
                      수정 중
                    </Badge>
                  ) : null}
                  {adjustmentNeeded && systemQuantity !== null
                    ? renderBadgeWithTooltip({
                        label: "고칠 내용 있음",
                        detail: describeAdjustmentReason(
                          systemQuantity,
                          parseQuantityInput(
                            item.currentQuantityInput,
                            item.currentQuantity,
                            true,
                          ) ?? systemQuantity,
                          item.lossQuantity,
                        ),
                        className:
                          "border-amber-600 text-amber-700 dark:border-amber-400 dark:text-amber-300",
                      })
                    : null}
                  {adjusted
                    ? renderBadgeWithTooltip({
                        label: "고침 완료",
                        detail: item.adjustment
                          ? `바꾼 이유가 저장됐습니다. 바뀐 수량 ${formatSignedQuantity(item.adjustment.differenceQuantity)}.`
                          : "바꾼 이유가 저장됐습니다.",
                        className:
                          "border-emerald-600 text-emerald-700 dark:border-emerald-400 dark:text-emerald-300",
                      })
                    : null}
                  {sourceBadges.map(renderBadgeWithTooltip)}
                </div>
                <div className="ml-auto flex shrink-0 items-center gap-1">
                  {addedManualIds.has(item.productId) ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label={`${item.productName} 추가 행 제거`}
                      onClick={() => handleRemoveManualProduct(item.productId)}
                      disabled={isSaving || isAdjustmentSavePending}
                      className="h-9 w-9"
                    >
                      <Trash2Icon aria-hidden className="size-4" />
                    </Button>
                  ) : null}
                </div>
              </div>

              {lotPriceEntries.length > 0 ? (
                <div
                  aria-label={`${item.productName} 입고분별 판매가`}
                  className="space-y-2 text-xs tabular-nums"
                >
                  <p className="text-foreground font-medium">입고분별 판매가</p>
                  {lotPriceEntries.map((entry) => {
                    const inputValue =
                      item.lotPriceInputs[entry.lotOriginKey] ?? "";
                    const rawValue = toRawKrwInputValue(inputValue);
                    const salePrice = rawValue === "" ? null : Number(rawValue);
                    const margin = formatPlannedMarginRate(
                      calculatePlannedMarginRate(entry.unitPrice, salePrice),
                    );
                    const sourceLabel =
                      entry.plannedUnitPriceSource === "CARRYOVER"
                        ? "전날 값"
                        : entry.plannedUnitPriceSource === "LEGACY_PRODUCT"
                          ? "기존 품목값"
                          : entry.plannedUnitPriceSource === "CURRENT"
                            ? "오늘 값"
                            : "미입력";

                    return (
                      <div
                        key={entry.key}
                        className="bg-muted/40 grid min-w-0 gap-2 rounded-md p-2 sm:grid-cols-[minmax(0,1fr)_8rem_7rem] sm:items-end"
                      >
                        <div className="text-muted-foreground leading-5">
                          <p className="text-foreground font-medium">
                            {entry.arrivalLabel}
                          </p>
                          <p>
                            매입 {formatKrw(entry.unitPrice)} · 남음{" "}
                            {formatQuantity(entry.remainingQuantity)} · 판매{" "}
                            {formatQuantity(entry.soldQuantity)} · 손실{" "}
                            {formatQuantity(entry.lossQuantity)}
                            {entry.conversionOutQuantity > 0
                              ? ` · 냉동 전환 ${formatQuantity(entry.conversionOutQuantity)}`
                              : ""}
                          </p>
                        </div>
                        {plannedUnitPriceEditable ? (
                          <Field className="gap-1">
                            <FieldLabel
                              htmlFor={`inventory-lot-price-${entry.lotOriginKey}`}
                            >
                              판매가
                            </FieldLabel>
                            <Input
                              id={`inventory-lot-price-${entry.lotOriginKey}`}
                              ref={(node) => {
                                lotPriceRefs.current[entry.lotOriginKey] = node;
                              }}
                              aria-label={`${item.productName} ${entry.arrivalLabel} 판매가`}
                              inputMode="numeric"
                              autoComplete="off"
                              value={inputValue}
                              onChange={(event) =>
                                updateLotPlannedUnitPrice(
                                  item.productId,
                                  entry.lotOriginKey,
                                  event.currentTarget.value,
                                )
                              }
                              disabled={
                                isSaving || isClosed || isAdjustmentSavePending
                              }
                              className="h-11 tabular-nums"
                            />
                          </Field>
                        ) : (
                          <div>
                            <p className="text-muted-foreground">판매가</p>
                            <p className="text-foreground font-medium">
                              {entry.plannedUnitPrice === null
                                ? "미입력"
                                : formatKrw(entry.plannedUnitPrice)}
                            </p>
                          </div>
                        )}
                        <div>
                          <p className="text-muted-foreground">마진율</p>
                          <p className="text-foreground font-medium">
                            {margin}
                          </p>
                          <p className="text-muted-foreground">{sourceLabel}</p>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <p className="text-muted-foreground text-xs tabular-nums">
                  {fallbackUnitPriceSummary}
                </p>
              )}

              {/* 2줄: 전일→기준 흐름 요약 (한 줄, 행 높이 고정) */}
              <div className="text-muted-foreground flex flex-wrap items-center gap-x-3 gap-y-1 text-xs tabular-nums">
                <span>
                  {inventoryTerms.previousStock}{" "}
                  <Button
                    type="button"
                    variant="link"
                    size="sm"
                    aria-label={`${item.productName} 전일재고 이력 보기`}
                    onClick={() => setSelectedCarryoverItem(item)}
                    className="text-foreground h-auto p-0 align-baseline font-medium tabular-nums"
                  >
                    {formatQuantityValue(item.previousQuantity)}
                  </Button>
                </span>
                <span>
                  {inventoryTerms.purchase}{" "}
                  <span className="text-foreground font-medium">
                    {formatQuantityValue(item.purchasedQuantity)}
                  </span>
                </span>
                <span>
                  {inventoryTerms.loss}{" "}
                  <span className="text-foreground font-medium">
                    {formatQuantityValue(item.lossQuantity)}
                  </span>
                  {hasSensitiveInventoryAmounts(item) && item.lossQuantity > 0
                    ? ` (${formatKrw(item.lossAmount)})`
                    : ""}
                </span>
                {item.conversionInQuantity > 0 ? (
                  <span className="text-sky-700 dark:text-sky-300">
                    전환 입고 +
                    <span className="font-medium">
                      {formatQuantityValue(item.conversionInQuantity)}
                    </span>
                  </span>
                ) : null}
                {item.conversionOutQuantity > 0 ? (
                  <span className="text-sky-700 dark:text-sky-300">
                    전환 출고 -
                    <span className="font-medium">
                      {formatQuantityValue(item.conversionOutQuantity)}
                    </span>
                  </span>
                ) : null}
                <span>
                  마지막 입고일{" "}
                  <span className="text-foreground font-medium">
                    {latestArrivalDate
                      ? formatDate(latestArrivalDate)
                      : "계산 불가"}
                  </span>
                </span>
                <span aria-hidden>→</span>
                <span>
                  {inventoryTerms.baselineStock}{" "}
                  <Button
                    type="button"
                    variant="link"
                    size="sm"
                    aria-label={`${item.productName} FIFO 매입 이력 보기`}
                    onClick={() => setSelectedFifoLotItem(item)}
                    className="text-foreground h-auto p-0 align-baseline font-medium tabular-nums"
                  >
                    {formatQuantity(systemQuantity)}
                  </Button>
                </span>
              </div>

              {/* 3줄: 당일재고 입력 + 재고 차이 */}
              <div className="flex flex-wrap items-end gap-3">
                <div className="flex flex-col gap-1">
                  <label
                    htmlFor={`inventory-quantity-${item.productId}`}
                    className="text-muted-foreground text-xs"
                  >
                    {inventoryTerms.currentStock}
                  </label>
                  <Input
                    id={`inventory-quantity-${item.productId}`}
                    ref={(node) => {
                      currentQuantityRefs.current[item.productId] = node;
                    }}
                    aria-label={`${item.productName} 당일재고`}
                    aria-invalid={Boolean(quantityError)}
                    aria-describedby={
                      quantityError
                        ? `inventory-quantity-${item.productId}-error`
                        : undefined
                    }
                    inputMode="decimal"
                    autoComplete="off"
                    placeholder={
                      requiresCurrentQuantityEntry(item)
                        ? "입력 필요"
                        : undefined
                    }
                    value={item.currentQuantityInput}
                    onFocus={(event) => {
                      setFocusedProductId(item.productId);
                      // block: "nearest"는 입력칸이 화면 밖일 때만 스크롤한다.
                      // "center"는 이미 보이는 행도 화면 중앙으로 끌어와 "왜
                      // 움직였지?" 하는 혼란을 줬다.
                      event.currentTarget.scrollIntoView({
                        block: "nearest",
                        inline: "nearest",
                      });
                    }}
                    onBlur={() =>
                      setFocusedProductId((current) =>
                        current === item.productId ? null : current,
                      )
                    }
                    onChange={(event) =>
                      updateCurrentQuantity(
                        item.productId,
                        event.currentTarget.value,
                      )
                    }
                    onKeyDown={(event) =>
                      handleQuantityKeyDown(event, item.productId)
                    }
                    disabled={isSaving || isClosed || isAdjustmentSavePending}
                    className="h-11 w-24 tabular-nums"
                  />
                </div>
                {addedManualIds.has(item.productId) ? (
                  <Field
                    data-invalid={Boolean(unitPriceError)}
                    className="w-auto gap-1"
                  >
                    <FieldLabel
                      htmlFor={`inventory-unit-price-${item.productId}`}
                    >
                      매입단가
                    </FieldLabel>
                    <Input
                      id={`inventory-unit-price-${item.productId}`}
                      ref={(node) => {
                        manualUnitPriceRefs.current[item.productId] = node;
                      }}
                      aria-label={`${item.productName} 매입단가`}
                      aria-invalid={Boolean(unitPriceError)}
                      aria-describedby={
                        unitPriceError
                          ? `inventory-unit-price-${item.productId}-error`
                          : undefined
                      }
                      inputMode="numeric"
                      autoComplete="off"
                      value={item.manualUnitPriceInput}
                      onChange={(event) =>
                        updateManualUnitPrice(
                          item.productId,
                          event.currentTarget.value,
                        )
                      }
                      disabled={isSaving || isClosed || isAdjustmentSavePending}
                      className="h-11 w-32 tabular-nums"
                    />
                  </Field>
                ) : null}
                {plannedUnitPriceEditable && lotPriceEntries.length === 0 ? (
                  <Field
                    data-invalid={Boolean(plannedUnitPriceError)}
                    className="w-auto gap-1"
                  >
                    <FieldLabel
                      htmlFor={`inventory-planned-unit-price-${item.productId}`}
                    >
                      판매한 가격
                    </FieldLabel>
                    <Input
                      id={`inventory-planned-unit-price-${item.productId}`}
                      ref={(node) => {
                        plannedUnitPriceRefs.current[item.productId] = node;
                      }}
                      aria-label={`${item.productName} 판매한 가격`}
                      aria-invalid={Boolean(plannedUnitPriceError)}
                      aria-describedby={
                        plannedUnitPriceError
                          ? `inventory-planned-unit-price-${item.productId}-error inventory-planned-margin-${item.productId}`
                          : `inventory-planned-margin-${item.productId}`
                      }
                      inputMode="numeric"
                      autoComplete="off"
                      value={item.plannedUnitPriceInput}
                      onChange={(event) =>
                        updatePlannedUnitPrice(
                          item.productId,
                          event.currentTarget.value,
                        )
                      }
                      disabled={isSaving || isClosed || isAdjustmentSavePending}
                      className="h-11 w-32 tabular-nums"
                    />
                  </Field>
                ) : null}
                {!plannedUnitPriceEditable &&
                lotPriceEntries.length === 0 &&
                hasSensitiveInventoryAmounts(item) &&
                !addedManualIds.has(item.productId) ? (
                  <div className="flex flex-col gap-1 pb-2.5">
                    <span className="text-muted-foreground text-xs">
                      판매한 가격
                    </span>
                    <output className="font-medium tabular-nums">
                      {item.plannedUnitPrice === null
                        ? "미입력"
                        : `${formatKrw(item.plannedUnitPrice)}/1박스`}
                    </output>
                  </div>
                ) : null}
                {isStoreManagerMode && lotPriceEntries.length === 0 ? (
                  <div className="flex flex-col gap-1 pb-2.5">
                    <span className="text-muted-foreground text-xs">
                      판매가 기준 마진율
                    </span>
                    <output
                      id={`inventory-planned-margin-${item.productId}`}
                      htmlFor={`inventory-planned-unit-price-${item.productId}`}
                      className="font-medium tabular-nums"
                    >
                      {plannedMargin}
                    </output>
                  </div>
                ) : null}
                <div className="flex flex-col gap-1 pb-2.5">
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span
                        tabIndex={0}
                        aria-label={`${inventoryTerms.dailySalesQuantity}: ${dailySalesQuantityHelp}`}
                        className="text-muted-foreground inline-flex w-fit cursor-help text-xs outline-none"
                      >
                        {inventoryTerms.dailySalesQuantity}
                      </span>
                    </TooltipTrigger>
                    <TooltipContent
                      side="top"
                      className="max-w-64 leading-relaxed"
                    >
                      {dailySalesQuantityHelp}
                    </TooltipContent>
                  </Tooltip>
                  <span
                    className={
                      adjustmentNeeded
                        ? "text-destructive font-medium tabular-nums"
                        : "tabular-nums"
                    }
                  >
                    {formatDifference(quantityDifference)}
                  </span>
                </div>
              </div>
              {quantityError ? (
                <p
                  id={`inventory-quantity-${item.productId}-error`}
                  role="alert"
                  className="text-destructive text-xs"
                >
                  {quantityError}
                </p>
              ) : null}
              {unitPriceError ? (
                <p
                  id={`inventory-unit-price-${item.productId}-error`}
                  role="alert"
                  className="text-destructive text-xs"
                >
                  {unitPriceError}
                </p>
              ) : null}
              {plannedUnitPriceError ? (
                <p
                  id={`inventory-planned-unit-price-${item.productId}-error`}
                  role="alert"
                  className="text-destructive text-xs"
                >
                  {plannedUnitPriceError}
                </p>
              ) : null}

              {/* 4줄: 조정 사유 입력 + 저장 버튼 (항상 보임, 가로 스크롤 불필요) */}
              {isClosed ? (
                <p className="text-muted-foreground text-xs">정정 기록 사용</p>
              ) : (
                <div className="flex flex-col gap-1.5">
                  <div className="flex items-center gap-1.5">
                    <Input
                      ref={(node) => {
                        reasonRefs.current[item.productId] = node;
                      }}
                      aria-label={`${item.productName} ${inventoryTerms.adjustmentReasonAriaLabel}`}
                      aria-invalid={Boolean(reasonError)}
                      aria-describedby={
                        reasonError
                          ? `inventory-adjustment-reason-${item.productId}-error`
                          : undefined
                      }
                      autoComplete="off"
                      value={item.adjustmentReasonInput}
                      onChange={(event) =>
                        updateAdjustmentReason(
                          item.productId,
                          event.currentTarget.value,
                        )
                      }
                      disabled={isAdjustmentSavePending || isClosed}
                      className="h-11 min-w-0 flex-1"
                      placeholder={inventoryTerms.adjustmentReasonPlaceholder}
                    />
                    {/* 정책 반전(2026-06-28): 단독 재고조정 저장 버튼은 본사 전용이다. 지점장은
                        사유만 입력하고 일반 저장을 누르면, 차이 행에 대해 서버가 그 사유로 조정을
                        만든다(applyInventoryAdjustmentReasonsInTx). 단독 조정 액션은 본사만. */}
                    {hqEditReasonRequired ? (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        aria-label={adjustmentButtonLabel}
                        onClick={() => handleAdjustmentSave(item)}
                        disabled={
                          savingAdjustmentProductId !== null || isClosed
                        }
                        className="h-11 shrink-0 px-3 text-xs"
                      >
                        {isSavingThisAdjustment
                          ? "저장 중"
                          : adjustmentActionLabel}
                      </Button>
                    ) : null}
                  </div>
                  {reasonError ? (
                    <p
                      id={`inventory-adjustment-reason-${item.productId}-error`}
                      role="alert"
                      className="text-destructive text-xs"
                    >
                      {reasonError}
                    </p>
                  ) : systemQuantity !== null ? (
                    <p className="text-muted-foreground text-xs tabular-nums">
                      기준 {systemQuantity}
                    </p>
                  ) : null}

                  {/* 조정 상세는 펼침으로 분리해 행 높이를 늘리지 않는다.
                      e2e는 상세 텍스트가 보여야 하므로 open 기본값. */}
                  {adjusted && item.adjustment ? (
                    <details open className="text-muted-foreground text-xs">
                      <summary className="cursor-pointer select-none">
                        조정 상세
                      </summary>
                      <div className="mt-1 grid gap-0.5">
                        <p>
                          고치기 전{" "}
                          <span className="tabular-nums">
                            {item.adjustment.beforeQuantity}
                            {hasSensitiveAdjustmentAmounts(item.adjustment)
                              ? ` / ${formatKrw(item.adjustment.beforeAmount)}`
                              : ""}
                          </span>
                        </p>
                        <p>
                          고친 후{" "}
                          <span className="tabular-nums">
                            {item.adjustment.afterQuantity}
                            {hasSensitiveAdjustmentAmounts(item.adjustment)
                              ? ` / ${formatKrw(item.adjustment.afterAmount)}`
                              : ""}
                          </span>
                        </p>
                        <p>
                          바뀐 수량{" "}
                          <span className="tabular-nums">
                            {formatSignedQuantity(
                              item.adjustment.differenceQuantity,
                            )}
                            {hasSensitiveAdjustmentAmounts(item.adjustment)
                              ? ` / ${formatKrw(item.adjustment.differenceAmount)}`
                              : ""}
                          </span>
                        </p>
                        {adjustmentAmountPolicyUnconfirmed ? (
                          <p>금액 기준 확인 필요</p>
                        ) : null}
                      </div>
                    </details>
                  ) : null}
                </div>
              )}

              <div
                data-inventory-card-actions
                className="mt-auto flex h-16 shrink-0 items-center justify-between gap-3 border-t pt-2.5"
              >
                {item.productCategory === "생물" ? (
                  <>
                    {item.conversionOutQuantity > 0 ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        aria-label={`${item.productName} 냉동 전환 취소`}
                        onClick={() => openConversionCancel(item)}
                        disabled={
                          isSaving ||
                          isConverting ||
                          isAdjustmentSavePending ||
                          isOriginalEditBlocked
                        }
                        className="h-11 min-w-0 px-2 text-xs"
                      >
                        <Undo2Icon aria-hidden />
                        전환 {formatQuantityValue(
                          item.conversionOutQuantity,
                        )}{" "}
                        취소
                      </Button>
                    ) : (
                      <p className="text-muted-foreground min-w-0 text-xs leading-relaxed">
                        현재 {formatQuantity(frozenConversionQuantity)} 중
                        일부를 냉동으로 옮기기
                      </p>
                    )}
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <span className="inline-flex shrink-0 rounded-md">
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            aria-label={`${item.productName} 일부 냉동 전환`}
                            onClick={() => openFrozenConversion(item)}
                            disabled={frozenConversionDisabled}
                            className="h-11 px-3 text-xs"
                          >
                            <SnowflakeIcon aria-hidden />
                            일부 냉동 전환
                          </Button>
                        </span>
                      </TooltipTrigger>
                      {frozenConversionDisabled ? (
                        <TooltipContent className="max-w-64 leading-relaxed">
                          {frozenConversionHint}
                        </TooltipContent>
                      ) : null}
                    </Tooltip>
                  </>
                ) : (
                  <>
                    <span className="text-muted-foreground text-xs">
                      냉동 보관 품목
                    </span>
                    {item.conversionInQuantity > 0 ? (
                      <Badge
                        variant="outline"
                        className="border-sky-500/60 text-sky-700 dark:text-sky-300"
                      >
                        전환 입고 +
                        {formatQuantityValue(item.conversionInQuantity)}
                      </Badge>
                    ) : (
                      <SnowflakeIcon
                        aria-hidden
                        className="text-muted-foreground size-4"
                      />
                    )}
                  </>
                )}
              </div>
            </div>
          </TableCell>
        </TableRow>
      );
    });
  }

  function renderPagingControls(category: (typeof categories)[number]) {
    const visibleItems = getCategoryItems(category);

    if (visibleItems.length <= ROW_PAGING_THRESHOLD) {
      return null;
    }

    const page = getCategoryPage(category);
    const pageCount = Math.ceil(visibleItems.length / ROW_PAGE_SIZE);
    const start = (page - 1) * ROW_PAGE_SIZE + 1;
    const end = Math.min(page * ROW_PAGE_SIZE, visibleItems.length);

    return (
      <div className="flex flex-col gap-2 py-2 text-sm sm:flex-row sm:items-center sm:justify-between">
        <p className="text-muted-foreground tabular-nums">
          {start}-{end} / {visibleItems.length}행
        </p>
        <div className="flex gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={page <= 1}
            onClick={() => setCategoryPage(category, page - 1)}
          >
            이전
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={page >= pageCount}
            onClick={() => setCategoryPage(category, page + 1)}
          >
            다음
          </Button>
        </div>
      </div>
    );
  }

  const guard = useUnsavedStepGuard({
    isDirty,
    onSave: saveCurrentDraft,
  });

  async function handleInventoryNavigation(
    href: string,
    trigger: HTMLElement,
    targetStep: StoreEntryStep,
  ) {
    if (targetStep === "sales" || targetStep === "review") {
      if (!isDirty && data.stepCompletion.inventory) {
        window.location.href = href;
        return;
      }

      if (isClosed) {
        window.location.href = href;
        return;
      }

      if (await saveCurrentDraft()) {
        window.location.href = href;
      }
      return;
    }

    guard.requestNavigation(href, trigger);
  }

  return (
    <TooltipProvider>
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-4">
        {renderEntryBlockDialog()}
        {renderCarryoverDetailDialog()}
        {renderFifoLotHistoryDialog()}
        <UnsavedChangeDialog
          open={guard.isDialogOpen}
          isSaving={isSaving}
          onOpenChange={guard.setIsDialogOpen}
          onSave={guard.saveAndContinue}
          onDiscard={guard.discard}
          onKeepEditing={guard.keepEditing}
        />
        <SaveConflictDialog
          open={saveConflict.isOpen}
          conflict={saveConflict.conflict}
          onOpenChange={saveConflict.setIsOpen}
          onReload={saveConflict.reloadLatest}
          onKeepEditing={saveConflict.keepEditing}
        />
        <LedgerContextHeader
          ledgerLabel={ledgerLabel}
          title="재고 입력"
          storeName={storeName}
          storeId={data.storeId}
          closingDate={data.closingDate}
          authorDisplayName={data.authorDisplayName}
          status={data.status}
        />

        {renderInventorySearch()}

        {/* 재고 단계 첫 화면에서 바로 열고, 입력 중에도 따라온다. */}
        <PreviousStockButton
          sticky={isStoreManagerMode}
          items={items.map(toPreviousStockViewItem)}
        />

        {showStepNavigation ? (
          <StoreEntryStepNavigation
            storeId={data.storeId}
            closingDate={data.closingDate}
            currentStep="inventory"
            stepCompletion={data.stepCompletion}
            onNavigateAttempt={handleInventoryNavigation}
          />
        ) : null}

        <LedgerSaveStatus
          stepLabel="5단계 재고"
          authorDisplayName={data.authorDisplayName}
          updatedAt={data.updatedAt}
          isSaving={isSaving || isAdjustmentSavePending}
          errorMessage={formError}
          unsavedFields={
            isStoreManagerMode
              ? ["당일재고", "판매한 가격", "바꾼 이유"]
              : closedEditAllowed
                ? ["현재 재고", "판매한 가격", "바꾼 이유"]
                : ["현재 재고", "바꾼 이유"]
          }
          onRetry={() => formRef.current?.requestSubmit()}
          retryDisabled={isSaving || isAdjustmentSavePending || isClosed}
          closedEditRetained={closedEditAllowed}
        />

        <Alert
          variant={
            data.carryover.status === "manual" ? "destructive" : "default"
          }
        >
          <AlertTitle>
            {data.carryover.status === "manual"
              ? "수동 입력 필요"
              : "전일재고 이월"}
          </AlertTitle>
          <AlertDescription>{carryoverMessage}</AlertDescription>
        </Alert>

        {isOriginalEditBlocked ? (
          <Alert variant="destructive">
            <AlertTitle>
              {data.status === "HOLIDAY" ? "휴무 장부" : "본사 마감 장부"}
            </AlertTitle>
            <AlertDescription>{originalEditBlockedMessage}</AlertDescription>
          </Alert>
        ) : null}

        {hqEditReasonRequired ? (
          <section className="bg-card text-card-foreground rounded-lg border p-4">
            <HqEditReasonField
              id="inventory-hq-edit-reason"
              value={hqEditReason}
              error={hqEditReasonError}
              disabled={isSaving || isClosed || isAdjustmentSavePending}
              inputRef={hqEditReasonInputRef}
              onChange={(value) => {
                setHqEditReason(value);
              }}
            />
          </section>
        ) : null}

        <form
          ref={formRef}
          onSubmit={handleSubmit}
          className="flex flex-col gap-4"
          noValidate
        >
          {!isClosed && availableManualOptions.length > 0 ? (
            <div className="bg-muted/30 flex flex-col gap-2 rounded-lg border p-3 sm:flex-row sm:items-end">
              <div className="flex flex-1 flex-col gap-1">
                <label
                  htmlFor="inventory-manual-product"
                  className="text-muted-foreground text-xs"
                >
                  품목 추가
                </label>
                <select
                  id="inventory-manual-product"
                  ref={manualProductSelectRef}
                  aria-label="추가할 품목 선택"
                  defaultValue=""
                  disabled={isSaving || isAdjustmentSavePending}
                  className="h-11 min-h-11 w-full rounded-md border bg-transparent px-3 text-sm shadow-xs"
                >
                  <option value="">근거 없는 품목 직접 추가</option>
                  {availableManualOptions.map((option) => (
                    <option key={option.productId} value={option.productId}>
                      {option.productName}
                      {option.productSpec ? ` / ${option.productSpec}` : ""}
                    </option>
                  ))}
                </select>
              </div>
              <Button
                type="button"
                variant="outline"
                onClick={handleAddManualProduct}
                disabled={isSaving || isAdjustmentSavePending}
                className="min-h-11 shrink-0"
              >
                추가
              </Button>
            </div>
          ) : null}

          <Tabs
            value={activeCategory}
            onValueChange={(value) =>
              setActiveCategory(normalizeCategory(value))
            }
          >
            <TabsList
              variant="line"
              className="min-h-11 w-full justify-start border-b bg-transparent"
            >
              {categories.map((category) => (
                <TabsTrigger
                  key={category}
                  value={category}
                  className="min-h-9 px-4"
                >
                  {category}
                </TabsTrigger>
              ))}
            </TabsList>

            {categories.map((category) => (
              <TabsContent key={category} value={category}>
                {renderPagingControls(category)}
                <Card size="sm" className="gap-0 py-0">
                  <CardContent className="p-0">
                    {/* 가로 카드 안에 품목을 왼쪽부터 두 칸씩 놓는다. 실제 입력,
                      보조 설명, 오류 문구는 각 품목 행 안에 그대로 유지한다. */}
                    <Table
                      aria-label="재고 품목"
                      className="block min-w-0 [&_tbody]:grid [&_tbody]:grid-cols-1 [&_tbody]:items-stretch lg:[&_tbody]:grid-cols-2 [&_td]:w-full [&_tr]:flex [&_tr]:h-full"
                    >
                      <TableBody>{renderRows(category)}</TableBody>
                    </Table>
                  </CardContent>
                </Card>
              </TabsContent>
            ))}
          </Tabs>

          {quantityNavigationMessage ? (
            <p className="sr-only" role="status" aria-live="polite">
              {quantityNavigationMessage}
            </p>
          ) : null}

          {resultMessage ? (
            <div className="grid gap-2 rounded-md border border-emerald-500/40 bg-emerald-500/10 px-3 py-2">
              <p
                className="flex items-center gap-2 text-sm font-medium text-emerald-700 dark:text-emerald-300"
                role={!isSaving && !formError ? "status" : undefined}
                aria-live={!isSaving && !formError ? "polite" : undefined}
              >
                <CheckCircle2Icon className="size-4 shrink-0" aria-hidden />
                {resultMessage}
              </p>
              {saveReceipt && saveReceipt.length > 0 ? (
                <div className="text-muted-foreground text-xs">
                  <ul className="grid gap-1">
                    {saveReceipt.slice(0, 3).map((entry) => (
                      <li key={entry.productId}>
                        {entry.productName}
                        {entry.quantityChanged
                          ? ` ${entry.quantityBefore === null ? "-" : formatQuantityValue(entry.quantityBefore)} → ${entry.quantityAfter === null ? "-" : formatQuantityValue(entry.quantityAfter)}`
                          : entry.plannedUnitPriceChanged
                            ? " 판매한 가격 저장"
                            : entry.reasonChanged
                              ? " 바꾼 이유 저장"
                              : " 저장"}
                      </li>
                    ))}
                  </ul>
                  {saveReceipt.length > 3 ? (
                    <details className="mt-1">
                      <summary className="cursor-pointer font-medium">
                        외 {saveReceipt.length - 3}건 전체 보기
                      </summary>
                      <ul className="mt-1 grid gap-1 pl-3">
                        {saveReceipt.slice(3).map((entry) => (
                          <li key={entry.productId}>
                            {entry.productName}
                            {entry.quantityChanged
                              ? ` ${entry.quantityBefore === null ? "-" : formatQuantityValue(entry.quantityBefore)} → ${entry.quantityAfter === null ? "-" : formatQuantityValue(entry.quantityAfter)}`
                              : entry.plannedUnitPriceChanged
                                ? " 판매한 가격 저장"
                                : entry.reasonChanged
                                  ? " 바꾼 이유 저장"
                                  : " 저장"}
                          </li>
                        ))}
                      </ul>
                    </details>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}

          {formError ? (
            <p className="text-destructive text-sm" role="alert">
              {formError}
            </p>
          ) : null}

          <div className="bg-background/95 sticky bottom-[calc(3.5rem+env(safe-area-inset-bottom))] z-20 flex flex-col gap-2 border-t p-3 backdrop-blur sm:flex-row sm:items-center sm:justify-end md:static md:border-0 md:bg-transparent md:p-0 md:backdrop-blur-none">
            <Button
              type="submit"
              variant={saveReceipt !== null && !isDirty ? "outline" : "default"}
              className="min-h-11 w-full sm:w-auto"
              disabled={isSaving || isClosed || isAdjustmentSavePending}
            >
              {isSaving ? "저장 중..." : "저장"}
            </Button>
            {saveReceipt !== null && !isDirty ? (
              <Button
                type="button"
                className="min-h-11 w-full sm:w-auto"
                onClick={(event) =>
                  void handleInventoryNavigation(
                    nextStepHref,
                    event.currentTarget,
                    "sales",
                  )
                }
              >
                다음 단계로 →
              </Button>
            ) : null}
          </div>
        </form>

        <Dialog
          open={conversionSourceItem !== null}
          onOpenChange={(open) => {
            if (!open) closeFrozenConversion();
          }}
        >
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>일부 냉동 전환</DialogTitle>
              <DialogDescription>
                {conversionSourceItem?.productName ?? "생물 재고"}의 일부를 아래
                활냉 품목으로 옮깁니다. 판매와 손실에는 포함되지 않습니다.
              </DialogDescription>
            </DialogHeader>

            <div className="grid gap-4">
              <Field>
                <FieldLabel>옮길 활냉 품목</FieldLabel>
                <div className="bg-muted/50 min-h-11 rounded-md border px-3 py-2 text-sm">
                  <p className="text-foreground font-medium">
                    {conversionTargetProductName ?? "활냉 품목"}
                  </p>
                  {conversionSourceItem?.productSpec ? (
                    <p className="text-muted-foreground">
                      규격 · {conversionSourceItem.productSpec}
                    </p>
                  ) : null}
                </div>
              </Field>

              <Field data-invalid={Boolean(conversionError)}>
                <FieldLabel htmlFor="inventory-conversion-quantity">
                  전환 수량
                </FieldLabel>
                <Input
                  id="inventory-conversion-quantity"
                  aria-label="냉동 전환 수량"
                  aria-invalid={Boolean(conversionError)}
                  inputMode="decimal"
                  autoComplete="off"
                  placeholder={`최대 ${formatQuantity(conversionSourceQuantity)}`}
                  value={conversionQuantityInput}
                  onChange={(event) => {
                    setConversionQuantityInput(event.currentTarget.value);
                    setConversionError(null);
                  }}
                  disabled={isConverting}
                  className="h-11 tabular-nums"
                />
                {conversionError ? (
                  <p className="text-destructive text-sm" role="alert">
                    {conversionError}
                  </p>
                ) : (
                  <p className="text-muted-foreground text-xs">
                    현재 재고보다 작거나 같은 수량을 입력하세요.
                  </p>
                )}
              </Field>

              <div className="bg-muted/50 grid grid-cols-2 gap-3 rounded-lg border p-3 text-sm">
                <div>
                  <p className="text-muted-foreground text-xs">생물 재고</p>
                  <p className="font-medium tabular-nums">
                    {formatQuantity(conversionSourceQuantity)} →{" "}
                    {canSubmitConversion
                      ? formatQuantity(
                          roundQuantity(
                            conversionSourceQuantity - conversionQuantity,
                          ),
                        )
                      : "-"}
                  </p>
                </div>
                <div>
                  <p className="text-muted-foreground text-xs">활냉 재고</p>
                  <p className="font-medium tabular-nums">
                    {formatQuantity(conversionTargetQuantity)} →{" "}
                    {canSubmitConversion
                      ? formatQuantity(
                          roundQuantity(
                            conversionTargetQuantity + conversionQuantity,
                          ),
                        )
                      : "-"}
                  </p>
                </div>
              </div>
            </div>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={closeFrozenConversion}
                disabled={isConverting}
                className="min-h-11"
              >
                취소
              </Button>
              <Button
                type="button"
                onClick={() => void handleFrozenConversion()}
                disabled={isConverting || !canSubmitConversion}
                className="min-h-11"
              >
                <SnowflakeIcon aria-hidden />
                {isConverting ? "옮기는 중..." : "냉동으로 옮기기"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        <Dialog
          open={conversionCancelItem !== null}
          onOpenChange={(open) => {
            if (!open) closeConversionCancel();
          }}
        >
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>냉동 전환 취소</DialogTitle>
              <DialogDescription>
                {conversionCancelItem?.productName ?? "생물 재고"}에서 냉동으로
                옮긴{" "}
                {formatQuantity(
                  conversionCancelItem?.conversionOutQuantity ?? 0,
                )}
                를 생물 재고로 되돌립니다. 이 장부의 해당 품목 냉동 전환이 모두
                취소됩니다.
              </DialogDescription>
            </DialogHeader>
            {conversionCancelError ? (
              <p className="text-destructive text-sm" role="alert">
                {conversionCancelError}
              </p>
            ) : null}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={closeConversionCancel}
                disabled={isConverting}
                className="min-h-11"
              >
                닫기
              </Button>
              <Button
                type="button"
                onClick={() => void handleConversionCancel()}
                disabled={isConverting}
                className="min-h-11"
              >
                <Undo2Icon aria-hidden />
                {isConverting ? "되돌리는 중..." : "전환 취소하기"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
    </TooltipProvider>
  );
}
