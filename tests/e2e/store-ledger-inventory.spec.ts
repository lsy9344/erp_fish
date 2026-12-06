import { randomUUID } from "node:crypto";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { PrismaClient } from "../../generated/prisma/index.js";
import { expectInventoryAuditSnapshot } from "./_helpers/inventory-audit";

const prisma = new PrismaClient();
const STORY_STORE_ID = "store-gangnam";
const THIRTY_PERCENT_DERIVED_KEY_PATTERN =
  /30[%_-]?단가|thirty[_-]?percent|thirty[_-]?percent[_-]?unit[_-]?price|price[_-]?30|margin[_-]?30/i;

test.afterAll(async () => {
  await cleanupStoryTwoFiveData();
  await prisma.$disconnect();
});

async function getHeadquartersUserId() {
  const user = await prisma.user.findUnique({
    where: { email: "hq@example.com" },
    select: { id: true },
  });

  expect(user?.id).toBeTruthy();

  return user!.id;
}

async function login(page: Page) {
  await page.goto("/login");
  await page.getByLabel("로그인 식별자").fill("manager@example.com");
  await page.getByLabel("비밀번호").fill("correct-password");
  await page.getByRole("button", { name: "로그인" }).click();
  await expect(page).toHaveURL(/\/app\//);
}

async function loginAsHq(page: Page) {
  await page.goto("/login");
  await page.getByLabel("로그인 식별자").fill("hq@example.com");
  await page.getByLabel("비밀번호").fill("correct-password");
  await page.getByRole("button", { name: "로그인" }).click();
  await expect(page).toHaveURL(/\/app\//);
}

async function expectInventorySaveSucceeded(page: Page) {
  await expect(
    page.getByRole("status").filter({ hasText: "저장됐습니다." }),
  ).toBeVisible();
}

async function fillVisiblePlannedUnitPrices(page: Page) {
  const tabs = page.getByRole("tab");
  const tabCount = await tabs.count();
  let selectedTabIndex = -1;

  for (let tabIndex = 0; tabIndex < tabCount; tabIndex += 1) {
    const tab = tabs.nth(tabIndex);
    if ((await tab.getAttribute("aria-selected")) === "true") {
      selectedTabIndex = tabIndex;
    }
    await tab.click();

    const inputs = page.locator(
      'input[aria-label$=" 판매가"]:visible, input[aria-label$=" 판매한 가격"]:visible',
    );
    for (
      let inputIndex = 0;
      inputIndex < (await inputs.count());
      inputIndex += 1
    ) {
      const input = inputs.nth(inputIndex);
      if ((await input.inputValue()) === "") {
        await input.fill("20000");
      }
    }
  }

  if (selectedTabIndex >= 0) {
    await tabs.nth(selectedTabIndex).click();
  }
}

function lossSaveButton(page: Page) {
  return page.locator('button[type="submit"]').filter({ hasText: "저장" });
}

function getTodayKstMidnight(inputDate = new Date()) {
  const [year, month, day] = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  })
    .format(inputDate)
    .split("-");

  return new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
}

function getCurrentKstYearMonth() {
  return getTodayKstMidnight().toISOString().slice(0, 7);
}

function getCurrentKstDayOfMonth() {
  return getTodayKstMidnight().getUTCDate();
}

function getPreviousKstMidnight() {
  const date = getTodayKstMidnight();
  date.setUTCDate(date.getUTCDate() - 1);

  return date;
}

async function seedProduct(name: string, category = "냉동", unitPrice = 12000) {
  const actorId = await getHeadquartersUserId();
  const suffix = randomUUID().slice(0, 8);

  const product = await prisma.product.create({
    data: {
      name: `${name} ${suffix}`,
      category,
      spec: "1kg",
      defaultUnitPrice: unitPrice,
      updatedById: actorId,
    },
  });

  // defaultUnitPrice는 nullable이지만 시드에서 항상 단가를 넣으므로 non-null로 좁혀 반환한다.
  return { ...product, defaultUnitPrice: unitPrice };
}

async function upsertLedger(
  closingDate: Date,
  actorId: string,
  status: "IN_PROGRESS" | "HEADQUARTERS_CLOSED" = "IN_PROGRESS",
) {
  return prisma.dailyLedger.upsert({
    where: {
      storeId_closingDate: {
        storeId: STORY_STORE_ID,
        closingDate,
      },
    },
    create: {
      storeId: STORY_STORE_ID,
      closingDate,
      status,
      createdById: actorId,
      updatedById: actorId,
    },
    update: {
      status,
      updatedById: actorId,
    },
  });
}

async function markLossStepReviewed(ledgerId: string, actorId: string) {
  await prisma.dailyLedger.update({
    where: { id: ledgerId },
    data: {
      lossReviewedAt: new Date(),
      lossReviewedById: actorId,
    },
  });
}

async function cleanupStoryTwoFiveData() {
  const products = await prisma.product.findMany({
    where: {
      OR: [
        { name: { startsWith: "스토리2-5" } },
        { name: { startsWith: "활냉)스토리2-5" } },
      ],
    },
    select: { id: true },
  });
  const productIds = products.map((product) => product.id);

  const ledgers = await prisma.dailyLedger.findMany({
    where: { storeId: STORY_STORE_ID },
    select: { id: true },
  });
  const ledgerIds = ledgers.map((ledger) => ledger.id);

  if (ledgerIds.length > 0) {
    await prisma.ledgerInventoryConversion.deleteMany({
      where: { dailyLedgerId: { in: ledgerIds } },
    });
    await prisma.ledgerLossItem.deleteMany({
      where: { dailyLedgerId: { in: ledgerIds } },
    });

    await prisma.ledgerInventoryAdjustment.deleteMany({
      where: { dailyLedgerId: { in: ledgerIds } },
    });
    await prisma.ledgerInventoryItem.deleteMany({
      where: { dailyLedgerId: { in: ledgerIds } },
    });
    await prisma.ledgerPurchaseItem.deleteMany({
      where: { dailyLedgerId: { in: ledgerIds } },
    });
    await prisma.ledgerExpense.deleteMany({
      where: { dailyLedgerId: { in: ledgerIds } },
    });
    await prisma.dailyLedger.deleteMany({
      where: { id: { in: ledgerIds } },
    });
  }

  if (productIds.length > 0) {
    await prisma.storeSalesPricePlan.deleteMany({
      where: { productId: { in: productIds } },
    });
    await prisma.inventoryOpeningSnapshot.deleteMany({
      where: { productId: { in: productIds } },
    });
    await prisma.purchaseStandard.deleteMany({
      where: { productId: { in: productIds } },
    });
    await prisma.product.deleteMany({
      where: { id: { in: productIds } },
    });
  }

  // 손실 시드용 LOSS_TYPE 입력코드 정리(손실 행 삭제 후라 FK 충돌 없음).
  await prisma.ledgerInputCode.deleteMany({
    where: { group: "LOSS_TYPE", name: { startsWith: "스토리2-5" } },
  });
}

test.beforeEach(async () => {
  await cleanupStoryTwoFiveData();
});

test("지점장 재고 화면은 입고별 단가만 보이고 재고·조정 금액은 숨긴다", async ({
  page,
}) => {
  const inventoryResponseBodies: string[] = [];
  page.on("response", async (response) => {
    if (!response.url().includes("/app/store-entry/inventory")) {
      return;
    }

    const contentType = response.headers()["content-type"] ?? "";
    if (
      !/json|text|html|x-component/i.test(contentType) ||
      response.request().resourceType() === "document"
    ) {
      return;
    }

    try {
      inventoryResponseBodies.push(await response.text());
    } catch {
      // Playwright can reject response body reads for redirected or cached assets.
    }
  });

  await login(page);
  const actorId = await getHeadquartersUserId();
  const product = await seedProduct("스토리2-5 민감 차단 광어", "냉동", 987654);
  const ledger = await upsertLedger(getTodayKstMidnight(), actorId);
  const inventoryItem = await prisma.ledgerInventoryItem.create({
    data: {
      dailyLedgerId: ledger.id,
      productId: product.id,
      productName: product.name,
      productCategory: product.category,
      productSpec: product.spec,
      unitPrice: product.defaultUnitPrice,
      previousQuantity: 10,
      purchasedQuantity: 0,
      currentQuantity: 9,
      quantity: 9,
      inventoryAmount: 8_888_886,
      isModified: true,
      createdById: actorId,
      updatedById: actorId,
    },
  });

  await prisma.ledgerInventoryAdjustment.create({
    data: {
      dailyLedgerId: ledger.id,
      productId: product.id,
      ledgerInventoryItemId: inventoryItem.id,
      productName: product.name,
      productCategory: product.category,
      productSpec: product.spec,
      unitPrice: product.defaultUnitPrice,
      beforeQuantity: 10,
      beforeAmount: 9_876_540,
      afterQuantity: 9,
      afterAmount: 8_888_886,
      differenceQuantity: -1,
      differenceAmount: -987_654,
      reason: "민감 금액 차단 확인",
      createdById: actorId,
      updatedById: actorId,
    },
  });

  await page.goto(`/app/store-entry/inventory?storeId=${STORY_STORE_ID}`);

  const row = page.locator("tr").filter({ hasText: product.name });
  await expect(row).toContainText(product.name);
  await expect(row).toContainText("10");
  await expect(row).toContainText("9");
  await expect(row.getByText("고침 완료").first()).toBeVisible();
  // 재고금액은 카드에서 제거됐다(2026-06-25). FIFO 금액 텍스트도 더는 노출하지 않는다.
  await expect(row).not.toContainText("8,888,886원");
  // 입고별 단가는 작업에 필요하므로 보이고, 원금액과 조정 금액은 계속 숨긴다.
  await expect(row).toContainText("기존 재고");
  await expect(row).toContainText("매입 987,654원");
  await expect(row).not.toContainText("9,876,540원");
  await expect(row).not.toContainText("9876540");
  await expect(row).not.toContainText(THIRTY_PERCENT_DERIVED_KEY_PATTERN);

  const responsePayload = inventoryResponseBodies.join("\n");
  // inventoryAmount(FIFO 재고금액)는 노출되므로 차단 목록에서 제외한다.
  expect(responsePayload).not.toMatch(
    /purchaseAmount|lossAmount|beforeAmount|afterAmount|differenceAmount/,
  );
  expect(responsePayload).not.toMatch(THIRTY_PERCENT_DERIVED_KEY_PATTERN);
});

