import { actionError, type ActionResult } from "../../lib/action-result.ts";

// 냉동 전환이 가져간 입고분이 매입 수정·전날 장부 수정 등으로 줄어 FIFO를 다시 계산할
// 수 없을 때 calculateFifoLotSnapshots가 던진다. 일반 "저장 실패" 대신 해결 방법을 안내한다.
export const INVENTORY_CONVERSION_CONFLICT_MESSAGE =
  "냉동 전환한 입고분이 바뀌어 재고를 다시 계산할 수 없습니다. 재고 단계에서 해당 품목의 냉동 전환 취소 후 다시 저장해 주세요.";

export function toInventoryFlowActionError(
  error: unknown,
): ActionResult<never> | null {
  if (
    error instanceof Error &&
    error.message === "FIFO_CONVERSION_ALLOCATION_UNAVAILABLE"
  ) {
    return actionError(
      "INVENTORY_CONVERSION_CONFLICT",
      INVENTORY_CONVERSION_CONFLICT_MESSAGE,
    );
  }

  return null;
}
