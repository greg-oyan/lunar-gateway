import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { DEMO_STORAGE_KEY } from '../suite-assets/demo-sync.js';

test('Schedule task URL opens the existing dependency timeline', async ({ page }) => {
  await page.goto('/schedule/?task=T-075');
  await expect(page.getByRole('region', { name: 'Selected task dependencies' }).locator('.dependency-timeline__bar.is-selected')).toBeVisible();
  await expect(page.locator('#detailPanel')).toContainText('HALO Declared Ready for Environmental Test');
});

test('Station module URL selects HALO without a demo scenario', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/?module=MHC');
  await page.locator('#launch-start').click();
  await expect(page.locator('#info')).toHaveClass(/show/);
  await expect(page.locator('#i-abbr')).toContainText(/HALO|MHC/);
});

const scheduleUrl = '/schedule/?task=T-044';
const handle = (page) => page.getByRole('slider', { name: 'Delay selected task' });
const payload = (page) => page.evaluate((key) => JSON.parse(localStorage.getItem(key)), DEMO_STORAGE_KEY);
const plusThree = (page) => page.getByRole('button', { name: '+3 mo', exact: true });

test('drag shifts the downstream network and cost curve live, then syncs a three-month slip', async ({ page }) => {
  await page.goto(scheduleUrl);
  await expect(handle(page)).toBeVisible();
  await handle(page).scrollIntoViewIfNeeded();
  const timeline = page.getByRole('region', { name: 'Selected task dependencies' });
  const successor = timeline.locator('[data-dependency-task="T-045"]');
  const launch = page.locator('.lane-milestone[data-select-id="M-024"]');
  const initial = await Promise.all([successor.getAttribute('data-schedule-start'), launch.getAttribute('data-schedule-date')]);
  const axisDays = Number(await timeline.getAttribute('data-days-in-view'));
  const box = await handle(page).boundingBox();
  const track = await handle(page).locator('..').boundingBox();
  const x = box.x + Math.min(8, box.width / 2);
  const y = box.y + box.height / 2;
  const distance = 90 * track.width * 0.92 / axisDays;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + distance / 2, y, { steps: 5 });
  await expect(page.getByRole('heading', { name: 'Cost Curve Shift' })).toBeVisible();
  expect(await payload(page)).toBeNull();
  const preview = await page.locator('[data-demo-series="shifted"]').getAttribute('points');
  await page.mouse.move(x + distance, y, { steps: 5 });
  await page.mouse.up();

  await expect(handle(page)).toHaveAttribute('aria-valuenow', '90');
  const daysLater = (date) => new Date(Date.parse(date) + 90 * 86_400_000).toISOString().slice(0, 10);
  await expect(successor).toHaveAttribute('data-schedule-start', daysLater(initial[0]));
  await expect(launch).toHaveAttribute('data-schedule-date', daysLater(initial[1]));
  await expect(page.locator('[data-demo-series="shifted"]')).not.toHaveAttribute('points', preview);
  await expect(page.getByRole('region', { name: 'Schedule slip scenario' })).toContainText('Launch slip: +90 days');
  await expect(page).toHaveURL(/demoTask=T-044&slipMonths=3/);
  const scenario = await payload(page);
  expect(scenario).toMatchObject({ taskId: 'T-044', wbsId: '1.3', moduleKey: 'PPE', slipDays: 90, slipMonths: 3, launchSlipDays: 90 });
  expect(scenario.affectedTaskCount).toBeGreaterThan(0);
  expect(scenario.costDeltaM).toBeGreaterThan(0);
  expect(scenario.shiftedByYear).not.toEqual(scenario.baselineByYear);
});

test('keyboard and buttons adjust the scenario, and Station clears it across open tabs', async ({ page, context }) => {
  await page.goto(scheduleUrl);
  const station = await context.newPage();
  await station.emulateMedia({ reducedMotion: 'reduce' });
  await station.goto('/');
  await station.locator('#launch-start').click();
  await expect(station.locator('#assembly')).toBeVisible();
  await page.bringToFront();
  await handle(page).focus();
  await handle(page).press('ArrowRight');
  await expect(handle(page)).toBeFocused();
  await expect(handle(page)).toHaveAttribute('aria-valuenow', '30');
  await expect(station.locator('#demo-slip-text')).toContainText('+30 days');
  await page.getByRole('button', { name: '−1 mo', exact: true }).click();
  await expect(station.locator('#demo-slip')).toBeHidden();
  await plusThree(page).press('Enter');
  await expect(station.locator('#demo-slip-text')).toContainText('PPE');
  await expect(station.locator('#demo-slip-text')).toContainText('Launch +90 days');
  await expect(station.locator('#info')).toHaveAttribute('data-demo-highlighted', 'PPE');
  await expect(station.locator('#i-abbr')).toHaveText('PPE');
  await station.getByRole('button', { name: 'Dismiss details' }).click();
  await expect(station.locator('#demo-slip-text')).toBeHidden();
  await station.getByRole('button', { name: 'Show slip details' }).click();
  await expect(station.locator('#demo-slip-text')).toBeVisible();
  await station.getByRole('button', { name: 'Reset slip' }).click();
  await expect(station.locator('#demo-slip')).toBeHidden();
  await expect(station.locator('#info')).not.toHaveAttribute('data-demo-highlighted', 'PPE');
  await expect(handle(page)).toHaveAttribute('aria-valuenow', '0');
  expect(await payload(page)).toBeNull();
});