test("가로 재고 카드는 데스크톱 두 품목과 모바일 한 품목을 순서대로 배치한다", async ({
  page,
}, testInfo: TestInfo) => {
  await login(page);
  const actorId = await getHeadquartersUserId();
  const product = await seedProduct(
    "스토리2-5 2열 카드 아주 긴 이름의 자연산 광어",
    "생물",
  );
  const convertedProductName = `활냉)${product.name}`;
  const secondProduct = await seedProduct(
    "스토리2-5 2열 카드 아주 긴 이름의 대형 연어",
  );
  const ledger = await upsertLedger(getTodayKstMidnight(), actorId);
  const inventoryItems = [];
  for (const [index, item] of [product, secondProduct].entries()) {
    inventoryItems.push(
      await prisma.ledgerInventoryItem.create({
        data: {
          dailyLedgerId: ledger.id,
          productId: item.id,
          productName: item.name,
          productCategory: item.category,
          productSpec: item.spec,
          unitPrice: item.defaultUnitPrice,
          previousQuantity: index === 0 ? 0 : 2,
          purchasedQuantity: index === 0 ? 8 : 0,
          currentQuantity: index === 0 ? 8 : 2,
          quantity: index === 0 ? 8 : 2,
          inventoryAmount: index === 0 ? 92_000 : 24_000,
          isModified: false,
          createdById: actorId,
          updatedById: actorId,
        },
      }),
    );
  }
  const oldPurchaseId = randomUUID();
  const newPurchaseId = randomUUID();
  const oldPurchaseOrigin = `layout-source-old-${product.id}`;
  const newPurchaseOrigin = `layout-source-new-${product.id}`;
  await prisma.ledgerPurchaseItem.createMany({
    data: [
      {
        id: oldPurchaseId,
        lotOriginKey: oldPurchaseOrigin,
        dailyLedgerId: ledger.id,
        productId: product.id,
        sourceType: "MANUAL",
        productName: product.name,
        productCategory: product.category,
        productSpec: product.spec,
        unitPrice: 10_000,
        quantity: 2,
        amount: 20_000,
        createdById: actorId,
        updatedById: actorId,
      },
      {
        id: newPurchaseId,
        lotOriginKey: newPurchaseOrigin,
        dailyLedgerId: ledger.id,
        productId: product.id,
        sourceType: "MANUAL",
        productName: product.name,
        productCategory: product.category,
        productSpec: product.spec,
        unitPrice: 12_000,
        quantity: 6,
        amount: 72_000,
        createdById: actorId,
        updatedById: actorId,
      },
    ],
  });
  await prisma.ledgerInventoryFifoLot.createMany({
    data: [
      {
        lotOriginKey: oldPurchaseOrigin,
        dailyLedgerId: ledger.id,
        ledgerInventoryItemId: inventoryItems[0]!.id,
        productId: product.id,
        sourceType: "PURCHASE",
        sourcePurchaseItemId: oldPurchaseId,
        unitPrice: 10_000,
        originalQuantity: 2,
        consumedQuantity: 0,
        remainingQuantity: 2,
        originalAmount: 20_000,
        consumedAmount: 0,
        remainingAmount: 20_000,
        sortOrder: 0,
        sourceBusinessDate: getPreviousKstMidnight(),
      },
      {
        lotOriginKey: newPurchaseOrigin,
        dailyLedgerId: ledger.id,
        ledgerInventoryItemId: inventoryItems[0]!.id,
        productId: product.id,
        sourceType: "PURCHASE",
        sourcePurchaseItemId: newPurchaseId,
        unitPrice: 12_000,
        originalQuantity: 6,
        consumedQuantity: 0,
        remainingQuantity: 6,
        originalAmount: 72_000,
        consumedAmount: 0,
        remainingAmount: 72_000,
        sortOrder: 1,
        sourceBusinessDate: ledger.closingDate,
      },
      {
        lotOriginKey: `layout-target-${secondProduct.id}`,
        dailyLedgerId: ledger.id,
        ledgerInventoryItemId: inventoryItems[1]!.id,
        productId: secondProduct.id,
        sourceType: "LEGACY_OPENING",
        unitPrice: 12_000,
        originalQuantity: 2,
        consumedQuantity: 0,
        remainingQuantity: 2,
        originalAmount: 24_000,
        consumedAmount: 0,
        remainingAmount: 24_000,
        sortOrder: 0,
        sourceBusinessDate: ledger.closingDate,
      },
    ],
  });
  await markLossStepReviewed(ledger.id, actorId);

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/app/store-entry/inventory?storeId=${STORY_STORE_ID}`);
  const tableBody = page
    .getByRole("table", { name: "재고 품목" })
    .locator("tbody");
  const firstRow = page
    .locator("tr")
    .filter({ has: page.getByText(product.name, { exact: true }) });
  const secondRow = page
    .locator("tr")
    .filter({ has: page.getByText(secondProduct.name, { exact: true }) });
  const inventoryTableContainer = page
    .getByRole("table", { name: "재고 품목" })
    .locator("..");
  await expect(tableBody).toBeVisible();
  await expect(firstRow.getByText("생물", { exact: true })).toBeVisible();
  await expect(secondRow.getByText("냉동", { exact: true })).toBeVisible();
  await expect(firstRow).toContainText("마지막 입고일");
  await expect(firstRow).toContainText(/2026-\d{2}-\d{2}/);
  await expect
    .poll(() =>
      tableBody.evaluate(
        (element) =>
          getComputedStyle(element).gridTemplateColumns.trim().split(/\s+/)
            .length,
      ),
    )
    .toBe(2);
  const desktopFirstBox = await firstRow.boundingBox();
  const desktopSecondBox = await secondRow.boundingBox();
  expect(desktopFirstBox).not.toBeNull();
  expect(desktopSecondBox).not.toBeNull();
  expect(desktopFirstBox?.y).toBeCloseTo(desktopSecondBox?.y ?? 0, 0);
  expect(desktopFirstBox?.x).not.toBeCloseTo(desktopSecondBox?.x ?? 0, 0);
  expect(desktopFirstBox?.height).toBeCloseTo(desktopSecondBox?.height ?? 0, 0);
  const firstActions = firstRow.locator("[data-inventory-card-actions]");
  const secondActions = secondRow.locator("[data-inventory-card-actions]");
  const firstActionsBox = await firstActions.boundingBox();
  const secondActionsBox = await secondActions.boundingBox();
  expect(
    Math.abs((firstActionsBox?.y ?? 0) - (secondActionsBox?.y ?? 0)),
  ).toBeLessThanOrEqual(1);
  const conversionButton = firstRow.getByRole("button", {
    name: /일부 냉동 전환/,
  });
  await expect(conversionButton).toBeEnabled();
  await expect(
    secondRow.getByRole("button", { name: /냉동 전환/ }),
  ).toHaveCount(0);
  await conversionButton.click();
  const conversionDialog = page.getByRole("dialog", {
    name: "일부 냉동 전환",
  });
  await expect(
    conversionDialog.getByRole("combobox", { name: "옮길 냉동 품목" }),
  ).toHaveCount(0);
  await expect(conversionDialog).toContainText(convertedProductName);
  await expect(conversionDialog).toContainText(product.spec);
  await conversionDialog.getByLabel("냉동 전환 수량").fill("3");
  await expect(conversionDialog).toContainText("8개 → 5개");
  await expect(conversionDialog).toContainText("0개 → 3개");
  await conversionDialog
    .getByRole("button", { name: "냉동으로 옮기기" })
    .click();
  await expect(conversionDialog).toBeHidden();
  await expect(page.getByText(/3개를 냉동 재고로 옮겼습니다/)).toBeVisible();

  const convertedProduct = await prisma.product.findUnique({
    where: {
      name_category_spec: {
        name: convertedProductName,
        category: "냉동",
        spec: product.spec,
      },
    },
  });
  expect(convertedProduct).toMatchObject({
    name: convertedProductName,
    category: "냉동",
    spec: product.spec,
    defaultUnitPrice: null,
    isActive: true,
  });
  const convertedTargetRow = page
    .locator("tr")
    .filter({ has: page.getByText(convertedProductName, { exact: true }) });
  const conversionDate = getTodayKstMidnight();
  const conversionArrivalLabel = `${conversionDate.getUTCMonth() + 1}월 ${conversionDate.getUTCDate()}일 입고`;
  await expect(convertedTargetRow).toContainText("입고분별 판매가");
  await expect(convertedTargetRow).toContainText(conversionArrivalLabel);
  await expect(convertedTargetRow).toContainText("매입 10,000원");
  await expect(convertedTargetRow).toContainText("매입 12,000원");
  await expect(
    convertedTargetRow.locator('input[aria-label$=" 판매가"]'),
  ).toHaveCount(2);
  await fillVisiblePlannedUnitPrices(page);
  const targetPriceInputs = convertedTargetRow.locator(
    'input[aria-label$=" 판매가"]',
  );
  await targetPriceInputs.nth(0).fill("15000");
  await targetPriceInputs.nth(1).fill("17000");
  await page.getByRole("button", { name: "저장", exact: true }).click();
  await expectInventorySaveSucceeded(page);
  const savedTargetPrices = await prisma.ledgerLotSalesPricePlan.findMany({
    where: {
      dailyLedgerId: ledger.id,
      productId: convertedProduct!.id,
    },
    select: { plannedUnitPrice: true },
  });
  expect(
    savedTargetPrices
      .map((price) => price.plannedUnitPrice)
      .sort((left, right) => left - right),
  ).toEqual([15_000, 17_000]);
  await page.reload();
  const reloadedTargetPriceInputs = page
    .locator("tr")
    .filter({ has: page.getByText(convertedProductName, { exact: true }) })
    .locator('input[aria-label$=" 판매가"]');
  await expect(reloadedTargetPriceInputs.nth(0)).toHaveValue("15,000");
  await expect(reloadedTargetPriceInputs.nth(1)).toHaveValue("17,000");

  const convertedItems = await prisma.ledgerInventoryItem.findMany({
    where: {
      dailyLedgerId: ledger.id,
      productId: {
        in: [product.id, secondProduct.id, convertedProduct!.id],
      },
    },
    select: {
      productId: true,
      currentQuantity: true,
      conversionInQuantity: true,
      conversionOutQuantity: true,
      inventoryAmount: true,
    },
  });
  const convertedSource = convertedItems.find(
    (item) => item.productId === product.id,
  );
  const convertedTarget = convertedItems.find(
    (item) => item.productId === convertedProduct!.id,
  );
  expect(Number(convertedSource?.currentQuantity)).toBe(5);
  expect(Number(convertedSource?.conversionOutQuantity)).toBe(3);
  expect(convertedSource?.inventoryAmount).toBe(60_000);
  expect(Number(convertedTarget?.currentQuantity)).toBe(3);
  expect(Number(convertedTarget?.conversionInQuantity)).toBe(3);
  expect(convertedTarget?.inventoryAmount).toBe(32_000);
  expect(
    Number(
      convertedItems.find((item) => item.productId === secondProduct.id)
        ?.currentQuantity,
    ),
  ).toBe(2);

  const conversion = await prisma.ledgerInventoryConversion.findFirstOrThrow({
    where: { dailyLedgerId: ledger.id, sourceProductId: product.id },
    include: { allocations: { orderBy: { sortOrder: "asc" } } },
  });
  expect(Number(conversion.quantity)).toBe(3);
  expect(conversion.targetProductId).toBe(convertedProduct!.id);
  expect(
    conversion.allocations.map((allocation) => ({
      sourceBusinessDate: allocation.sourceBusinessDate?.toISOString(),
      quantity: Number(allocation.quantity),
      unitCost: allocation.unitCost,
      costAmount: allocation.costAmount,
    })),
  ).toEqual([
    {
      sourceBusinessDate: getPreviousKstMidnight().toISOString(),
      quantity: 2,
      unitCost: 10_000,
      costAmount: 20_000,
    },
    {
      sourceBusinessDate: ledger.closingDate.toISOString(),
      quantity: 1,
      unitCost: 12_000,
      costAmount: 12_000,
    },
  ]);
  const convertedLots = await prisma.ledgerInventoryFifoLot.findMany({
    where: { dailyLedgerId: ledger.id, productId: convertedProduct!.id },
    orderBy: { sortOrder: "asc" },
    select: {
      lotOriginKey: true,
      sourceBusinessDate: true,
      unitPrice: true,
      remainingQuantity: true,
    },
  });
  expect(
    convertedLots.map((lot) => ({
      sourceBusinessDate: lot.sourceBusinessDate?.toISOString(),
      unitPrice: lot.unitPrice,
      remainingQuantity: Number(lot.remainingQuantity),
    })),
  ).toEqual([
    {
      sourceBusinessDate: ledger.closingDate.toISOString(),
      unitPrice: 10_000,
      remainingQuantity: 2,
    },
    {
      sourceBusinessDate: ledger.closingDate.toISOString(),
      unitPrice: 12_000,
      remainingQuantity: 1,
    },
  ]);
  expect(new Set(convertedLots.map((lot) => lot.lotOriginKey)).size).toBe(2);
  const saleAndLossPollution = await prisma.ledgerInventoryFifoLot.aggregate({
    where: { dailyLedgerId: ledger.id },
    _sum: { soldQuantity: true, lossQuantity: true },
  });
  expect(Number(saleAndLossPollution._sum.soldQuantity)).toBe(0);
  expect(Number(saleAndLossPollution._sum.lossQuantity)).toBe(0);
  await expect
    .poll(() =>
      inventoryTableContainer.evaluate(
        (element) => element.scrollWidth <= element.clientWidth,
      ),
    )
    .toBe(true);
  await page.screenshot({
    path: testInfo.outputPath("inventory-input-desktop-2col.png"),
    fullPage: true,
  });

  await page.setViewportSize({ width: 1366, height: 768 });
  await page.reload();
  await expect
    .poll(() =>
      tableBody.evaluate(
        (element) =>
          getComputedStyle(element).gridTemplateColumns.trim().split(/\s+/)
            .length,
      ),
    )
    .toBe(2);
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    )
    .toBe(true);
  await page.screenshot({
    path: testInfo.outputPath("inventory-input-desktop-1366-2col.png"),
    fullPage: true,
  });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await expect
    .poll(() =>
      tableBody.evaluate(
        (element) =>
          getComputedStyle(element).gridTemplateColumns.trim().split(/\s+/)
            .length,
      ),
    )
    .toBe(1);
  const mobileFirstBox = await firstRow.boundingBox();
  const mobileSecondBox = await secondRow.boundingBox();
  expect(mobileFirstBox).not.toBeNull();
  expect(mobileSecondBox).not.toBeNull();
  expect(mobileFirstBox?.x).toBeCloseTo(mobileSecondBox?.x ?? 0, 0);
  expect(mobileFirstBox?.y).not.toBeCloseTo(mobileSecondBox?.y ?? 0, 0);
  await expect
    .poll(() =>
      inventoryTableContainer.evaluate(
        (element) => element.scrollWidth <= element.clientWidth,
      ),
    )
    .toBe(true);
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    )
    .toBe(true);
  await page.screenshot({
    path: testInfo.outputPath("inventory-input-mobile-1col.png"),
    fullPage: true,
  });
});

test("월초 스냅샷 기준 전일재고를 프리필하고 저장 후 수정 행을 유지한다", async ({
  page,
}) => {
  await login(page);
  const actorId = await getHeadquartersUserId();
  const ledger = await upsertLedger(getTodayKstMidnight(), actorId);
  await markLossStepReviewed(ledger.id, actorId);
  const product = await seedProduct("스토리2-5 월초 광어", "냉동", 12000);
  const untouchedProduct = await seedProduct(
    "스토리2-5 월초 연어",
    "냉동",
    15000,
  );

  await prisma.inventoryOpeningSnapshot.create({
    data: {
      storeId: STORY_STORE_ID,
      yearMonth: getCurrentKstYearMonth(),
      productId: product.id,
      productName: product.name,
      productCategory: product.category,
      productSpec: product.spec,
      unitPrice: product.defaultUnitPrice,
      quantity: 7,
    },
  });
  await prisma.inventoryOpeningSnapshot.create({
    data: {
      storeId: STORY_STORE_ID,
      yearMonth: getCurrentKstYearMonth(),
      productId: untouchedProduct.id,
      productName: untouchedProduct.name,
      productCategory: untouchedProduct.category,
      productSpec: untouchedProduct.spec,
      unitPrice: untouchedProduct.defaultUnitPrice,
      quantity: 5,
    },
  });

  await page.goto(`/app/store-entry/inventory?storeId=${STORY_STORE_ID}`);

  await expect(page.getByRole("heading", { name: "재고 입력" })).toBeVisible();
  await expect(page.getByText(/월초 이월 재고를 불러왔습니다/)).toBeVisible();
  await expect(page.getByRole("tab", { name: "냉동" })).toBeVisible();
  await expect(page.getByRole("tab", { name: "생물" })).toBeVisible();
  await expect(page.getByText(product.name)).toBeVisible();
  await expect(page.getByText("7").first()).toBeVisible();
  await page
    .getByRole("button", { name: `${product.name} 전일재고 이력 보기` })
    .click();

  const snapshotDialog = page.getByRole("dialog", { name: "전일재고 이력" });
  await expect(snapshotDialog).toBeVisible();
  await expect(snapshotDialog).toContainText(product.name);
  await expect(snapshotDialog).toContainText("월초 스냅샷");
  await expect(snapshotDialog).toContainText("현재 장부 전일재고");
  await expect(snapshotDialog).toContainText("날짜별 수량 흐름");
  await expect(snapshotDialog).toContainText("월초 스냅샷 수량");
  await expect(snapshotDialog).toContainText(getCurrentKstYearMonth());
  await expect(snapshotDialog).toContainText("7개");
  await snapshotDialog.getByRole("button", { name: "Close" }).click();

  const currentQuantityInput = page.getByLabel(`${product.name} 당일재고`, {
    exact: true,
  });
  await currentQuantityInput.fill("9.25");
  await page
    .getByLabel(`${product.name} 재고 조정 이유`)
    .fill("실사 재고 차이");
  await fillVisiblePlannedUnitPrices(page);
  await page.getByRole("button", { name: "저장", exact: true }).click();
  await expectInventorySaveSucceeded(page);

  await page.reload();

  await expect(
    page.getByLabel(`${product.name} 당일재고`, { exact: true }),
  ).toHaveValue("9.25");
  await expect(
    page.getByLabel(`${untouchedProduct.name} 당일재고`, { exact: true }),
  ).toHaveValue("5");

  const untouchedRow = await prisma.ledgerInventoryItem.findUnique({
    where: {
      dailyLedgerId_productId: {
        dailyLedgerId: ledger.id,
        productId: untouchedProduct.id,
      },
    },
  });
  expect(untouchedRow?.carryoverSource).toBe("OPENING_SNAPSHOT");
  expect(untouchedRow?.previousQuantity.toString()).toBe("5");

  const savedProductRow = await prisma.ledgerInventoryItem.findUnique({
    where: {
      dailyLedgerId_productId: {
        dailyLedgerId: ledger.id,
        productId: product.id,
      },
    },
  });
  expect(savedProductRow?.currentQuantity?.toString()).toBe("9.25");
  expect(savedProductRow?.quantity?.toString()).toBe("9.25");

  const audit = await prisma.auditLog.findFirstOrThrow({
    where: { action: "ledger.inventory.saved", targetId: ledger.id },
    orderBy: { createdAt: "desc" },
  });
  expectInventoryAuditSnapshot(audit.before);
  expectInventoryAuditSnapshot(audit.after);
  expect(audit.before).toHaveProperty(
    "items",
    expect.arrayContaining([
      expect.objectContaining({
        id: untouchedProduct.id,
        productId: untouchedProduct.id,
        previousQuantity: 5,
        previousQuantityDetail: expect.objectContaining({
          source: "OPENING_SNAPSHOT",
          sourceYearMonth: getCurrentKstYearMonth(),
          sourceQuantity: 5,
        }),
      }),
    ]),
  );

  const productRow = page.locator("tr").filter({ hasText: product.name });
  await expect(productRow.getByText("수정됨").first()).toBeVisible();
  await expect(productRow.getByText("고침 완료").first()).toBeVisible();
  await expect(productRow).toHaveAttribute("aria-label", /수정됨/);
  await expect(productRow).toHaveAttribute("aria-label", /고침 완료/);
});

test("직전 본사 마감 장부의 당일재고를 이후 영업일 전일재고로 불러온다", async ({
  page,
}) => {
  test.skip(
    getCurrentKstDayOfMonth() === 1,
    "월 1일에는 같은 달의 이전 영업일 마감 장부가 존재할 수 없어 월초 스냅샷 케이스로 검증한다.",
  );

  await login(page);
  const actorId = await getHeadquartersUserId();
  const product = await seedProduct("스토리2-5 전일 우럭", "생물", 8000);

  const previousLedger = await prisma.dailyLedger.create({
    data: {
      storeId: STORY_STORE_ID,
      closingDate: getPreviousKstMidnight(),
      status: "HEADQUARTERS_CLOSED",
      createdById: actorId,
      updatedById: actorId,
    },
  });

  await prisma.ledgerInventoryItem.create({
    data: {
      dailyLedgerId: previousLedger.id,
      productId: product.id,
      productName: product.name,
      productCategory: product.category,
      productSpec: product.spec,
      unitPrice: product.defaultUnitPrice,
      previousQuantity: 4,
      purchasedQuantity: 0,
      currentQuantity: 11,
      inventoryAmount: 88000,
      carryoverSource: "MANUAL",
      carryoverStatus: "DATA_INSUFFICIENT",
      createdById: actorId,
      updatedById: actorId,
    },
  });

  const ledger = await upsertLedger(getTodayKstMidnight(), actorId);
  await markLossStepReviewed(ledger.id, actorId);

  await page.goto(`/app/store-entry/inventory?storeId=${STORY_STORE_ID}`);
  await page.getByRole("tab", { name: "생물" }).click();

  await expect(page.getByText(product.name)).toBeVisible();
  await expect(
    page.locator("tr").filter({ hasText: product.name }),
  ).toContainText("11");
  await page
    .getByRole("button", { name: `${product.name} 전일재고 이력 보기` })
    .click();

  const ledgerDialog = page.getByRole("dialog", { name: "전일재고 이력" });
  await expect(ledgerDialog).toBeVisible();
  await expect(ledgerDialog).toContainText(product.name);
  await expect(ledgerDialog).toContainText("직전 본사 마감 장부");
  await expect(ledgerDialog).toContainText("날짜별 수량 흐름");
  await expect(ledgerDialog).toContainText("기준 장부 시작 수량");
  await expect(ledgerDialog).toContainText("기준 장부 마감 수량");
  await expect(ledgerDialog).toContainText("현재 장부 전일재고");
  await expect(ledgerDialog).toContainText(
    getPreviousKstMidnight().toISOString().slice(0, 10),
  );
  await expect(ledgerDialog).toContainText("본사 마감");
  await expect(ledgerDialog).toContainText("11개");
});

test("상단 재고 검색으로 다른 탭의 품목 위치로 바로 이동한다", async ({
  page,
}) => {
  await login(page);
  const actorId = await getHeadquartersUserId();
  const liveProduct = await seedProduct("스토리검색 생물 도미", "생물");
  const frozenProduct = await seedProduct("스토리검색 냉동 갈치");
  const ledger = await upsertLedger(getTodayKstMidnight(), actorId);
  for (const item of [liveProduct, frozenProduct]) {
    await prisma.ledgerInventoryItem.create({
      data: {
        dailyLedgerId: ledger.id,
        productId: item.id,
        productName: item.name,
        productCategory: item.category,
        productSpec: item.spec,
        unitPrice: item.defaultUnitPrice,
        previousQuantity: 3,
        purchasedQuantity: 0,
        currentQuantity: 3,
        quantity: 3,
        inventoryAmount: 36_000,
        createdById: actorId,
        updatedById: actorId,
      },
    });
  }
  await markLossStepReviewed(ledger.id, actorId);

  await page.goto(`/app/store-entry/inventory?storeId=${STORY_STORE_ID}`);
  await page.getByRole("tab", { name: "냉동" }).click();
  await expect(page.getByText(liveProduct.name)).toHaveCount(0);

  await page.getByLabel("재고 품목 검색").fill("검색 생물 도미");
  const results = page.getByRole("list", { name: "재고 검색 결과" });
  await expect(results.getByRole("button")).toHaveCount(1);
  await results
    .getByRole("button", { name: new RegExp(liveProduct.name) })
    .click();

  await expect(page.getByRole("tab", { name: "생물" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  const liveRow = page
    .locator("tr")
    .filter({ has: page.getByText(liveProduct.name, { exact: true }) });
  await expect(liveRow).toHaveAttribute("data-focused", "true");
  await expect(liveRow).toBeInViewport();
  await expect(page.getByLabel("재고 품목 검색")).toHaveValue("");
});

// 상단 "전날 재고 보기" 모달은 전일 판매량과 남은 재고의 마지막 입고일을 보여주되,
// 금액·단가·원가·마진은 보여주지 않는다. 전날 장부 수정 링크도 없다.
test("지점장은 전날 재고를 분류하고 판매량·마지막 입고일만 안전하게 본다", async ({
  page,
}) => {
  test.skip(
    getCurrentKstDayOfMonth() === 1,
    "월 1일에는 같은 달의 이전 영업일 마감 장부가 존재할 수 없다.",
  );

  await login(page);
  const actorId = await getHeadquartersUserId();
  // 단가/금액을 눈에 띄는 큰 값으로 둬서 모달에 새면 바로 잡히게 한다.
  const product = await seedProduct("스토리2-5 전날보기 대구", "생물", 777_777);
  const frozenProduct = await seedProduct(
    "스토리2-5 전날보기 냉동 대구",
    "냉동",
    666_666,
  );

  const previousLedger = await prisma.dailyLedger.create({
    data: {
      storeId: STORY_STORE_ID,
      closingDate: getPreviousKstMidnight(),
      status: "HEADQUARTERS_CLOSED",
      createdById: actorId,
      updatedById: actorId,
    },
  });

  const previousItem = await prisma.ledgerInventoryItem.create({
    data: {
      dailyLedgerId: previousLedger.id,
      productId: product.id,
      productName: product.name,
      productCategory: product.category,
      productSpec: product.spec,
      unitPrice: product.defaultUnitPrice,
      previousQuantity: 10,
      purchasedQuantity: 5,
      currentQuantity: 8,
      inventoryAmount: 6_222_216,
      carryoverSource: "MANUAL",
      carryoverStatus: "DATA_INSUFFICIENT",
      createdById: actorId,
      updatedById: actorId,
    },
  });
  const frozenPreviousItem = await prisma.ledgerInventoryItem.create({
    data: {
      dailyLedgerId: previousLedger.id,
      productId: frozenProduct.id,
      productName: frozenProduct.name,
      productCategory: frozenProduct.category,
      productSpec: frozenProduct.spec,
      unitPrice: frozenProduct.defaultUnitPrice,
      previousQuantity: 4,
      purchasedQuantity: 0,
      currentQuantity: 3,
      inventoryAmount: 1_999_998,
      carryoverSource: "MANUAL",
      carryoverStatus: "DATA_INSUFFICIENT",
      createdById: actorId,
      updatedById: actorId,
    },
  });
  const latestArrivalDate = new Date(
    getPreviousKstMidnight().getTime() - 2 * 86_400_000,
  );
  await prisma.ledgerInventoryFifoLot.createMany({
    data: [
      {
        dailyLedgerId: previousLedger.id,
        ledgerInventoryItemId: previousItem.id,
        productId: product.id,
        sourceType: "PURCHASE",
        sourceBusinessDate: latestArrivalDate,
        unitPrice: product.defaultUnitPrice,
        originalQuantity: 8,
        consumedQuantity: 0,
        remainingQuantity: 8,
        originalAmount: 6_222_216,
        consumedAmount: 0,
        remainingAmount: 6_222_216,
        sortOrder: 0,
      },
      {
        dailyLedgerId: previousLedger.id,
        ledgerInventoryItemId: frozenPreviousItem.id,
        productId: frozenProduct.id,
        sourceType: "PURCHASE",
        sourceBusinessDate: latestArrivalDate,
        unitPrice: frozenProduct.defaultUnitPrice,
        originalQuantity: 3,
        consumedQuantity: 0,
        remainingQuantity: 3,
        originalAmount: 1_999_998,
        consumedAmount: 0,
        remainingAmount: 1_999_998,
        sortOrder: 0,
      },
    ],
  });

  await upsertLedger(getTodayKstMidnight(), actorId);

  await page.goto(`/app/store-entry/inventory?storeId=${STORY_STORE_ID}`);
  const previousStockButton = page.getByRole("button", {
    name: "전날 재고 보기",
    exact: true,
  });
  await expect(previousStockButton).toHaveCount(1);
  await previousStockButton.click();

  const dialog = page.getByRole("dialog", { name: "전날 재고 보기" });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(product.name);
  await expect(dialog).toContainText(frozenProduct.name);
  await expect(dialog).toContainText(product.spec);
  await expect(
    dialog.getByRole("columnheader", { name: "전날 기준 판매량" }),
  ).toBeVisible();
  await expect(
    dialog.getByRole("columnheader", { name: "마지막 입고일" }),
  ).toBeVisible();
  await expect(
    dialog.getByRole("columnheader", { name: "FIFO 기준일" }),
  ).toHaveCount(0);
  const biologicalRow = dialog.locator("tr").filter({ hasText: product.name });
  await expect(biologicalRow).toContainText("7");
  await expect(biologicalRow).toContainText(
    latestArrivalDate.toISOString().slice(0, 10),
  );
  const categoryFilter = dialog.getByLabel("전날 재고 분류");
  await categoryFilter.getByText("냉동", { exact: true }).click();
  await expect(dialog).not.toContainText(product.name);
  await expect(dialog).toContainText(frozenProduct.name);
  await categoryFilter.getByText("생물", { exact: true }).click();
  await expect(dialog).toContainText(product.name);
  await expect(dialog).not.toContainText(frozenProduct.name);
  // 금액·단가는 노출되지 않는다.
  await expect(dialog).not.toContainText("777,777");
  await expect(dialog).not.toContainText("666,666");
  await expect(dialog).not.toContainText("6,222,216");
  await expect(dialog).not.toContainText("1,999,998");
  await expect(dialog).not.toContainText("원");
  // 전날 장부 수정 링크는 없다.
  await expect(dialog.getByRole("link")).toHaveCount(0);

  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(dialog).toBeHidden();
  await previousStockButton.focus();
  await expect(previousStockButton).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(dialog).toBeVisible();
});

test("직전 장부가 미마감이면 검토 필요 후보를 보여주고 저장을 허용한다", async ({
  page,
}) => {
  test.skip(
    getCurrentKstDayOfMonth() === 1,
    "월 1일에는 같은 달의 이전 영업일 미마감 장부가 존재할 수 없어 월초 이월 흐름으로 검증한다.",
  );

  await login(page);
  const actorId = await getHeadquartersUserId();
  const product = await seedProduct("스토리2-5 검토 꽃게", "냉동", 5000);
  const previousLedger = await prisma.dailyLedger.create({
    data: {
      storeId: STORY_STORE_ID,
      closingDate: getPreviousKstMidnight(),
      status: "IN_PROGRESS",
      createdById: actorId,
      updatedById: actorId,
    },
  });

  await prisma.ledgerInventoryItem.create({
    data: {
      dailyLedgerId: previousLedger.id,
      productId: product.id,
      productName: product.name,
      productCategory: product.category,
      productSpec: product.spec,
      unitPrice: product.defaultUnitPrice,
      previousQuantity: 0,
      purchasedQuantity: 0,
      currentQuantity: 6,
      quantity: 6,
      inventoryAmount: 30000,
      carryoverSource: "MANUAL",
      carryoverStatus: "DATA_INSUFFICIENT",
      createdById: actorId,
      updatedById: actorId,
    },
  });

  const ledger = await upsertLedger(getTodayKstMidnight(), actorId);
  await markLossStepReviewed(ledger.id, actorId);

  await page.goto(`/app/store-entry/inventory?storeId=${STORY_STORE_ID}`);

  await expect(page.getByText(/검토 필요 상태/)).toBeVisible();
  const row = page.locator("tr").filter({ hasText: product.name });
  await expect(row.getByText("검토 필요").first()).toBeVisible();
  await expect(row).toContainText("6");
  await page.getByLabel(`${product.name} 당일재고`, { exact: true }).fill("6");
  await fillVisiblePlannedUnitPrices(page);
  await page.getByRole("button", { name: "저장", exact: true }).click();
  await expectInventorySaveSucceeded(page);
});

test("전일 근거가 없으면 근거 없는 활성 품목을 자동 표시하지 않고 품목 추가로만 입력한다", async ({
  page,
}) => {
  await login(page);
  const actorId = await getHeadquartersUserId();
  const product = await seedProduct("스토리2-5 이월 공백 고등어", "냉동", 5000);
  const ledger = await upsertLedger(getTodayKstMidnight(), actorId);
  await markLossStepReviewed(ledger.id, actorId);

  await page.goto(`/app/store-entry/inventory?storeId=${STORY_STORE_ID}`);

  // 전일/월초 근거 없음 안내는 계속 보여주되, 근거 없는 활성 품목을 0개 행으로 자동
  // 펼치지는 않는다.
  await expect(
    page.getByText(/오늘 매입·손실·저장 품목만 표시합니다/).first(),
  ).toBeVisible();
  await expect(
    page.locator("tr").filter({ hasText: product.name }),
  ).toHaveCount(0);

  // 품목 추가로 직접 넣어야 표에 행이 생기고, 추가 행은 0개가 아니라 빈 입력으로 시작한다.
  const manualProductSelect = page.getByLabel("추가할 품목 선택");
  await manualProductSelect.selectOption(product.id);
  await expect(manualProductSelect).toHaveValue(product.id);
  await page.getByRole("button", { name: "추가" }).click();

  const row = page.locator("tr").filter({ hasText: product.name });
  await expect(row.getByText("직접 입력").first()).toBeVisible();
  // exact 매칭으로 "당일재고 바꾼 이유" 입력과의 라벨 충돌을 피한다.
  const currentQuantityInput = page.getByLabel(`${product.name} 당일재고`, {
    exact: true,
  });
  await expect(currentQuantityInput).toHaveValue("");

  // 입력 후 저장하면 재조회 시 저장 행으로 보인다.
  await currentQuantityInput.fill("3");
  await page.getByLabel(`${product.name} 매입단가`).fill("7000");
  await fillVisiblePlannedUnitPrices(page);
  await page.getByRole("button", { name: "저장", exact: true }).click();
  await expectInventorySaveSucceeded(page);

  const savedItem = await prisma.ledgerInventoryItem.findUnique({
    where: {
      dailyLedgerId_productId: {
        dailyLedgerId: ledger.id,
        productId: product.id,
      },
    },
    select: {
      unitPrice: true,
      quantity: true,
      inventoryAmount: true,
    },
  });
  expect(savedItem?.unitPrice).toBe(7000);
  expect(savedItem?.quantity?.toString()).toBe("3");
  expect(savedItem?.inventoryAmount).toBe(21000);

  const fifoLot = await prisma.ledgerInventoryFifoLot.findFirst({
    where: { dailyLedgerId: ledger.id, productId: product.id },
    select: {
      sourceType: true,
      unitPrice: true,
      originalQuantity: true,
      originalAmount: true,
      remainingQuantity: true,
      remainingAmount: true,
    },
  });
  expect(fifoLot?.sourceType).toBe("LEGACY_OPENING");
  expect(fifoLot?.unitPrice).toBe(7000);
  expect(fifoLot?.originalQuantity.toString()).toBe("3");
  expect(fifoLot?.originalAmount).toBe(21000);
  expect(fifoLot?.remainingQuantity.toString()).toBe("3");
  expect(fifoLot?.remainingAmount).toBe(21000);

  await page.reload();
  await expect(
    page.getByLabel(`${product.name} 당일재고`, { exact: true }),
  ).toHaveValue("3");
  await expect(
    page
      .locator("tr")
      .filter({ hasText: product.name })
      .getByText("고칠 내용 있음"),
  ).toHaveCount(0);

  await fillVisiblePlannedUnitPrices(page);
  await page.getByRole("button", { name: "저장", exact: true }).click();
  await expectInventorySaveSucceeded(page);
});

test("당일 매입이 있는 품목은 전일 근거가 없어도 기본 표에 보인다", async ({
  page,
}) => {
  await login(page);
  const actorId = await getHeadquartersUserId();
  const product = await seedProduct("스토리2-5 당일 매입 병어", "냉동", 6000);
  const ledger = await upsertLedger(getTodayKstMidnight(), actorId);

  await prisma.ledgerPurchaseItem.create({
    data: {
      dailyLedgerId: ledger.id,
      productId: product.id,
      productName: product.name,
      productCategory: product.category,
      productSpec: product.spec,
      unitPrice: product.defaultUnitPrice,
      quantity: 6,
      amount: 6 * product.defaultUnitPrice,
      createdById: actorId,
      updatedById: actorId,
    },
  });

  await page.goto(`/app/store-entry/inventory?storeId=${STORY_STORE_ID}`);

  const row = page.locator("tr").filter({ hasText: product.name });
  await expect(row).toBeVisible();
  await expect(row.getByText("오늘 매입").first()).toBeVisible();
  // 근거 없는 품목 자동 표시를 막아도 매입 품목은 품목 추가 후보가 아니라 표에 있어야 한다.
  await expect(row).toContainText("6");
});

test("당일매입만 있는 생물도 당일재고 저장 전에 냉동 전환할 수 있다", async ({
  page,
}) => {
  await login(page);
  const actorId = await getHeadquartersUserId();
  const product = await seedProduct(
    "스토리2-5 당일매입 전환 광어",
    "생물",
    10_000,
  );
  const ledger = await upsertLedger(getTodayKstMidnight(), actorId);
  const purchaseId = randomUUID();

  await prisma.ledgerPurchaseItem.create({
    data: {
      id: purchaseId,
      lotOriginKey: `same-day-conversion-${product.id}`,
      dailyLedgerId: ledger.id,
      productId: product.id,
      sourceType: "MANUAL",
      productName: product.name,
      productCategory: product.category,
      productSpec: product.spec,
      unitPrice: product.defaultUnitPrice,
      quantity: 8,
      amount: 80_000,
      createdById: actorId,
      updatedById: actorId,
    },
  });
  await markLossStepReviewed(ledger.id, actorId);

  await page.goto(`/app/store-entry/inventory?storeId=${STORY_STORE_ID}`);
  const row = page.locator("tr").filter({
    has: page.getByText(product.name, { exact: true }),
  });
  const conversionButton = row.getByRole("button", {
    name: /일부 냉동 전환/,
  });
  await expect(conversionButton).toBeEnabled();
  await conversionButton.click();
  const conversionDialog = page.getByRole("dialog", {
    name: "일부 냉동 전환",
  });
  await conversionDialog.getByLabel("냉동 전환 수량").fill("3");
  await conversionDialog
    .getByRole("button", { name: "냉동으로 옮기기" })
    .click();
  await expect(conversionDialog).toBeHidden();
  await expect(page.getByText(/3개를 냉동 재고로 옮겼습니다/)).toBeVisible();

  const sourceItem = await prisma.ledgerInventoryItem.findUnique({
    where: {
      dailyLedgerId_productId: {
        dailyLedgerId: ledger.id,
        productId: product.id,
      },
    },
    select: { currentQuantity: true, conversionOutQuantity: true },
  });
  expect(Number(sourceItem?.currentQuantity)).toBe(5);
  expect(Number(sourceItem?.conversionOutQuantity)).toBe(3);
});

test("본사에서 첫 재고 저장 전에 냉동 전환해도 다른 전일 이월 재고가 보인다", async ({
  page,
}) => {
  const actorId = await getHeadquartersUserId();
  const shrimp = await seedProduct(
    "스토리2-5 냉동 전환 생새우",
    "생물",
    10_000,
  );
  const carryover = await seedProduct(
    "스토리2-5 전일 이월 오징어",
    "냉동",
    8_000,
  );
  const previousLedger = await upsertLedger(
    getPreviousKstMidnight(),
    actorId,
    "HEADQUARTERS_CLOSED",
  );
  await prisma.ledgerInventoryItem.createMany({
    data: [shrimp, carryover].map((product) => ({
      dailyLedgerId: previousLedger.id,
      productId: product.id,
      productName: product.name,
      productCategory: product.category,
      productSpec: product.spec,
      unitPrice: product.defaultUnitPrice,
      previousQuantity: 7,
      currentQuantity: 7,
      quantity: 7,
      inventoryAmount: 7 * product.defaultUnitPrice,
      createdById: actorId,
      updatedById: actorId,
    })),
  });
  const ledger = await upsertLedger(getTodayKstMidnight(), actorId);
  await markLossStepReviewed(ledger.id, actorId);

  await loginAsHq(page);
  await page.goto(`/app/ledgers/${ledger.id}`);
  const inventoryTab = page.getByRole("tab", { name: "재고" });
  await inventoryTab.click();
  const inventoryPanel = page.locator('[data-ledger-detail-panel="inventory"]');
  const quantityInput = (productName: string) =>
    inventoryPanel.getByLabel(`${productName} 당일재고`, { exact: true });
  await expect(quantityInput(carryover.name)).toHaveValue("7");

  await inventoryPanel
    .getByLabel("본사 수정 사유")
    .fill("생새우 일부 냉동 전환");
  await inventoryPanel
    .locator("tr")
    .filter({ has: page.getByText(shrimp.name, { exact: true }) })
    .getByRole("button", { name: /일부 냉동 전환/ })
    .click();
  const dialog = page.getByRole("dialog", { name: "일부 냉동 전환" });
  await dialog.getByLabel("냉동 전환 수량").fill("2");
  await dialog.getByRole("button", { name: "냉동으로 옮기기" }).click();
  await expect(page.getByText(/2개를 냉동 재고로 옮겼습니다/)).toBeVisible();

  const frozenName = `활냉)${shrimp.name}`;
  await expect(quantityInput(carryover.name)).toHaveValue("7");
  await expect(quantityInput(shrimp.name)).toHaveValue("5");
  await expect(quantityInput(frozenName)).toHaveValue("2");

  await page.reload();
  await inventoryTab.click();
  await expect(quantityInput(carryover.name)).toHaveValue("7");

  for (const [productName, remainingAmount] of [
    [shrimp.name, "50,000원"],
    [frozenName, "20,000원"],
  ] as const) {
    await inventoryPanel
      .getByRole("button", {
        name: `${productName} FIFO 매입 이력 보기`,
        exact: true,
      })
      .click();
    const fifoHistory = page.getByRole("dialog", {
      name: "FIFO 판매 lot 이력",
    });
    await expect(
      fifoHistory.getByRole("cell", { name: remainingAmount, exact: true }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(fifoHistory).toBeHidden();
  }
});

async function seedTodayPurchase(
  ledgerId: string,
  product: Awaited<ReturnType<typeof seedProduct>>,
  actorId: string,
  quantity: number,
  unitPrice = product.defaultUnitPrice,
) {
  await prisma.ledgerPurchaseItem.create({
    data: {
      id: randomUUID(),
      lotOriginKey: `conversion-e2e-${product.id}`,
      dailyLedgerId: ledgerId,
      productId: product.id,
      sourceType: "MANUAL",
      productName: product.name,
      productCategory: product.category,
      productSpec: product.spec,
      unitPrice,
      quantity,
      amount: quantity * unitPrice,
      createdById: actorId,
      updatedById: actorId,
    },
  });
}

async function convertToFrozen(
  page: Page,
  scope: Page | ReturnType<Page["locator"]>,
  productName: string,
  quantity: number,
) {
  await scope
    .locator("tr")
    .filter({ has: page.getByText(productName, { exact: true }) })
    .getByRole("button", { name: /일부 냉동 전환/ })
    .click();
  const dialog = page.getByRole("dialog", { name: "일부 냉동 전환" });
  await dialog.getByLabel("냉동 전환 수량").fill(String(quantity));
  await dialog.getByRole("button", { name: "냉동으로 옮기기" }).click();
  await expect(dialog).toBeHidden();
  await expect(
    page.getByText(new RegExp(`${quantity}개를 냉동 재고로 옮겼습니다`)),
  ).toBeVisible();
}

// 2026-12-06 안양·못골: 가장 오래된 입고분을 전환한 뒤 당일재고를 줄이면 판매가
// 전환 lot을 먼저 가져가 저장이 실패했다.
test("가장 오래된 입고분을 냉동 전환한 뒤 당일재고를 줄여도 저장된다", async ({
  page,
}) => {
  await login(page);
  const actorId = await getHeadquartersUserId();
  const product = await seedProduct(
    "스토리2-5 전환 후 판매 참조기",
    "생물",
    10_000,
  );
  const previousLedger = await upsertLedger(
    getPreviousKstMidnight(),
    actorId,
    "HEADQUARTERS_CLOSED",
  );
  await prisma.ledgerInventoryItem.create({
    data: {
      dailyLedgerId: previousLedger.id,
      productId: product.id,
      productName: product.name,
      productCategory: product.category,
      productSpec: product.spec,
      unitPrice: product.defaultUnitPrice,
      previousQuantity: 3,
      currentQuantity: 3,
      quantity: 3,
      inventoryAmount: 30_000,
      createdById: actorId,
      updatedById: actorId,
    },
  });
  const ledger = await upsertLedger(getTodayKstMidnight(), actorId);
  await seedTodayPurchase(ledger.id, product, actorId, 8, 12_000);
  await markLossStepReviewed(ledger.id, actorId);

  await page.goto(`/app/store-entry/inventory?storeId=${STORY_STORE_ID}`);
  await convertToFrozen(page, page, product.name, 3);

  await page.getByLabel(`${product.name} 당일재고`, { exact: true }).fill("7");
  await fillVisiblePlannedUnitPrices(page);
  await page.getByRole("button", { name: "저장", exact: true }).click();
  await expectInventorySaveSucceeded(page);

  const sourceItem = await prisma.ledgerInventoryItem.findUnique({
    where: {
      dailyLedgerId_productId: {
        dailyLedgerId: ledger.id,
        productId: product.id,
      },
    },
    select: { currentQuantity: true, conversionOutQuantity: true },
  });
  expect(Number(sourceItem?.currentQuantity)).toBe(7);
  expect(Number(sourceItem?.conversionOutQuantity)).toBe(3);
});

test("지점장이 냉동 전환을 취소하면 생물 재고가 돌아오고 활냉 행이 사라진다", async ({
  page,
}) => {
  await login(page);
  const actorId = await getHeadquartersUserId();
  const product = await seedProduct("스토리2-5 전환 취소 광어", "생물", 10_000);
  const ledger = await upsertLedger(getTodayKstMidnight(), actorId);
  await seedTodayPurchase(ledger.id, product, actorId, 8);
  await markLossStepReviewed(ledger.id, actorId);

  await page.goto(`/app/store-entry/inventory?storeId=${STORY_STORE_ID}`);
  await convertToFrozen(page, page, product.name, 3);

  await page
    .getByRole("button", { name: `${product.name} 냉동 전환 취소` })
    .click();
  const dialog = page.getByRole("dialog", { name: "냉동 전환 취소" });
  await dialog.getByRole("button", { name: "전환 취소하기" }).click();
  await expect(dialog).toBeHidden();
  await expect(
    page.getByText(`${product.name} 냉동 전환을 취소했습니다.`),
  ).toBeVisible();
  await expect(
    page.getByText(`활냉)${product.name}`, { exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: `${product.name} 일부 냉동 전환` }),
  ).toBeEnabled();

  const [conversions, items] = await Promise.all([
    prisma.ledgerInventoryConversion.count({
      where: { dailyLedgerId: ledger.id },
    }),
    prisma.ledgerInventoryItem.findMany({
      where: { dailyLedgerId: ledger.id },
      select: { productName: true, currentQuantity: true },
    }),
  ]);
  expect(conversions).toBe(0);
  expect(
    items.map((item) => [item.productName, Number(item.currentQuantity)]),
  ).toEqual([[product.name, 8]]);
});

test("본사는 본사 마감 장부의 냉동 전환을 사유와 함께 취소할 수 있다", async ({
  page,
}) => {
  const actorId = await getHeadquartersUserId();
  const product = await seedProduct(
    "스토리2-5 마감 전환 취소 참조기",
    "생물",
    10_000,
  );
  const ledger = await upsertLedger(getTodayKstMidnight(), actorId);
  await seedTodayPurchase(ledger.id, product, actorId, 8);
  await markLossStepReviewed(ledger.id, actorId);

  await loginAsHq(page);
  await page.goto(`/app/ledgers/${ledger.id}`);
  const inventoryTab = page.getByRole("tab", { name: "재고" });
  await inventoryTab.click();
  const inventoryPanel = page.locator('[data-ledger-detail-panel="inventory"]');
  await inventoryPanel
    .getByLabel("본사 수정 사유")
    .fill("참조기 일부 냉동 전환");
  await convertToFrozen(page, inventoryPanel, product.name, 2);

  // 지점 제출로 본사 마감된 상태(못골)를 만든다.
  await prisma.dailyLedger.update({
    where: { id: ledger.id },
    data: { status: "HEADQUARTERS_CLOSED" },
  });
  await page.reload();
  await inventoryTab.click();
  await inventoryPanel.getByLabel("본사 수정 사유").fill("전환 잘못 입력");
  await inventoryPanel
    .getByRole("button", { name: `${product.name} 냉동 전환 취소` })
    .click();
  const dialog = page.getByRole("dialog", { name: "냉동 전환 취소" });
  await dialog.getByRole("button", { name: "전환 취소하기" }).click();
  await expect(dialog).toBeHidden();
  await expect(
    page.getByText(`${product.name} 냉동 전환을 취소했습니다.`),
  ).toBeVisible();
  await expect(
    inventoryPanel.getByLabel(`${product.name} 당일재고`, { exact: true }),
  ).toHaveValue("8");

  const [after, conversions, audit] = await Promise.all([
    prisma.dailyLedger.findUniqueOrThrow({
      where: { id: ledger.id },
      select: { status: true },
    }),
    prisma.ledgerInventoryConversion.count({
      where: { dailyLedgerId: ledger.id },
    }),
    prisma.auditLog.findFirst({
      where: {
        action: "ledger.hq.inventory.conversion_cancelled",
        targetId: ledger.id,
      },
      select: { reason: true, after: true },
    }),
  ]);
  expect(after.status).toBe("HEADQUARTERS_CLOSED");
  expect(conversions).toBe(0);
  expect(audit?.reason).toBe("전환 잘못 입력");
  expect(audit?.after).toMatchObject({
    ledgerStatusAtEdit: "HEADQUARTERS_CLOSED",
    closedEdit: true,
  });
});

test("활냉 재고를 전환 수량보다 줄였으면 냉동 전환 취소를 막고 이유를 보여준다", async ({
  page,
}) => {
  await login(page);
  const actorId = await getHeadquartersUserId();
  const product = await seedProduct(
    "스토리2-5 판매 후 취소 광어",
    "생물",
    10_000,
  );
  const ledger = await upsertLedger(getTodayKstMidnight(), actorId);
  await seedTodayPurchase(ledger.id, product, actorId, 8);
  await markLossStepReviewed(ledger.id, actorId);

  await page.goto(`/app/store-entry/inventory?storeId=${STORY_STORE_ID}`);
  await convertToFrozen(page, page, product.name, 3);

  const frozenName = `활냉)${product.name}`;
  await page.getByLabel(`${frozenName} 당일재고`, { exact: true }).fill("1");
  await fillVisiblePlannedUnitPrices(page);
  await page.getByRole("button", { name: "저장", exact: true }).click();
  await expectInventorySaveSucceeded(page);

  await page
    .getByRole("button", { name: `${product.name} 냉동 전환 취소` })
    .click();
  const dialog = page.getByRole("dialog", { name: "냉동 전환 취소" });
  await dialog.getByRole("button", { name: "전환 취소하기" }).click();
  await expect(
    dialog.getByRole("alert").filter({
      hasText: `${frozenName} 재고가 1개라 전환을 되돌릴 수 없습니다.`,
    }),
  ).toBeVisible();

  expect(
    await prisma.ledgerInventoryConversion.count({
      where: { dailyLedgerId: ledger.id },
    }),
  ).toBe(1);
});

test("재고 행에 가격이 다른 입고분을 날짜와 단가별로 표시한다", async ({
  page,
}) => {
  await login(page);
  const actorId = await getHeadquartersUserId();
  const today = getTodayKstMidnight();
  const todayProduct = await seedProduct("스토리2-5 당일 단가 고등어");
  const datedProduct = await seedProduct("스토리2-5 날짜별 단가 오징어3미");
  const todayLedger = await upsertLedger(today, actorId);

  await prisma.ledgerPurchaseItem.createMany({
    data: [
      {
        dailyLedgerId: todayLedger.id,
        productId: todayProduct.id,
        productName: todayProduct.name,
        productCategory: todayProduct.category,
        productSpec: todayProduct.spec,
        unitPrice: 10_000,
        quantity: 2,
        amount: 20_000,
        createdById: actorId,
        updatedById: actorId,
      },
      {
        dailyLedgerId: todayLedger.id,
        productId: todayProduct.id,
        productName: todayProduct.name,
        productCategory: todayProduct.category,
        productSpec: todayProduct.spec,
        unitPrice: 15_000,
        quantity: 3,
        amount: 45_000,
        createdById: actorId,
        updatedById: actorId,
      },
    ],
  });
  const datedInventoryItem = await prisma.ledgerInventoryItem.create({
    data: {
      dailyLedgerId: todayLedger.id,
      productId: datedProduct.id,
      productName: datedProduct.name,
      productCategory: datedProduct.category,
      productSpec: datedProduct.spec,
      unitPrice: 13_000,
      previousQuantity: 5,
      purchasedQuantity: 0,
      currentQuantity: 5,
      quantity: 5,
      inventoryAmount: 63_000,
      isModified: true,
      createdById: actorId,
      updatedById: actorId,
    },
  });
  await prisma.ledgerInventoryFifoLot.createMany({
    data: [
      {
        dailyLedgerId: todayLedger.id,
        ledgerInventoryItemId: datedInventoryItem.id,
        productId: datedProduct.id,
        sourceType: "PREVIOUS_CARRYOVER",
        sourceBusinessDate: new Date("2026-06-12T00:00:00.000Z"),
        unitPrice: 12_000,
        originalQuantity: 2,
        consumedQuantity: 0,
        remainingQuantity: 2,
        originalAmount: 24_000,
        consumedAmount: 0,
        remainingAmount: 24_000,
        sortOrder: 0,
      },
      {
        dailyLedgerId: todayLedger.id,
        ledgerInventoryItemId: datedInventoryItem.id,
        productId: datedProduct.id,
        sourceType: "PREVIOUS_CARRYOVER",
        sourceBusinessDate: new Date("2026-06-13T00:00:00.000Z"),
        unitPrice: 13_000,
        originalQuantity: 3,
        consumedQuantity: 0,
        remainingQuantity: 3,
        originalAmount: 39_000,
        consumedAmount: 0,
        remainingAmount: 39_000,
        sortOrder: 1,
      },
    ],
  });

  await page.goto(`/app/store-entry/inventory?storeId=${STORY_STORE_ID}`);

  const todayRow = page.locator("tr").filter({ hasText: todayProduct.name });
  await expect(todayRow).toContainText("입고분별 판매가");
  const todayArrivalLabel = `${today.getUTCMonth() + 1}월 ${today.getUTCDate()}일 입고`;
  await expect(todayRow).toContainText(`${todayArrivalLabel} #1`);
  await expect(todayRow).toContainText(`${todayArrivalLabel} #2`);
  await expect(todayRow).toContainText("매입 10,000원 · 남음 2개");
  await expect(todayRow).toContainText("매입 15,000원 · 남음 3개");
  await expect(todayRow).not.toContainText("매입 13,000원");

  const datedRow = page.locator("tr").filter({ hasText: datedProduct.name });
  await expect(datedRow).toContainText("6월 12일 입고");
  await expect(datedRow).toContainText("매입 12,000원 · 남음 2개");
  await expect(datedRow).toContainText("6월 13일 입고");
  await expect(datedRow).toContainText("매입 13,000원 · 남음 3개");
});

