import { expect, test } from "@playwright/test";
import {
  setupReportFixtures,
  STORE_IDS,
  login,
  getCurrentMonthInput,
} from "./_helpers/hq-reports";

setupReportFixtures();

test("본사는 품목 검토 페이지에서 차트와 표를 전환해 본다", async ({
  page,
}) => {
  await login(page, "hq@example.com");
  await page.goto("/app/reports/product-review?date=today");

  await expect(
    page.getByRole("heading", { name: "품목 검토 (추정)" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "냉동/생물 매출 (추정)" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "품목별 판매 현황 (추정)" }),
  ).toBeVisible();

  // 기본은 차트 보기. 표 보기로 전환하면 표 헤더가 보인다.
  const profitabilitySection = page
    .locator("section")
    .filter({ hasText: "품목별 판매 현황 (추정)" });
  await profitabilitySection.getByRole("button", { name: "표 보기" }).click();
  await expect(
    profitabilitySection.getByText("추정 판매액 합계", { exact: true }),
  ).toHaveCount(0);
  await expect(
    profitabilitySection
      .getByRole("columnheader", { name: "추정 판매 수량" })
      .or(page.getByText("품목별 판매 데이터 없음"))
      .first(),
  ).toBeVisible();
});

test("본사는 매출 검토 페이지에서 지점별 매출 차트와 표를 전환해 본다", async ({
  page,
}) => {
  await login(page, "hq@example.com");
  await page.goto("/app/reports/sales-review?date=today");

  await expect(
    page.getByRole("heading", { name: "매출 검토 (추정)" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "지점별 영업 매출 합계·마진율" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "차트 보기" }).first(),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "표 보기" }).first(),
  ).toBeVisible();

  const storeSection = page
    .locator("section")
    .filter({ hasText: "지점별 영업 매출 합계·마진율" });
  await expect(
    storeSection.getByTestId("store-performance-chart-scroll"),
  ).toBeVisible();
  await expect(
    storeSection.getByRole("button", { name: "매출액순", exact: true }),
  ).toBeVisible();
  await expect(
    storeSection.getByRole("button", { name: "마진율순", exact: true }),
  ).toBeVisible();
  await storeSection.getByRole("button", { name: "표 보기" }).click();
  await expect(
    storeSection.locator('[data-testid^="hq-report-row-"]').first(),
  ).toBeVisible();
  await storeSection.getByRole("button", { name: "차트 보기" }).click();
  await expect(
    storeSection.getByTestId("store-performance-chart-scroll"),
  ).toBeVisible();

  const profitabilitySection = page
    .locator("section")
    .filter({ hasText: "품목별 추정 매출" });
  await profitabilitySection.getByRole("button", { name: "표 보기" }).click();
  await expect(
    profitabilitySection
      .getByRole("columnheader", { name: "추정 판매 수량" })
      .or(page.getByText("품목별 판매 데이터 없음"))
      .first(),
  ).toBeVisible();
});

test("본사는 매출 검토 오른쪽 메뉴에서 전 지점의 월 현금 매출을 스크롤 없이 본다", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await login(page, "hq@example.com");
  await page.goto("/app/reports/daily?date=today");

  const menu = page.getByRole("navigation", { name: "리포트 메뉴" });
  await expect(menu.getByRole("link", { name: "현금 매출" })).toBeVisible();
  const labels = await menu.getByRole("link").allTextContents();
  expect(labels.slice(-2)).toEqual(["매출 검토", "현금 매출"]);
  await menu.getByRole("link", { name: "현금 매출" }).click();

  await expect(page).toHaveURL(/\/app\/reports\/cash-sales$/);
  await expect(page.getByRole("heading", { name: "현금 매출" })).toBeVisible();
  await expect(page.getByLabel("조회 월")).toHaveValue(getCurrentMonthInput());

  // 총매출 30만원(카드 19만·기타 1만) 중 현금 10만원만 보인다.
  await expect(
    page.getByTestId(`hq-report-cash-sales-${STORE_IDS.closed}`),
  ).toContainText("₩100,000");
  await expect(
    page.getByTestId(`hq-report-cash-sales-${STORE_IDS.empty}`),
  ).toContainText("입력 없음");
  await expect(page.getByTestId("hq-report-cash-sales-total")).toBeInViewport({
    ratio: 1,
  });
  expect(await page.evaluate(() => window.scrollY)).toBe(0);

  await page.goto("/app/reports/cash-sales?month=2026-05");
  await expect(
    page.getByTestId(`hq-report-cash-sales-${STORE_IDS.closed}`),
  ).toContainText("₩777,000");
  await expect(page.getByTestId("hq-report-cash-sales-total")).toContainText(
    "₩777,000",
  );
});

test("지점장은 품목 검토와 매출 검토, 현금 매출 페이지에 접근할 수 없다", async ({
  page,
}) => {
  await login(page, "manager@example.com");

  await page.goto("/app/reports/product-review?date=today");
  await expect(
    page.getByRole("heading", { name: "접근 권한이 없습니다." }),
  ).toBeVisible();

  await page.goto("/app/reports/sales-review?date=today");
  await expect(
    page.getByRole("heading", { name: "접근 권한이 없습니다." }),
  ).toBeVisible();

  await page.goto("/app/reports/cash-sales");
  await expect(
    page.getByRole("heading", { name: "접근 권한이 없습니다." }),
  ).toBeVisible();
});
