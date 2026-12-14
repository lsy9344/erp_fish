import { PermissionAction } from "../../../../../generated/prisma";
import { Button } from "~/components/ui/button";
import { HeadquartersShell } from "~/components/headquarters-shell";
import { getHeadquartersNavigationItems } from "~/components/app-sidebar";
import { Input } from "~/components/ui/input";
import { PageHeader } from "~/components/page-header";
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from "~/components/ui/table";
import { getHqMonthlyCashSalesReport } from "~/features/reports/cash-sales";
import { ReportsNav } from "~/features/reports/components/reports-nav";
import { hasActionPermission, requireReportAccess } from "~/server/authz";

type CashSalesReportPageProps = {
  searchParams: Promise<{ month?: string | string[] }>;
};

const krwFormatter = new Intl.NumberFormat("ko-KR", {
  style: "currency",
  currency: "KRW",
  maximumFractionDigits: 0,
});

export default async function CashSalesReportPage({
  searchParams,
}: CashSalesReportPageProps) {
  const user = await requireReportAccess();
  const params = await searchParams;
  const month = Array.isArray(params.month) ? params.month[0] : params.month;
  const [canViewLabor, navigationItems, report] = await Promise.all([
    // WO-0806 #5: 인건비 링크는 대표(LABOR_VIEW) 계정에만 노출한다.
    hasActionPermission(user.id, PermissionAction.LABOR_VIEW),
    getHeadquartersNavigationItems(user.id),
    getHqMonthlyCashSalesReport({ month }),
  ]);

  return (
    <HeadquartersShell
      userName={user.name ?? "본사 사용자"}
      userEmail={user.email ?? "headquarters"}
      navigationItems={navigationItems}
    >
      <ReportsNav active="cash-sales" canViewLabor={canViewLabor} />

      <div className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
        <PageHeader
          title="현금 매출"
          description={`${report.monthRange.monthInput} 전체 지점의 매출/결제 현금 입력액 합계입니다.`}
        />
        <form action="/app/reports/cash-sales" className="flex items-end gap-2">
          <div className="grid gap-1">
            <label className="text-muted-foreground text-xs" htmlFor="month">
              조회 월
            </label>
            <Input
              id="month"
              name="month"
              type="month"
              defaultValue={report.monthRange.monthInput}
              className="h-9 w-36"
            />
          </div>
          <Button type="submit" variant="outline" size="sm">
            조회
          </Button>
        </form>
      </div>

      {report.monthRange.errorMessage ? (
        <p className="bg-muted text-muted-foreground rounded-lg border px-4 py-3 text-sm break-words">
          {report.monthRange.errorMessage}
        </p>
      ) : null}

      <div className="max-w-2xl overflow-x-auto rounded-lg border">
        <Table aria-label="지점별 월 현금 매출">
          <TableHeader>
            <TableRow>
              <TableHead>지점</TableHead>
              <TableHead className="text-right">현금 매출</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {report.rows.map((row) => (
              <TableRow
                key={row.storeId}
                data-testid={`hq-report-cash-sales-${row.storeId}`}
              >
                <TableCell className="font-medium break-words whitespace-normal">
                  {row.storeName}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  <CashAmount value={row.cashAmount} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
          <TableFooter>
            <TableRow data-testid="hq-report-cash-sales-total">
              <TableCell>전체 합계</TableCell>
              <TableCell className="text-right tabular-nums">
                <CashAmount value={report.totalCashAmount} />
              </TableCell>
            </TableRow>
          </TableFooter>
        </Table>
      </div>
    </HeadquartersShell>
  );
}

function CashAmount({ value }: { value: number | null }) {
  return value === null ? (
    <span className="text-muted-foreground">입력 없음</span>
  ) : (
    krwFormatter.format(value)
  );
}