test("재고 카드는 전일과 당일 입고 단가를 나누고 저장 후 남은 입고분만 유지한다", async ({
  page,
}) => {
  await login(page);
  const actorId = await getHeadquartersUserId();
  const today = getTodayKstMidnight();
  const previousDate = getPreviousKstMidnight();
  const product = await seedProduct(
    "스토리2-5 재고 평균단가 광어",
    "냉동",
    10000,
  );
  const previousLedger = await upsertLedger(
    previousDate,
    actorId,
    "HEADQUARTERS_CLOSED",
  );

  await prisma.ledgerInventoryItem.create({
    data: {
      dailyLedgerId: previousLedger.id,
      productId: product.id,
      productName: product.name,
      productCategory: product.category,
      productSpec: product.spec,
      unitPrice: 10000,
      previousQuantity: 1,
      purchasedQuantity: 0,
      currentQuantity: 1,
      quantity: 1,
      inventoryAmount: 10000,
      createdById: actorId,
      updatedById: actorId,
    },
  });

  const currentLedger = await upsertLedger(today, actorId);
  await markLossStepReviewed(currentLedger.id, actorId);
  await prisma.ledgerPurchaseItem.create({
    data: {
      dailyLedgerId: currentLedger.id,
      productId: product.id,
      productName: product.name,
      productCategory: product.category,
      productSpec: product.spec,
      unitPrice: 20000,
      quantity: 1,
      amount: 20000,
      createdById: actorId,
      updatedById: actorId,
    },
  });

  await page.goto(`/app/store-entry/inventory?storeId=${STORY_STORE_ID}`);
  const row = page.locator("tr").filter({ hasText: product.name });
  const todayArrivalLabel = `${today.getUTCMonth() + 1}월 ${today.getUTCDate()}일 입고`;
  await expect(row).toContainText("기존 재고");
  await expect(row).toContainText("매입 10,000원 · 남음 1개");
  await expect(row).toContainText(todayArrivalLabel);
  await expect(row).toContainText("매입 20,000원 · 남음 1개");
  await expect(row).not.toContainText("매입 15,000원");

  await page.getByLabel(`${product.name} 당일재고`, { exact: true }).fill("1");
  await fillVisiblePlannedUnitPrices(page);
  await page.getByRole("button", { name: "저장", exact: true }).click();
  await expectInventorySaveSucceeded(page);
  await page.reload();

  const savedRow = page.locator("tr").filter({ hasText: product.name });
  await expect(savedRow).toContainText(todayArrivalLabel);
  await expect(savedRow).toContainText("매입 20,000원 · 남음 1개");
  await expect(savedRow).toContainText("기존 재고");
  await expect(savedRow).toContainText("매입 10,000원 · 남음 0개");
  await expect(savedRow).not.toContainText("매입 15,000원");

  const saved = await prisma.ledgerInventoryItem.findUnique({
    where: {
      dailyLedgerId_productId: {
        dailyLedgerId: currentLedger.id,
        productId: product.id,
      },
    },
    select: { currentQuantity: true, inventoryAmount: true },
  });
  expect(saved?.currentQuantity?.toString()).toBe("1");
  // 저장된 재고금액은 표시 평균이 아니라 기존 FIFO 결과를 유지한다.
  expect(saved?.inventoryAmount).toBe(20000);
});