test('Schedule keeps an explicit milestone selected when restoring an active slip', async ({ page }) => {
  await page.goto(scheduleUrl);
  await plusThree(page).click();

  for (const [query, milestone, title] of [
    ['milestone=M-006', 'M-006', 'Falcon Heavy award'],
    ['milestone=M-024&demoTask=T-044&slipMonths=3&module=PPE', 'M-024', 'PPE-HALO launch'],
  ]) {
    await page.goto('/schedule/?' + query);
    await expect(page.getByRole('heading', { name: 'Cost Curve Shift' })).toBeVisible();
    await expect(page.locator('#detailHeading')).toHaveText(title);
    await expect(page.locator(`.lane-milestone[data-select-id="${milestone}"]`)).toHaveAttribute('aria-pressed', 'true');
    await expect(page).toHaveURL(new RegExp(`[?&]milestone=${milestone}(?:&|$)`));
  }

  await page.goto('/schedule/?milestone=M-024&task=T-075&demoTask=T-044&slipMonths=3&module=PPE');
  await expect(page.getByRole('heading', { name: 'Cost Curve Shift' })).toBeVisible();
  await expect(page.locator('#detailHeading')).toHaveText('HALO Declared Ready for Environmental Test');
});

test('Schedule milestone and task dates show the scenario date with a baseline', async ({ page }) => {
  await page.goto('/schedule/?milestone=M-024');
  const detail = page.locator('#detailPanel');
  const subtitle = page.locator('#detailSubtitle');
  const launch = page.locator('.lane-milestone[data-select-id="M-024"]');

  await expect(subtitle).toHaveText('Apr 30, 2027 · Launch');
  await expect(launch).toHaveAttribute('title', 'PPE-HALO launch, Apr 30, 2027');
  await plusThree(page).click();

  await expect(subtitle).toHaveText('Jul 29, 2027 · Baseline: Apr 30, 2027 · Launch');
  await expect(launch).toHaveAttribute('title', 'PPE-HALO launch, Jul 29, 2027 · Baseline: Apr 30, 2027 (+90 days)');
  await expect(detail).toContainText('Jul 29, 2027 to Jul 29, 2027 · Baseline: Apr 30, 2027 to Apr 30, 2027');
  await expect(page.locator('.demo-drag-bar')).toHaveAttribute(
    'title',
    'PPE-HALO Launch on Falcon Heavy - L-Day: Jul 29, 2027 to Jul 29, 2027 · Baseline: Apr 30, 2027 to Apr 30, 2027',
  );
});

test('a Station link reconstructs the same scenario without shared browser storage', async ({ page, browser }) => {
  await page.goto(scheduleUrl);
  await plusThree(page).click();
  const href = await page.getByRole('link', { name: 'View affected module on 3D Station' }).getAttribute('href');
  const url = new URL(href, page.url());
  expect(Object.fromEntries(url.searchParams)).toMatchObject({ demoTask: 'T-044', slipMonths: '3', module: 'PPE' });
  const isolated = await browser.newContext({ reducedMotion: 'reduce' });
  try {
    const station = await isolated.newPage();
    await station.goto(url.href);
    await station.locator('#launch-start').click();
    await expect(station.locator('#demo-slip-text')).toContainText('Launch +90 days');
    await expect(station.locator('#info')).toHaveAttribute('data-demo-highlighted', 'PPE');
    expect(await payload(station)).toMatchObject({ taskId: 'T-044', slipDays: 90 });
  } finally {
    await isolated.close();
  }
});

test('unavailable cost phasing leaves the baseline Schedule usable', async ({ page }) => {
  await page.route('**/cost/data/gateway-cost.json', (route) => route.abort());
  await page.goto(scheduleUrl);
  await expect(page.getByText(/Cost phasing is unavailable/)).toBeVisible();
  await expect(page.locator('#detailPanel')).toContainText('PPE Pre-Shipment Review');
  await expect(handle(page)).toHaveCount(0);
});

for (const width of [1440, 390]) {
  test('active Schedule demo has no serious or critical axe violations at ' + width + 'px', async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(scheduleUrl);
    await plusThree(page).click();
    await expect(page.getByRole('heading', { name: 'Cost Curve Shift' })).toBeVisible();
    const { violations } = await new AxeBuilder({ page }).analyze();
    expect(violations.filter(({ impact }) => ['serious', 'critical'].includes(impact))).toEqual([]);
  });
}
