"use client";

import { useMemo, useState } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  LabelList,
  XAxis,
  YAxis,
} from "recharts";

import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "~/components/ui/chart";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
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
import type {
  ProductProfitabilityReportItem,
  ProductProfitabilitySummary,
} from "~/features/reports/types";

type ProductProfitabilityReportProps = {
  data: ProductProfitabilitySummary;
  // WO-16(2026-06-28): "both"(기본·일별 리포트)면 차트+표를 함께, "chart"/"table"이면 한쪽만.
  mode?: "both" | "chart" | "table";
  tableVariant?: "profitability" | "salesRanking";
};

const chartConfig = {
  estimatedSalesAmount: { label: "추정 판매액", color: "var(--chart-1)" },
} satisfies ChartConfig;

const krwFormatter = new Intl.NumberFormat("ko-KR", {
  style: "currency",
  currency: "KRW",
  maximumFractionDigits: 0,
  notation: "compact",
});

const krwTableFormatter = new Intl.NumberFormat("ko-KR", {
  style: "currency",
  currency: "KRW",
  maximumFractionDigits: 0,
});

const quantityFormatter = new Intl.NumberFormat("ko-KR", {
  maximumFractionDigits: 2,
});

const percentFormatter = new Intl.NumberFormat("ko-KR", {
  style: "percent",
  maximumFractionDigits: 1,
});

// 이익률 구간별 막대 색. 높음=초록, 보통=노랑, 낮음=주황, 음수/계산불가=빨강.
function marginColor(rate: number | null): string {
  if (rate === null) return "var(--color-rate-unavailable)";
  if (rate < 0) return "var(--color-rate-negative)";
  if (rate < 0.1) return "var(--color-rate-low)";
  if (rate < 0.3) return "var(--color-rate-mid)";
  return "var(--color-rate-high)";
}

function marginLabel(rate: number | null): string {
  return rate === null ? "계산 불가" : percentFormatter.format(rate);
}

const koreanCollator = new Intl.Collator("ko-KR");

function normalizeSearch(value: string) {
  return value.normalize("NFKC").toLocaleLowerCase("ko-KR").trim();
}

