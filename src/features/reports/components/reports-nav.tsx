import Link from "next/link";

import { cn } from "~/lib/utils";

export type ReportKey =
  | "daily"
  | "overview"
  | "comparison"
  | "monthly"
  | "labor"
  | "inventory"
  | "ecount-supply"
  | "product-review"
  | "sales-review"
  | "cash-sales";

type ReportLink = { key: ReportKey; label: string; href: string };
type ReportGroup = { label: string; items: ReportLink[] };

// 리포트 하위 메뉴의 단일 출처. 각 리포트 페이지 상단에서 동일하게 렌더링한다.
// 링크 라벨은 e2e가 클릭 대상으로 참조하므로 바꿀 때 tests/e2e/hq-reports.spec.ts 확인.
// WO-0806 [F]: 대표가 보던 엑셀 `분석` 시트가 `기간 분석`이므로 그룹 첫 항목으로 올린다.
const REPORT_GROUPS: ReportGroup[] = [
  {
    label: "일일 운영",
    items: [{ key: "daily", label: "아침 회의", href: "/app/reports/daily" }],
  },
  {
    label: "기간 분석",
    items: [
      {
        key: "comparison",
        label: "기간 분석",
        href: "/app/reports/comparison",
      },
      { key: "overview", label: "통합 리포트", href: "/app/reports/overview" },
      { key: "monthly", label: "월간", href: "/app/reports/monthly" },
      { key: "labor", label: "인건비", href: "/app/reports/labor" },
    ],
  },
  {
    label: "재고 · 공급",
    items: [
      { key: "inventory", label: "재고 현황", href: "/app/reports/inventory" },
      {
        key: "ecount-supply",
        label: "출고/입고",
        href: "/app/reports/ecount-supply",
      },
    ],
  },
  {
    label: "검토 (추정)",
    items: [
      {
        key: "product-review",
        label: "품목 검토",
        href: "/app/reports/product-review",
      },
      {
        key: "sales-review",
        label: "매출 검토",
        href: "/app/reports/sales-review",
      },
    ],
  },
  // 현금 매출은 추정이 아니라 입력값이므로 "검토 (추정)"과 묶지 않고 바로 오른쪽에 둔다.
  {
    label: "매출/결제",
    items: [
      {
        key: "cash-sales",
        label: "현금 매출",
        href: "/app/reports/cash-sales",
      },
    ],
  },
];

// WO-0806 #5: 인건비는 대표 전용이므로 LABOR_VIEW가 없는 계정에게는 링크 자체를 감춘다.
// 월간 요약도 인건비·순이익을 보여주므로 같은 기준으로 직원 계정에서 감춘다.
const LABOR_VIEW_REPORTS: ReportKey[] = ["labor", "monthly"];

export function ReportsNav({
  active,
  canViewLabor = false,
  dateInput,
}: {
  active: ReportKey;
  canViewLabor?: boolean;
  dateInput?: string;
}) {
  const groups = REPORT_GROUPS.map((group) => ({
    ...group,
    items: group.items.filter(
      (item) => canViewLabor || !LABOR_VIEW_REPORTS.includes(item.key),
    ),
  })).filter((group) => group.items.length > 0);

  return (
    <nav
      aria-label="리포트 메뉴"
      className="border-border bg-card rounded-lg border p-2 sm:p-3"
    >
      <ul className="flex flex-wrap items-stretch gap-x-5 gap-y-3">
        {groups.map((group, index) => (
          <li
            key={group.label}
            className={cn(
              "flex min-w-0 flex-col gap-1.5",
              index > 0 && "sm:border-border sm:border-l sm:pl-5",
            )}
          >
            <span className="text-muted-foreground px-1 text-[11px] font-semibold tracking-wide">
              {group.label}
            </span>
            <div className="flex flex-wrap gap-1.5">
              {group.items.map((item) => {
                const isActive = item.key === active;
                const href =
                  item.key === "inventory" && dateInput
                    ? `${item.href}?date=${encodeURIComponent(dateInput)}`
                    : item.href;

                return (
                  <Link
                    key={item.key}
                    href={href}
                    aria-current={isActive ? "page" : undefined}
                    className={cn(
                      "inline-flex h-8 items-center rounded-md px-3 text-sm font-medium transition-colors",
                      isActive
                        ? "bg-primary text-primary-foreground shadow-sm"
                        : "text-muted-foreground hover:bg-muted hover:text-foreground",
                    )}
                  >
                    {item.label}
                  </Link>
                );
              })}
            </div>
          </li>
        ))}
      </ul>
    </nav>
  );
}