test("재고 카드는 월초·불완전 이월에서도 남은 입고분의 날짜와 단가를 표시한다", async ({
  page,
}) => {
  await login(page);
  const actorId = await getHeadquartersUserId();
  const today = getTodayKstMidnight();
  const previousDate = getPreviousKstMidnight();
  const openingProduct = await seedProduct(
    "스토리2-5 월초 평균단가 광어",
    "냉동",
    12_000,
  );
  const mismatchProduct = await seedProduct(
    "스토리2-5 수량불일치 평균단가 광어",
    "냉동",
    10_000,
  );
  const missingAmountProduct = await seedProduct(
    "스토리2-5 금액누락 평균단가 광어",
    "냉동",
    10_000,
  );
  const previousLedger = await upsertLedger(
    previousDate,
    actorId,
    "HEADQUARTERS_CLOSED",
  );
  const currentLedger = await upsertLedger(today, actorId);
  const openingSnapshot = await prisma.inventoryOpeningSnapshot.create({
    data: {
      storeId: STORY_STORE_ID,
      yearMonth: getCurrentKstYearMonth(),
      productId: openingProduct.id,
      productName: openingProduct.name,
      productCategory: openingProduct.category,
      productSpec: openingProduct.spec,
      unitPrice: 10_000,
      quantity: 1,
    },
  });
  const openingItem = await prisma.ledgerInventoryItem.create({
    data: {
      dailyLedgerId: currentLedger.id,
      productId: openingProduct.id,
      productName: openingProduct.name,
      productCategory: openingProduct.category,
      productSpec: openingProduct.spec,
      // 현재 행 단가가 달라도 원천 월초 스냅샷 단가를 사용해야 한다.
      unitPrice: 12_000,
      previousQuantity: 1,
      purchasedQuantity: 1,
      currentQuantity: 1,
      quantity: 1,
      inventoryAmount: 12_000,
      carryoverSource: "OPENING_SNAPSHOT",
      carryoverStatus: "OPENING_CARRYOVER",
      createdById: actorId,
      updatedById: actorId,
    },
  });
  await prisma.ledgerInventoryCarryoverDetail.create({
    data: {
      ledgerInventoryItemId: openingItem.id,
      source: "OPENING_SNAPSHOT",
      status: "OPENING_CARRYOVER",
      resolvedQuantity: 1,
      sourceYearMonth: getCurrentKstYearMonth(),
      sourceSnapshotId: openingSnapshot.id,
      sourcePreviousQuantity: 1,
      sourceQuantity: 1,
      message: "월초 스냅샷 이월",
    },
  });

  await prisma.ledgerInventoryItem.createMany({
    data: [
      {
        dailyLedgerId: previousLedger.id,
        productId: mismatchProduct.id,
        productName: mismatchProduct.name,
        productCategory: mismatchProduct.category,
        productSpec: mismatchProduct.spec,
        unitPrice: 10_000,
        previousQuantity: 2,
        purchasedQuantity: 0,
        currentQuantity: 2,
        quantity: 2,
        inventoryAmount: 20_000,
        createdById: actorId,
        updatedById: actorId,
      },
      {
        dailyLedgerId: previousLedger.id,
        productId: missingAmountProduct.id,
        productName: missingAmountProduct.name,
        productCategory: missingAmountProduct.category,
        productSpec: missingAmountProduct.spec,
        unitPrice: 10_000,
        previousQuantity: 1,
        purchasedQuantity: 0,
        currentQuantity: 1,
        quantity: 1,
        inventoryAmount: null,
        createdById: actorId,
        updatedById: actorId,
      },
      {
        dailyLedgerId: currentLedger.id,
        productId: mismatchProduct.id,
        productName: mismatchProduct.name,
        productCategory: mismatchProduct.category,
        productSpec: mismatchProduct.spec,
        unitPrice: 10_000,
        previousQuantity: 1,
        purchasedQuantity: 1,
        currentQuantity: 1,
        quantity: 1,
        inventoryAmount: 10_000,
        carryoverSource: "PREVIOUS_CLOSED_LEDGER",
        carryoverStatus: "PREVIOUS_CARRYOVER",
        carryoverLedgerId: previousLedger.id,
        createdById: actorId,
        updatedById: actorId,
      },
      {
        dailyLedgerId: currentLedger.id,
        productId: missingAmountProduct.id,
        productName: missingAmountProduct.name,
        productCategory: missingAmountProduct.category,
        productSpec: missingAmountProduct.spec,
        unitPrice: 10_000,
        previousQuantity: 1,
        purchasedQuantity: 1,
        currentQuantity: 1,
        quantity: 1,
        inventoryAmount: 10_000,
        carryoverSource: "PREVIOUS_CLOSED_LEDGER",
        carryoverStatus: "PREVIOUS_CARRYOVER",
        carryoverLedgerId: previousLedger.id,
        createdById: actorId,
        updatedById: actorId,
      },
    ],
  });
  await prisma.ledgerPurchaseItem.createMany({
    data: [openingProduct, mismatchProduct, missingAmountProduct].map(
      (product) => ({
        dailyLedgerId: currentLedger.id,
        productId: product.id,
        productName: product.name,
        productCategory: product.category,
        productSpec: product.spec,
        unitPrice: 20_000,
        quantity: 1,
        amount: 20_000,
        createdById: actorId,
        updatedById: actorId,
      }),
    ),
  });

  await page.goto(`/app/store-entry/inventory?storeId=${STORY_STORE_ID}`);
  const todayArrivalLabel = `${today.getUTCMonth() + 1}월 ${today.getUTCDate()}일 입고`;
  const openingRow = page
    .locator("tr")
    .filter({ hasText: openingProduct.name });
  await expect(openingRow).toContainText(todayArrivalLabel);
  await expect(openingRow).toContainText("매입 20,000원 · 남음 1개");
  await expect(openingRow).not.toContainText("매입 15,000원");
  await expect(
    page.locator("tr").filter({ hasText: mismatchProduct.name }),
  ).toContainText("매입 20,000원 · 남음 1개");
  await expect(
    page.locator("tr").filter({ hasText: missingAmountProduct.name }),
  ).toContainText("매입 20,000원 · 남음 1개");
});