export function ProductProfitabilityReport({
  data,
  mode = "both",
  tableVariant = "profitability",
}: ProductProfitabilityReportProps) {
  const [searchQuery, setSearchQuery] = useState("");
  const showChart = mode !== "table";
  const showTable = mode !== "chart";
  const rankedItems = useMemo(
    () =>
      tableVariant === "salesRanking"
        ? [...data.items].sort(
            (a, b) =>
              b.soldQuantity - a.soldQuantity ||
              koreanCollator.compare(a.productName, b.productName) ||
              koreanCollator.compare(a.productSpec, b.productSpec),
          )
        : data.items,
    [data.items, tableVariant],
  );
  const visibleItems = useMemo(() => {
    const normalizedQuery = normalizeSearch(searchQuery);
    return normalizedQuery
      ? rankedItems.filter((item) =>
          normalizeSearch(`${item.productName} ${item.productSpec}`).includes(
            normalizedQuery,
          ),
        )
      : rankedItems.slice(0, 10);
  }, [rankedItems, searchQuery]);

  if (data.items.length === 0) {
    return (
      <div className="text-muted-foreground flex h-32 items-center justify-center text-sm">
        품목별 판매 데이터 없음
      </div>
    );
  }

  return (
    <div
      className="flex flex-col gap-3"
      // 색 변수는 한 곳에서 정의해 막대/범례가 동일하게 쓴다.
      style={
        {
          "--color-rate-high": "var(--chart-2)",
          "--color-rate-mid": "var(--chart-4)",
          "--color-rate-low": "var(--chart-5)",
          "--color-rate-negative": "var(--destructive)",
          "--color-rate-unavailable": "var(--muted-foreground)",
        } as React.CSSProperties
      }
    >
      {showChart && tableVariant === "profitability" ? (
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div>
            <dt className="text-muted-foreground text-xs">추정 판매액 합계</dt>
            <dd className="text-base font-semibold tabular-nums">
              {krwFormatter.format(data.totalSalesAmount)}
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground text-xs">
              추정 매출이익 합계
            </dt>
            <dd className="text-base font-semibold tabular-nums">
              {krwFormatter.format(data.totalGrossProfit)}
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground text-xs">당일 추정 이익률</dt>
            <dd className="text-base font-semibold tabular-nums">
              {marginLabel(data.totalGrossMarginRate)}
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground text-xs">품목 수</dt>
            <dd className="text-base font-semibold tabular-nums">
              {data.items.length}
            </dd>
          </div>
        </dl>
      ) : null}

      {showChart && tableVariant === "profitability" ? (
        <ChartContainer config={chartConfig} className="h-[360px] w-full">
          <BarChart
            accessibilityLayer
            data={data.items}
            layout="vertical"
            margin={{ top: 4, right: 64, left: 8, bottom: 4 }}
          >
            <CartesianGrid horizontal={false} />
            <XAxis
              type="number"
              tickFormatter={(value: number) => krwFormatter.format(value)}
              tickLine={false}
              axisLine={false}
            />
            <YAxis
              type="category"
              dataKey="productName"
              tickLine={false}
              axisLine={false}
              width={110}
            />
            <ChartTooltip
              content={
                <ChartTooltipContent
                  formatter={(value, _name, item) => {
                    const row = item.payload as ProductProfitabilityReportItem;
                    return [
                      `${row.productCategory} · ${krwFormatter.format(Number(value))}`,
                      `이익률 ${marginLabel(row.estimatedGrossMarginRate)} (${row.statusLabel})`,
                    ].join("  ");
                  }}
                />
              }
            />
            <Bar dataKey="estimatedSalesAmount" radius={4}>
              {data.items.map((item) => (
                <Cell
                  key={item.productId}
                  fill={marginColor(item.estimatedGrossMarginRate)}
                />
              ))}
              <LabelList
                dataKey="estimatedGrossMarginRate"
                position="right"
                className="fill-foreground text-xs"
                formatter={(value) =>
                  marginLabel(typeof value === "number" ? value : null)
                }
              />
            </Bar>
          </BarChart>
        </ChartContainer>
      ) : null}

      {/* WO-04(2026-06-28): 차트와 같은 data source의 표. 본사 전용 리포트라 원가·마진을 노출한다. */}
      {showTable && tableVariant === "salesRanking" ? (
        <div className="mx-auto flex w-full max-w-2xl flex-col gap-3">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
            <h3 className="text-sm font-medium">판매수량 상위 10개</h3>
            <Field className="w-full sm:max-w-xs">
              <FieldLabel htmlFor="product-search">품목 검색</FieldLabel>
              <Input
                id="product-search"
                type="search"
                value={searchQuery}
                placeholder="품목명 또는 규격 검색"
                onChange={(event) => setSearchQuery(event.currentTarget.value)}
              />
            </Field>
          </div>
          <div className="w-full overflow-x-auto">
            <Table className="table-fixed">
              <TableHeader>
                <TableRow>
                  <TableHead className="w-2/5">품목</TableHead>
                  <TableHead className="w-1/5">규격</TableHead>
                  <TableHead className="w-1/5 text-right">판매수량</TableHead>
                  <TableHead className="w-1/5 text-right break-keep whitespace-normal">
                    남은 수량
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {visibleItems.length === 0 ? (
                  <TableRow>
                    <TableCell
                      colSpan={4}
                      className="text-muted-foreground text-center"
                    >
                      검색 결과가 없습니다.
                    </TableCell>
                  </TableRow>
                ) : (
                  visibleItems.map((item) => (
                    <TableRow key={item.productId}>
                      <TableCell className="max-w-48 font-medium break-words whitespace-normal">
                        <ProductStoreSalesDialog item={item} />
                      </TableCell>
                      <TableCell className="max-w-32 break-words whitespace-normal">
                        {item.productSpec || "-"}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {quantityFormatter.format(item.soldQuantity)}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {quantityFormatter.format(item.remainingQuantity)}
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </div>
        </div>
      ) : null}

      {showTable && tableVariant === "profitability" ? (
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>품목</TableHead>
                <TableHead>규격</TableHead>
                <TableHead>분류</TableHead>
                <TableHead className="text-right">추정 판매 수량</TableHead>
                <TableHead className="text-right">추정 판매액</TableHead>
                <TableHead className="text-right">추정 원가</TableHead>
                <TableHead className="text-right">추정 마진</TableHead>
                <TableHead className="text-right">추정 이익률</TableHead>
                <TableHead>상태</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.items.map((item) => (
                <TableRow key={item.productId}>
                  <TableCell className="font-medium">
                    <ProductStoreSalesDialog item={item} />
                  </TableCell>
                  <TableCell>{item.productSpec || "-"}</TableCell>
                  <TableCell>{item.productCategory}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {quantityFormatter.format(item.soldQuantity)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {krwTableFormatter.format(item.estimatedSalesAmount)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {krwTableFormatter.format(item.estimatedCogsAmount)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {krwTableFormatter.format(item.estimatedGrossProfit)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {marginLabel(item.estimatedGrossMarginRate)}
                  </TableCell>
                  <TableCell>{item.statusLabel}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : null}

      <p className="text-muted-foreground text-xs">
        {tableVariant === "salesRanking" ? (
          <>
            판매수량 = 전일재고 + 당일매입 − 손실수량 − 당일재고. POS 실제 판매
            데이터가 아닌 재고 흐름 기반 추정값입니다. 남은 수량은 조회일에
            당일재고를 입력한 전 지점의 합계입니다.
          </>
        ) : (
          <>
            추정 판매 수량 = 전일재고 + 당일매입 − 손실수량 − 당일재고. POS 실제
            판매 데이터가 아닌 재고 흐름 기반 추정값입니다.
          </>
        )}
      </p>

      {showChart && tableVariant === "profitability" ? (
        <>
          <div className="text-muted-foreground flex flex-wrap gap-x-4 gap-y-1 text-xs">
            <span>이익률 색상:</span>
            {/* WO-25(2026-07-25) #3: 범례 글씨는 원색(fill)이 아닌 대조비 확보된 짙은 색으로 표시. */}
            <span className="font-medium text-sky-700 dark:text-sky-300">
              ≥30%
            </span>
            <span className="font-medium text-amber-700 dark:text-amber-400">
              10–30%
            </span>
            <span style={{ color: "var(--color-rate-low)" }}>0–10%</span>
            <span style={{ color: "var(--color-rate-negative)" }}>음수</span>
            <span style={{ color: "var(--color-rate-unavailable)" }}>
              계산 불가
            </span>
          </div>

          <p className="text-muted-foreground text-xs">
            막대 길이는 추정 판매액(판매량 × 판매한 가격, 없으면 매입단가 폴백),
            색·라벨은 추정 이익률(추정 판매액과 FIFO 소진금액 기반 추정
            원가)입니다. 확정 POS 매출·원가가 아닙니다.
          </p>
        </>
      ) : null}
      {tableVariant === "profitability" &&
      data.salesPriceFallbackItemCount > 0 ? (
        <p className="text-xs text-amber-600 dark:text-amber-500">
          판매한 가격이 없어 매입단가로 대체한(판매가 미반영) 품목{" "}
          {data.salesPriceFallbackItemCount}개가 있어 추정 매출·이익률이 실제
          의도보다 낮게 보일 수 있습니다.
        </p>
      ) : null}
      {tableVariant === "profitability" && data.unavailableItemCount > 0 ? (
        <p className="text-xs text-amber-600 dark:text-amber-500">
          추정 판매액이 0이라 이익률을 낼 수 없는 품목{" "}
          {data.unavailableItemCount}
          개는 계산 불가로 표시했습니다.
        </p>
      ) : null}
    </div>
  );
}

function ProductStoreSalesDialog({
  item,
}: {
  item: ProductProfitabilityReportItem;
}) {
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button
          type="button"
          variant="link"
          className="h-auto min-h-0 max-w-full justify-start gap-1.5 p-0 text-left font-medium whitespace-normal"
          aria-label={`${item.productName} 매장별 판매수량 상세 보기`}
        >
          <span className="break-words">{item.productName}</span>
          <span className="text-muted-foreground shrink-0 text-xs">상세</span>
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{item.productName} 매장별 판매수량</DialogTitle>
          <DialogDescription>
            {item.productSpec ? `${item.productSpec} · ` : ""}전체 판매수량{" "}
            {quantityFormatter.format(item.soldQuantity)} · 전체 남은 수량{" "}
            {quantityFormatter.format(item.remainingQuantity)} · 판매 매장{" "}
            {item.storeSales
              .filter((store) => store.soldQuantity > 0)
              .length.toLocaleString("ko-KR")}
            곳
          </DialogDescription>
        </DialogHeader>

        {item.storeSales.length === 0 ? (
          <p className="bg-muted/40 text-muted-foreground rounded-md border p-4 text-sm">
            매장별 판매 자료가 없습니다.
          </p>
        ) : (
          <div className="overflow-x-auto rounded-md border">
            <Table aria-label={`${item.productName} 매장별 판매수량 목록`}>
              <TableHeader>
                <TableRow>
                  <TableHead>매장</TableHead>
                  <TableHead className="text-right">판매수량</TableHead>
                  <TableHead className="text-right">남은 수량</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {item.storeSales.map((store) => (
                  <TableRow key={store.storeId}>
                    <TableCell className="font-medium break-words">
                      {store.storeName}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {quantityFormatter.format(store.soldQuantity)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {quantityFormatter.format(store.remainingQuantity)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}

        <p className="text-muted-foreground text-xs">
          판매수량이나 남은 수량이 있는 매장만 표시하며, 당일재고를 입력하지
          않은 매장은 빠집니다. 판매수량은 POS 실제 판매가 아니라 재고 흐름으로
          계산한 추정값입니다.
        </p>
      </DialogContent>
    </Dialog>
  );
}
