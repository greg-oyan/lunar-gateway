import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

test('Overview scopes the program and hands off to the matching Cost map', async ({ page }) => {
  await page.goto('/overview/');
  await page.locator('button.bar-row[data-wbs="1.3"]').click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Power and Propulsion Element');
  await page.locator('#headActions a[href*="/cost/"]').click();
  await expect(page).toHaveURL(/\/cost\/.*wbs=1\.3/);
  await expect(page.locator('.gateway-map [data-anchor="ppe"]').first()).toHaveAttribute('aria-pressed', 'true');
});

test('Cost defaults to the station map and preserves the selected fiscal year', async ({ page }) => {
  await page.goto('/cost/');
  await expect(page.locator('.gateway-map')).toBeVisible();
  await page.goto('/cost/?view=year&year=FY2024');
  await expect(page.locator('.year-row[data-year="FY2024"]')).toHaveAttribute('aria-pressed', 'true');
});

test('Overview leads with default JCL budget confidence and opens exact headline sources', async ({ page }) => {
  await page.goto('/overview/');
  const lead = page.locator('#pageSub');
  await expect(lead).toContainText('0.71% modelled probability');
  await expect(lead.getByRole('link', { name: '$7.3 billion', exact: true })).toHaveAttribute('title', '$7,305,000,000');
  await lead.getByRole('link', { name: '0.71%', exact: true }).click();
  await expect(page).toHaveURL(/\/confidence\//);

  await page.goto('/overview/');
  await page.getByRole('link', { name: /^Estimate/ }).click();
  const estimate = page.locator('[id="cost-row-1.0"]');
  await expect(estimate).toHaveAttribute('aria-current', 'true');
  await expect(estimate).toBeInViewport();

  await page.goto('/overview/');
  await page.getByRole('link', { name: /^Peak year/ }).click();
  await expect(page).toHaveURL(/year=FY2025/);
  await expect(page.locator('.year-row[data-year="FY2025"]')).toHaveAttribute('aria-pressed', 'true');

  await page.goto('/overview/');
  await page.getByRole('region', { name: 'Headline figures' }).getByRole('link', { name: /^Schedule\b/ }).click();
  await expect(page.locator('.lane-milestone[data-select-id="M-024"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('heading', { name: 'PPE-HALO launch', exact: true })).toBeVisible();

  await page.goto('/overview/');
  await page.getByRole('region', { name: 'Headline figures' }).getByRole('link', { name: /^Risk\b/ }).click();
  await expect(page.locator('[data-risk-id="R-001"]')).toHaveAttribute('aria-selected', 'true');
});

test('Overview keeps the headline links usable when the worker has no result', async ({ page }) => {
  let releaseWorker;
  const holdWorker = new Promise((resolve) => { releaseWorker = resolve; });
  await page.route('**/confidence/worker.js', async (route) => {
    await holdWorker;
    await route.fulfill({
      contentType: 'text/javascript',
      body: 'self.onmessage = () => self.postMessage({});',
    });
  });
  try {
    await page.goto('/overview/', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#pageSub')).toContainText('Computing');
  } finally {
    releaseWorker();
  }
  await expect(page.locator('#pageSub')).toContainText('is unavailable');
  await expect(page.getByRole('link', { name: /^Estimate/ })).toBeVisible();
});

test('Overview preserves focus on the Estimate tile when the delayed crosswalk renders', async ({ page }) => {
  let releaseCrosswalk;
  const heldCrosswalk = new Promise((resolve) => { releaseCrosswalk = resolve; });
  await page.route('**/gateway-crosswalk.json', async (route) => {
    await heldCrosswalk;
    await route.continue();
  });

  try {
    await page.goto('/overview/', { waitUntil: 'domcontentloaded' });
    const estimate = page.getByRole('link', { name: /^Estimate/ });
    await expect(estimate).toBeVisible();

    let reachedEstimate = false;
    for (let index = 0; index < 40; index += 1) {
      await page.keyboard.press('Tab');
      if (await estimate.evaluate((link) => link === document.activeElement)) {
        reachedEstimate = true;
        break;
      }
    }
    expect(reachedEstimate).toBe(true);
    await expect(estimate).toBeFocused();

    releaseCrosswalk();
    await expect(page.locator('#elementBars')).toBeVisible();
    await expect(estimate).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/cost\//);
  } finally {
    releaseCrosswalk();
  }
});

test('Cost shows the map before the evidence table, and combines both filters', async ({ page }) => {
  await page.goto('/cost/');
  const map = page.locator('.gateway-map');
  const table = page.getByRole('table', { name: 'Cost breakdown' });
  await expect(table).toBeVisible();
  expect(await map.evaluate((node) => node.getBoundingClientRect().bottom)).toBeLessThan(
    (await table.boundingBox()).y,
  );
  await expect(page.locator('.focus-panel__value span')).toHaveText('$7.3 billion');
  await expect(page.locator('.focus-panel__value span')).toHaveAttribute('title', '$7,305,000,000');
  const legend = page.getByRole('group', { name: 'Estimate confidence counts' });
  for (const label of ['20 high', '49 medium', '31 medium-low']) {
    await expect(legend.getByText(label, { exact: true })).toBeVisible();
  }
  await expect(page.getByText(/24 of 100 rows cite only/)).toBeVisible();
  await expect(table.locator('tbody tr')).toHaveCount(13);
  const management = table.getByRole('button', { name: /Program Management/ });
  await management.press('Enter');
  await expect(management).toHaveAttribute('aria-expanded', 'true');
  await expect(management).toBeFocused();
  await expect(page.locator('[id="cost-row-1.1.1"]')).toBeVisible();
  await page.getByRole('button', { name: 'Close all elements' }).click();
  await expect(table.locator('tbody tr')).toHaveCount(13);
  await page.getByRole('button', { name: 'Open all elements' }).click();
  await expect(table.locator('tbody tr')).toHaveCount(100);
  await expect(table.getByText('Illustrative only', { exact: true })).toHaveCount(24);

  const confidence = page.getByLabel('Estimate confidence', { exact: true });
  await confidence.selectOption('high');
  await expect(table.locator('tbody tr')).toHaveCount(20);
  await page.getByRole('checkbox', { name: 'Illustrative only' }).check();
  await expect(table.getByText('No cost rows match these filters.')).toBeVisible();
  await confidence.selectOption('medium');
  await expect(table.locator('tbody tr')).toHaveCount(24);
  await expect(page.locator('#cost-row-count')).toHaveText('24 of 100 cost rows shown');
});

test('Cost breakdown passes axe contrast and accessibility checks at 390px', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/cost/');
  await expect(page.getByRole('table', { name: 'Cost breakdown' })).toBeVisible();
  const { violations } = await new AxeBuilder({ page }).include('.cost-breakdown').analyze();
  expect(violations).toEqual([]);
});