test("매입 품목은 당일재고를 빈칸으로 시작하고 손실 검토 전 재고 저장을 막는다", async ({
  page,
}) => {
  await login(page);
  const actorId = await getHeadquartersUserId();
  const product = await seedProduct("스토리2-5 미입력 차단 병어", "냉동", 6000);
  const ledger = await upsertLedger(getTodayKstMidnight(), actorId);

  await prisma.ledgerPurchaseItem.create({
    data: {
      dailyLedgerId: ledger.id,
      productId: product.id,
      productName: product.name,
      productCategory: product.category,
      productSpec: product.spec,
      unitPrice: product.defaultUnitPrice,
      quantity: 6,
      amount: 6 * product.defaultUnitPrice,
      createdById: actorId,
      updatedById: actorId,
    },
  });

  await page.goto(`/app/store-entry/inventory?storeId=${STORY_STORE_ID}`);

  // 매입 품목의 당일재고는 0이 아니라 빈칸으로 시작한다(0 디폴트로 전량판매 오해 방지).
  const currentQuantityInput = page.getByLabel(`${product.name} 당일재고`, {
    exact: true,
  });
  const row = page.locator("tr").filter({ hasText: product.name });
  const quantityError = row.getByRole("alert").filter({
    hasText:
      "당일재고를 입력해 주세요. 매입·손실이 있는 품목은 남은 재고를 직접 확인해야 합니다.",
  });
  await expect(currentQuantityInput).toHaveValue("");

  // 미입력 상태로 저장하면 차단되고 경고 모달이 어느 품목인지 알려준다.
  await fillVisiblePlannedUnitPrices(page);
  await page.getByRole("button", { name: "저장", exact: true }).click();
  const quantityBlockDialog = page.getByRole("dialog", {
    name: "당일재고가 비어 있습니다",
  });
  await expect(quantityBlockDialog).toBeVisible();
  await expect(quantityBlockDialog).toContainText(product.name);
  await expect(
    page
      .getByText(/당일재고를 입력하지 않은 매입·손실 품목이 있습니다/)
      .first(),
  ).toBeVisible();
  // "입력하러 가기"로 닫으면 해당 입력칸으로 이동한다.
  await quantityBlockDialog
    .getByRole("button", { name: "입력하러 가기" })
    .click();
  await expect(quantityBlockDialog).toHaveCount(0);
  await expect(quantityError).toBeVisible();
  await expect(currentQuantityInput).toBeFocused();
  await expect(currentQuantityInput).toHaveAttribute("aria-invalid", "true");
  await currentQuantityInput.fill("4");
  await expect(quantityError).not.toBeVisible();
  await expect(currentQuantityInput).not.toHaveAttribute(
    "aria-invalid",
    "true",
  );
  // 저장이 막혔으므로 재고 행은 DB에 들어가지 않는다.
  expect(
    await prisma.ledgerInventoryItem.count({
      where: { dailyLedgerId: ledger.id, productId: product.id },
    }),
  ).toBe(0);

  // 재고 URL/탭에 직접 들어온 경우에도 손실 단계를 저장하기 전에는 서버가 저장을 막는다.
  await fillVisiblePlannedUnitPrices(page);
  await page.getByRole("button", { name: "저장", exact: true }).click();
  await expect(
    page
      .getByRole("alert")
      .filter({ hasText: "2단계 손실/폐기 단계를 먼저 저장해 주세요." }),
  ).toBeVisible();
  expect(
    await prisma.ledgerInventoryItem.count({
      where: { dailyLedgerId: ledger.id, productId: product.id },
    }),
  ).toBe(0);

  // 손실이 없더라도 2단계를 저장하면 "검토 완료"로 기록되고 재고 저장을 진행할 수 있다.
  await page.goto(`/app/store-entry/losses?storeId=${STORY_STORE_ID}`);
  await lossSaveButton(page).click();
  await expect(
    page.getByRole("status").filter({ hasText: "저장됐습니다." }),
  ).toBeVisible();

  const manager = await prisma.user.findUnique({
    where: { email: "manager@example.com" },
    select: { id: true },
  });
  const reviewedLedger = await prisma.dailyLedger.findUnique({
    where: { id: ledger.id },
    select: { lossReviewedAt: true, lossReviewedById: true },
  });
  expect(reviewedLedger?.lossReviewedAt).toBeTruthy();
  expect(reviewedLedger?.lossReviewedById).toBe(manager?.id);

  // 매입 6, 남은 2 = 4개 판매. 손실 검토 뒤에는 조정 사유 없이 한 번에 저장된다.
  await page.goto(`/app/store-entry/inventory?storeId=${STORY_STORE_ID}`);
  await page.getByLabel(`${product.name} 당일재고`, { exact: true }).fill("2");
  await fillVisiblePlannedUnitPrices(page);
  await page.getByRole("button", { name: "저장", exact: true }).click();
  await expectInventorySaveSucceeded(page);

  // 정상 판매라 재고 조정 레코드는 생기지 않는다(실사 차이가 아님).
  expect(
    await prisma.ledgerInventoryAdjustment.count({
      where: { dailyLedgerId: ledger.id, productId: product.id },
    }),
  ).toBe(0);

  await page.reload();
  await expect(
    page.getByLabel(`${product.name} 당일재고`, { exact: true }),
  ).toHaveValue("2");
});

// WO-03(2026-06-28): 진입 직후(아무 값도 안 바꾼 화면)에는 매입 품목의 당일재고가
// 빈칸이어도 미저장 경고가 뜨지 않는다. 필수 수량 미입력은 dirty가 아니라 저장 시
// validation이다. 단계 이동은 그대로 진행된다.
test("매입 품목 당일재고 미입력 상태로 진입 직후 이동해도 미저장 경고가 뜨지 않는다", async ({
  page,
}) => {
  await login(page);
  const actorId = await getHeadquartersUserId();
  const product = await seedProduct("스토리2-5 미저장경고 병어", "냉동", 6000);
  const ledger = await upsertLedger(getTodayKstMidnight(), actorId);

  await prisma.ledgerPurchaseItem.create({
    data: {
      dailyLedgerId: ledger.id,
      productId: product.id,
      productName: product.name,
      productCategory: product.category,
      productSpec: product.spec,
      unitPrice: product.defaultUnitPrice,
      quantity: 6,
      amount: 6 * product.defaultUnitPrice,
      createdById: actorId,
      updatedById: actorId,
    },
  });

  await page.goto(`/app/store-entry/inventory?storeId=${STORY_STORE_ID}`);

  // 매입 품목 당일재고는 빈칸으로 시작한다(필수 입력). 하지만 사용자가 아무것도 바꾸지
  // 않았으므로 이동 시 미저장 경고는 뜨지 않아야 한다.
  await expect(
    page.getByLabel(`${product.name} 당일재고`, { exact: true }),
  ).toHaveValue("");

  await page.getByRole("link", { name: "1단계: 매입" }).click();
  await expect(page.getByText("저장하지 않은 변경이 있습니다")).toHaveCount(0);
  await expect(page).toHaveURL(/step=purchase/);
});

test("월초 스냅샷에 누락된 활성 품목은 자동 표시하지 않고 품목 추가로만 입력한다", async ({
  page,
}) => {
  await login(page);
  const snapshotProduct = await seedProduct(
    "스토리2-5 스냅샷 광어",
    "냉동",
    12000,
  );
  const missingProduct = await seedProduct(
    "스토리2-5 스냅샷 누락 우럭",
    "냉동",
    9000,
  );

  await prisma.inventoryOpeningSnapshot.create({
    data: {
      storeId: STORY_STORE_ID,
      yearMonth: getCurrentKstYearMonth(),
      productId: snapshotProduct.id,
      productName: snapshotProduct.name,
      productCategory: snapshotProduct.category,
      productSpec: snapshotProduct.spec,
      unitPrice: snapshotProduct.defaultUnitPrice,
      quantity: 8,
    },
  });

  await page.goto(`/app/store-entry/inventory?storeId=${STORY_STORE_ID}`);

  await expect(
    page.getByText(/월초 스냅샷이 있는 품목만 표시합니다/),
  ).toBeVisible();

  const snapshotRow = page
    .locator("tr")
    .filter({ hasText: snapshotProduct.name });
  await expect(snapshotRow.getByText("월초 이월").first()).toBeVisible();
  await expect(snapshotRow).toContainText("8");

  const missingRow = page
    .locator("tr")
    .filter({ hasText: missingProduct.name });
  await expect(missingRow).toHaveCount(0);

  const manualProductSelect = page.getByLabel("추가할 품목 선택");
  await manualProductSelect.selectOption(missingProduct.id);
  await expect(manualProductSelect).toHaveValue(missingProduct.id);
  await page.getByRole("button", { name: "추가" }).click();
  await expect(
    page.locator("tr").filter({ hasText: missingProduct.name }),
  ).toBeVisible();
});

test("오늘이 아닌 재고 입력 URL은 지점장 접근을 차단한다", async ({ page }) => {
  await login(page);

  await page.goto(
    `/app/store-entry/inventory?storeId=${STORY_STORE_ID}&date=${getPreviousKstMidnight().toISOString().slice(0, 10)}`,
  );

  await expect(page).toHaveURL(/\/app\/unauthorized/);
  await expect(
    page.getByRole("heading", { name: "접근 권한이 없습니다." }),
  ).toBeVisible();
});

test("마감 후 이월 기준이 바뀌면 기존 입력을 덮어쓰지 않고 재확인 상태를 표시한다", async ({
  page,
}) => {
  await login(page);
  const actorId = await getHeadquartersUserId();
  const product = await seedProduct("스토리2-5 재확인 대구", "냉동", 11000);

  const previousLedger = await prisma.dailyLedger.create({
    data: {
      storeId: STORY_STORE_ID,
      closingDate: getPreviousKstMidnight(),
      status: "HEADQUARTERS_CLOSED",
      createdById: actorId,
      updatedById: actorId,
    },
  });

  await prisma.ledgerInventoryItem.create({
    data: {
      dailyLedgerId: previousLedger.id,
      productId: product.id,
      productName: product.name,
      productCategory: product.category,
      productSpec: product.spec,
      unitPrice: product.defaultUnitPrice,
      previousQuantity: 0,
      purchasedQuantity: 0,
      currentQuantity: 9,
      quantity: 9,
      inventoryAmount: 99000,
      carryoverSource: "MANUAL",
      carryoverStatus: "DATA_INSUFFICIENT",
      createdById: actorId,
      updatedById: actorId,
    },
  });

  const currentLedger = await upsertLedger(getTodayKstMidnight(), actorId);

  await prisma.ledgerInventoryItem.create({
    data: {
      dailyLedgerId: currentLedger.id,
      productId: product.id,
      productName: product.name,
      productCategory: product.category,
      productSpec: product.spec,
      unitPrice: product.defaultUnitPrice,
      previousQuantity: 6,
      purchasedQuantity: 0,
      currentQuantity: 4,
      quantity: 4,
      inventoryAmount: 44000,
      carryoverSource: "PREVIOUS_SAVED_LEDGER",
      carryoverStatus: "REVIEW_REQUIRED",
      carryoverLedgerId: previousLedger.id,
      isModified: true,
      createdById: actorId,
      updatedById: actorId,
    },
  });

  await page.goto(`/app/store-entry/inventory?storeId=${STORY_STORE_ID}`);

  await expect(page.getByText(/이월 재확인 필요 상태/)).toBeVisible();
  const row = page.locator("tr").filter({ hasText: product.name });
  await expect(row.getByText("이월 재확인 필요").first()).toBeVisible();
  await expect(row.getByLabel(/^이월 재확인 필요:/)).toBeVisible();
  await expect(row).toContainText("6");
  await expect(
    page.getByLabel(`${product.name} 당일재고`, { exact: true }),
  ).toHaveValue("4");
});

// DESIGN.md D10/E2E10: 과거 마감 장부를 마스터가 실제로 수정해서 이월 기준이
// 달라지면 다음 장부에 재확인이 표시되고, 다음 날 실제 입력은 보존된다.
test("마스터가 과거 마감 장부 재고를 수정하면 다음 장부에 이월 재확인이 생긴다", async ({
  page,
}) => {
  const actorId = await getHeadquartersUserId();
  const product = await seedProduct(
    "스토리2-5 원인 재확인 대구",
    "냉동",
    11000,
  );

  const previousLedger = await prisma.dailyLedger.create({
    data: {
      storeId: STORY_STORE_ID,
      closingDate: getPreviousKstMidnight(),
      status: "HEADQUARTERS_CLOSED",
      totalSalesAmount: 0,
      cashAmount: 0,
      cardAmount: 0,
      otherPaymentAmount: 0,
      workerCount: 1,
      createdById: actorId,
      updatedById: actorId,
      closedById: actorId,
      closedAt: new Date(),
    },
  });

  // 기준재고(전일 9)와 당일재고(9)가 일치하는 안정적인 마감 상태.
  await prisma.ledgerInventoryItem.create({
    data: {
      dailyLedgerId: previousLedger.id,
      productId: product.id,
      productName: product.name,
      productCategory: product.category,
      productSpec: product.spec,
      unitPrice: product.defaultUnitPrice,
      previousQuantity: 9,
      purchasedQuantity: 0,
      currentQuantity: 9,
      quantity: 9,
      inventoryAmount: 99000,
      carryoverSource: "MANUAL",
      carryoverStatus: "PREVIOUS_CARRYOVER",
      createdById: actorId,
      updatedById: actorId,
    },
  });

  // 다음 장부는 일치하는 이월 기준(9)과 실제 당일재고(4)를 이미 입력한 상태.
  const currentLedger = await upsertLedger(getTodayKstMidnight(), actorId);
  await prisma.ledgerInventoryItem.create({
    data: {
      dailyLedgerId: currentLedger.id,
      productId: product.id,
      productName: product.name,
      productCategory: product.category,
      productSpec: product.spec,
      unitPrice: product.defaultUnitPrice,
      previousQuantity: 9,
      purchasedQuantity: 0,
      currentQuantity: 4,
      quantity: 4,
      inventoryAmount: 44000,
      carryoverSource: "PREVIOUS_SAVED_LEDGER",
      carryoverStatus: "PREVIOUS_CARRYOVER",
      carryoverLedgerId: previousLedger.id,
      isModified: true,
      createdById: actorId,
      updatedById: actorId,
    },
  });

  // 마스터가 과거 마감 장부의 당일재고 9 → 7로 직접 수정한다.
  await loginAsHq(page);
  await page.goto(`/app/ledgers/${previousLedger.id}`);
  await page.getByRole("tab", { name: "재고" }).click();
  const inventoryPanel = page.locator('[data-ledger-detail-panel="inventory"]');
  const currentQuantityInput = inventoryPanel.getByLabel(
    `${product.name} 당일재고`,
    { exact: true },
  );
  await currentQuantityInput.click();
  await currentQuantityInput.press("Control+A");
  await currentQuantityInput.pressSequentially("7");
  await inventoryPanel
    .locator("#inventory-hq-edit-reason")
    .fill("과거 당일재고 오기입 정정");
  await inventoryPanel
    .getByRole("button", { name: "저장", exact: true })
    .click();

  await expect
    .poll(async () => {
      const current = await prisma.ledgerInventoryItem.findFirst({
        where: { dailyLedgerId: previousLedger.id, productId: product.id },
        select: { currentQuantity: true },
      });

      return current?.currentQuantity?.toString();
    })
    .toBe("7");

  // 지점장 화면: 다음 날 실제 입력(4)은 보존되고 이월 재확인 필요가 표시된다.
  await page.context().clearCookies();
  await login(page);
  await page.goto(`/app/store-entry/inventory?storeId=${STORY_STORE_ID}`);

  const row = page.locator("tr").filter({ hasText: product.name });
  await expect(row.getByText("이월 재확인 필요").first()).toBeVisible();
  await expect(
    page.getByLabel(`${product.name} 당일재고`, { exact: true }),
  ).toHaveValue("4");

  // 다음 날 실제 입력은 DB에서도 변하지 않았다.
  const nextItem = await prisma.ledgerInventoryItem.findFirst({
    where: { dailyLedgerId: currentLedger.id, productId: product.id },
    select: { currentQuantity: true, previousQuantity: true },
  });
  expect(nextItem?.currentQuantity?.toString()).toBe("4");
  expect(nextItem?.previousQuantity.toString()).toBe("9");
});

test("30개 이상 재고 행은 50행 단위 페이지 처리를 제공한다", async ({
  page,
}) => {
  await login(page);
  // 근거 없는 활성 품목은 더 이상 기본 표에 자동 표시되지 않으므로, 페이징 검증용
  // 품목은 월초 스냅샷으로 근거를 만들어 표에 보이게 한다.
  const yearMonth = getCurrentKstYearMonth();
  const products = await Promise.all(
    Array.from({ length: 55 }, (_, index) =>
      seedProduct(`스토리2-5 대량 ${String(index + 1).padStart(2, "0")}`),
    ),
  );
  await prisma.inventoryOpeningSnapshot.createMany({
    data: products.map((product) => ({
      storeId: STORY_STORE_ID,
      yearMonth,
      productId: product.id,
      productName: product.name,
      productCategory: product.category,
      productSpec: product.spec,
      unitPrice: product.defaultUnitPrice,
      quantity: 1,
    })),
  });

  await page.goto(`/app/store-entry/inventory?storeId=${STORY_STORE_ID}`);

  await expect(page.getByText(/1-50 \/ \d+행/)).toBeVisible();
  await expect(page.getByText(/스토리2-5 대량 01/)).toBeVisible();
  await expect(page.getByText(/스토리2-5 대량 55/)).not.toBeVisible();

  await page.getByRole("button", { name: "다음" }).click();
  await expect(page.getByText(/51-\d+ \/ \d+행/)).toBeVisible();
  await expect(page.getByText(/스토리2-5 대량 55/)).toBeVisible();
});

test("390px 모바일에서 재고 행 검증 오류와 터치 가능한 편집 셀을 제공한다", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page);
  const product = await seedProduct("스토리2-5 모바일 참돔", "냉동", 7000);
  // 근거 없는 활성 품목은 자동 표시되지 않으므로 월초 스냅샷으로 근거를 만든다.
  await prisma.inventoryOpeningSnapshot.create({
    data: {
      storeId: STORY_STORE_ID,
      yearMonth: getCurrentKstYearMonth(),
      productId: product.id,
      productName: product.name,
      productCategory: product.category,
      productSpec: product.spec,
      unitPrice: product.defaultUnitPrice,
      quantity: 2,
    },
  });

  await page.goto(`/app/store-entry/inventory?storeId=${STORY_STORE_ID}`);

  // exact 매칭으로 "당일재고 바꾼 이유" 입력과의 라벨 충돌을 피한다.
  const currentQuantityInput = page.getByLabel(`${product.name} 당일재고`, {
    exact: true,
  });
  await fillVisiblePlannedUnitPrices(page);
  const ledger = await prisma.dailyLedger.findUniqueOrThrow({
    where: {
      storeId_closingDate: {
        storeId: STORY_STORE_ID,
        closingDate: getTodayKstMidnight(),
      },
    },
    select: { id: true },
  });
  await markLossStepReviewed(ledger.id, await getHeadquartersUserId());
  await currentQuantityInput.fill("1.257");
  await page.getByRole("button", { name: "저장", exact: true }).click();

  await expect(
    page.getByText(
      "재고 수량은 0 이상이고 소수점 둘째 자리까지 입력할 수 있습니다.",
    ),
  ).toBeVisible();
  await expect(currentQuantityInput).toBeFocused();
  await expect(currentQuantityInput).toHaveAttribute("aria-invalid", "true");
  const describedBy =
    await currentQuantityInput.getAttribute("aria-describedby");
  expect(describedBy).toBeTruthy();
  await expect(page.locator(`[id="${describedBy}"]`)).toContainText(
    "재고 수량은 0 이상이고 소수점 둘째 자리까지 입력할 수 있습니다.",
  );

  await expect(currentQuantityInput).toHaveAttribute("inputmode", "decimal");
  const inputBox = await currentQuantityInput.boundingBox();
  const saveBox = await page
    .getByRole("button", { name: "저장", exact: true })
    .boundingBox();

  expect(inputBox?.height).toBeGreaterThanOrEqual(44);
  expect(saveBox?.height).toBeGreaterThanOrEqual(44);
});

test("stale version 재고 저장은 conflict dialog를 보여주고 입력값을 쓰지 않는다", async ({
  page,
}) => {
  await login(page);
  const actorId = await getHeadquartersUserId();
  const product = await seedProduct("스토리2-5 stale 재고 방어", "냉동", 7000);
  const ledger = await upsertLedger(getTodayKstMidnight(), actorId);

  await prisma.inventoryOpeningSnapshot.create({
    data: {
      storeId: STORY_STORE_ID,
      yearMonth: getCurrentKstYearMonth(),
      productId: product.id,
      productName: product.name,
      productCategory: product.category,
      productSpec: product.spec,
      unitPrice: product.defaultUnitPrice,
      quantity: 5,
    },
  });

  await page.goto(`/app/store-entry/inventory?storeId=${STORY_STORE_ID}`);
  const currentQuantityInput = page.getByLabel(`${product.name} 당일재고`, {
    exact: true,
  });
  const reasonInput = page.getByLabel(`${product.name} 재고 조정 이유`);
  await expect(currentQuantityInput).toBeVisible();

  await prisma.dailyLedger.update({
    where: { id: ledger.id },
    data: {
      workMemo: "재고 저장 전 다른 저장",
      updatedById: actorId,
      version: { increment: 1 },
    },
  });

  await currentQuantityInput.fill("4");
  await reasonInput.fill("충돌 뒤에도 남을 초안");
  await fillVisiblePlannedUnitPrices(page);
  await page.getByRole("button", { name: "저장", exact: true }).click();

  const conflictDialog = page.getByRole("dialog", {
    name: "저장 충돌이 발생했습니다",
  });
  await expect(conflictDialog).toBeVisible();
  await expect(conflictDialog.getByText("재고").first()).toBeVisible();
  await expect(
    conflictDialog.getByRole("button", { name: "최신값 다시 불러오기" }),
  ).toBeVisible();
  await conflictDialog.getByRole("button", { name: "계속 편집" }).click();
  await expect(conflictDialog).not.toBeVisible();
  await expect(currentQuantityInput).toHaveValue("4");
  await expect(reasonInput).toHaveValue("충돌 뒤에도 남을 초안");

  const savedInventoryCount = await prisma.ledgerInventoryItem.count({
    where: { dailyLedgerId: ledger.id, productId: product.id },
  });
  expect(savedInventoryCount).toBe(0);
});

test("전일·매입·손실·당일재고가 모두 0인 품목은 목록에서 숨기고 품목 추가로 복원한다", async ({
  page,
}) => {
  await login(page);
  const actorId = await getHeadquartersUserId();
  const ledger = await upsertLedger(getTodayKstMidnight(), actorId);
  await markLossStepReviewed(ledger.id, actorId);

  const zeroProduct = await seedProduct("스토리2-5 0재고 숨김", "냉동", 8000);
  const purchaseProduct = await seedProduct(
    "스토리2-5 0재고 매입유지",
    "냉동",
    9000,
  );
  const visibleProduct = await seedProduct(
    "스토리2-5 0재고 표시유지",
    "냉동",
    10000,
  );

  await prisma.ledgerInventoryItem.createMany({
    data: [
      {
        dailyLedgerId: ledger.id,
        productId: zeroProduct.id,
        productName: zeroProduct.name,
        productCategory: zeroProduct.category,
        productSpec: zeroProduct.spec,
        unitPrice: zeroProduct.defaultUnitPrice,
        previousQuantity: 0,
        purchasedQuantity: 0,
        currentQuantity: 0,
        quantity: 0,
        inventoryAmount: 0,
        isModified: false,
        createdById: actorId,
        updatedById: actorId,
      },
      {
        dailyLedgerId: ledger.id,
        productId: purchaseProduct.id,
        productName: purchaseProduct.name,
        productCategory: purchaseProduct.category,
        productSpec: purchaseProduct.spec,
        unitPrice: purchaseProduct.defaultUnitPrice,
        previousQuantity: 0,
        purchasedQuantity: 2,
        currentQuantity: 0,
        quantity: 0,
        inventoryAmount: 0,
        isModified: true,
        createdById: actorId,
        updatedById: actorId,
      },
      {
        dailyLedgerId: ledger.id,
        productId: visibleProduct.id,
        productName: visibleProduct.name,
        productCategory: visibleProduct.category,
        productSpec: visibleProduct.spec,
        unitPrice: visibleProduct.defaultUnitPrice,
        previousQuantity: 3,
        purchasedQuantity: 0,
        currentQuantity: 1,
        quantity: 1,
        inventoryAmount: 10000,
        isModified: true,
        createdById: actorId,
        updatedById: actorId,
      },
    ],
  });

  await page.goto(`/app/store-entry/inventory?storeId=${STORY_STORE_ID}`);

  await expect(
    page.locator("tr").filter({ hasText: zeroProduct.name }),
  ).toHaveCount(0);
  await expect(
    page.locator("tr").filter({ hasText: purchaseProduct.name }),
  ).toHaveCount(1);
  await expect(
    page.locator("tr").filter({ hasText: visibleProduct.name }),
  ).toHaveCount(1);

  const manualProductSelect = page.getByLabel("추가할 품목 선택");
  await expect(
    manualProductSelect.locator("option", { hasText: zeroProduct.name }),
  ).toHaveCount(1);
  await manualProductSelect.selectOption(zeroProduct.id);
  await page.getByRole("button", { name: "추가" }).click();

  const restoredInput = page.getByLabel(`${zeroProduct.name} 당일재고`, {
    exact: true,
  });
  await expect(restoredInput).toBeVisible();
  await expect(restoredInput).toHaveValue("0");

  // 0으로 저장하면 성공 응답에서도 다시 숨겨지고, 품목 추가 후보로는 남는다.
  await fillVisiblePlannedUnitPrices(page);
  await page.getByRole("button", { name: "저장", exact: true }).click();
  await expectInventorySaveSucceeded(page);
  await expect(
    page.locator("tr").filter({ hasText: zeroProduct.name }),
  ).toHaveCount(0);
  await expect(
    manualProductSelect.locator("option", { hasText: zeroProduct.name }),
  ).toHaveCount(1);
});

test("다른 재고를 저장해도 숨긴 기존 0재고 DB 행은 삭제되지 않는다", async ({
  page,
}) => {
  await login(page);
  const actorId = await getHeadquartersUserId();
  const ledger = await upsertLedger(getTodayKstMidnight(), actorId);
  await markLossStepReviewed(ledger.id, actorId);

  const zeroProduct = await seedProduct("스토리2-5 0재고 보존", "냉동", 8000);
  const editProduct = await seedProduct("스토리2-5 0재고 편집", "냉동", 9000);

  await prisma.ledgerInventoryItem.createMany({
    data: [
      {
        dailyLedgerId: ledger.id,
        productId: zeroProduct.id,
        productName: zeroProduct.name,
        productCategory: zeroProduct.category,
        productSpec: zeroProduct.spec,
        unitPrice: zeroProduct.defaultUnitPrice,
        previousQuantity: 0,
        purchasedQuantity: 0,
        currentQuantity: 0,
        quantity: 0,
        inventoryAmount: 0,
        isModified: false,
        createdById: actorId,
        updatedById: actorId,
      },
      {
        dailyLedgerId: ledger.id,
        productId: editProduct.id,
        productName: editProduct.name,
        productCategory: editProduct.category,
        productSpec: editProduct.spec,
        unitPrice: editProduct.defaultUnitPrice,
        previousQuantity: 4,
        purchasedQuantity: 0,
        currentQuantity: 4,
        quantity: 4,
        inventoryAmount: 36000,
        isModified: false,
        createdById: actorId,
        updatedById: actorId,
      },
    ],
  });

  await page.goto(`/app/store-entry/inventory?storeId=${STORY_STORE_ID}`);

  await expect(
    page.locator("tr").filter({ hasText: zeroProduct.name }),
  ).toHaveCount(0);

  await page
    .getByLabel(`${editProduct.name} 당일재고`, { exact: true })
    .fill("3");
  await fillVisiblePlannedUnitPrices(page);
  await page.getByRole("button", { name: "저장", exact: true }).click();
  await expectInventorySaveSucceeded(page);

  const preservedZeroRow = await prisma.ledgerInventoryItem.findUnique({
    where: {
      dailyLedgerId_productId: {
        dailyLedgerId: ledger.id,
        productId: zeroProduct.id,
      },
    },
    select: {
      previousQuantity: true,
      purchasedQuantity: true,
      currentQuantity: true,
      quantity: true,
    },
  });
  expect(preservedZeroRow).toBeTruthy();
  expect(preservedZeroRow?.previousQuantity.toString()).toBe("0");
  expect(preservedZeroRow?.purchasedQuantity.toString()).toBe("0");
  expect(preservedZeroRow?.currentQuantity?.toString()).toBe("0");
  expect(preservedZeroRow?.quantity?.toString()).toBe("0");

  await expect(
    page.locator("tr").filter({ hasText: zeroProduct.name }),
  ).toHaveCount(0);
});
