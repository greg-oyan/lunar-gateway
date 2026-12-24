import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { readFileSync } from 'node:fs';
import { PROGRAM_SHEETS, PROGRAM_STORAGE_KEY, SAMPLE_LABEL } from '../suite-assets/program-loader.js';
import { serializeCsv, writeXlsx } from '../suite-assets/program-xlsx.js';

test('Gateway remains the default Overview with its model and source handoff', async ({ page }) => {
  await page.goto('/overview/');
  await expect(page.getByRole('heading', { name: 'Program Overview' })).toBeVisible();
  await expect(page.locator('#pageSub')).toContainText('modelled probability');
  await expect(page.getByRole('link', { name: 'How the cost estimate was built' })).toHaveAttribute('href', /documents/);
});

const sampleName = 'Northside Hospital — East Wing Expansion';
const sampleButton = (page) => page.getByRole('button', { name: 'Load ' + sampleName });
const preview = (page) => page.locator('#programPreview');
const banner = (page) => page.getByRole('complementary', { name: 'Active program' });
const input = (page) => page.getByLabel('Choose one Excel workbook or all five CSV files together');
const stored = (page) => page.evaluate((key) => JSON.parse(localStorage.getItem(key)), PROGRAM_STORAGE_KEY);
const sampleData = () => JSON.parse(readFileSync(new URL('../suite-assets/data/sample-hospital-wing.json', import.meta.url))).sheets;
const customData = () => {
  const data = sampleData();
  data.structure[1][1] = 'Library Annex Construction';
  return data;
};
const csvFiles = (sheets) => Object.entries(sheets).map(([name, rows]) =>
  ({ name: name + '.csv', mimeType: 'text/csv', buffer: Buffer.from(serializeCsv(rows)) }));

test('Overview publishes each template as a direct download', async ({ page }) => {
  await page.goto('/overview/');
  await page.getByRole('link', { name: 'Load Your Own Program', exact: true }).click();
  await expect(page).toHaveURL(/#programLoaderTitle$/);
  await page.getByText('Templates and upload instructions', { exact: true }).click();
  const downloads = page.locator('#programLoader a[download]');
  await expect(downloads).toHaveCount(6);
  const names = ['program-template.xlsx', ...Object.keys(PROGRAM_SHEETS).map((name) => name + '.csv')];
  for (const [index, name] of names.entries()) {
    const [download] = await Promise.all([page.waitForEvent('download'), downloads.nth(index).click()]);
    expect(download.suggestedFilename()).toBe(name);
    expect(await download.failure()).toBeNull();
  }
});

test('the labelled sample persists, supports tabs and JSON export, and resets from another app', async ({ page, context }) => {
  await page.goto('/overview/');
  await sampleButton(page).click();
  await expect(preview(page).getByRole('heading', { name: sampleName })).toBeFocused();
  await expect(preview(page)).toContainText(SAMPLE_LABEL);
  await expect(banner(page)).toContainText(SAMPLE_LABEL);
  await expect(page.locator('#gatewayOverview')).toBeHidden();
  await expect(preview(page)).toContainText('$40,300,000.00');
  const tabs = page.getByRole('tablist', { name: 'Program sheets' });
  await tabs.getByRole('tab', { name: 'Structure' }).press('ArrowRight');
  await expect(tabs.getByRole('tab', { name: 'Cost' })).toBeFocused();
  await expect(page.getByRole('tabpanel')).toContainText('Design and permit fees');
  for (const [name, row] of [['Schedule', 'Fit out and commission'], ['Risks', 'Utility tie-in'], ['Documents', 'East wing design brief']]) {
    await tabs.getByRole('tab', { name }).click();
    await expect(page.getByRole('tabpanel')).toContainText(row);
  }
  await page.reload();
  await expect(preview(page)).toContainText(sampleName);
  const [download] = await Promise.all([
    page.waitForEvent('download'), page.getByRole('button', { name: 'Export program JSON' }).click(),
  ]);
  const exported = JSON.parse(readFileSync(await download.path(), 'utf8'));
  expect(exported).toMatchObject({ name: sampleName, kind: 'sample', label: SAMPLE_LABEL });
  expect(Object.keys(exported.sheets)).toEqual(Object.keys(PROGRAM_SHEETS));
  const cost = await context.newPage();
  await cost.goto('/cost/');
  await expect(banner(cost)).toContainText(SAMPLE_LABEL);
  await expect(banner(cost)).toContainText('This page still shows Gateway reference data.');
  await expect(banner(cost)).toContainText('Your program appears in the Overview preview:');
  await expect(banner(cost).getByRole('link', { name: 'Open Overview preview' })).toHaveAttribute('href', /overview/);
  await banner(cost).getByRole('button', { name: 'Return to Lunar Gateway' }).click();
  await expect(banner(cost)).toHaveCount(0);
  await expect(preview(page)).toBeHidden();
  await expect(page.locator('#gatewayOverview')).toBeVisible();
  expect(await stored(page)).toBeNull();
});

test('a valid five-sheet XLSX opens privately as the custom program', async ({ page }) => {
  await page.goto('/overview/?wbs=1.3');
  await expect(page.locator('#pageTitle')).toBeVisible();
  await expect(page.locator('#pageTitle')).not.toHaveText('Program Overview');
  const workbook = writeXlsx(customData());
  await input(page).setInputFiles({
    name: 'annex.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from(workbook),
  });
  await page.getByRole('button', { name: 'Load files' }).click();
  await expect(preview(page)).toContainText('Library Annex Construction');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Program Overview');
  expect(await stored(page)).toMatchObject({ name: 'Library Annex Construction', kind: 'upload' });
  await preview(page).getByRole('button', { name: 'Return to Lunar Gateway' }).click();
  await expect(page.locator('#gatewayOverview')).toBeVisible();
  await expect(page.locator('#pageTitle')).toBeVisible();
  expect(await stored(page)).toBeNull();
});

test('valid CSV files load; an invalid replacement gives actionable errors and preserves the current program', async ({ page }) => {
  await page.goto('/overview/');
  const data = customData();
  data.documents[1][3] = '<iframe src="https://example.invalid/private"></iframe>';
  await input(page).setInputFiles(csvFiles(data));
  await page.getByRole('button', { name: 'Load files' }).click();
  await expect(preview(page)).toContainText('Library Annex Construction');
  await page.getByRole('tab', { name: 'Documents' }).click();
  await expect(page.getByRole('tabpanel')).toContainText(data.documents[1][3]);
  await expect(page.getByRole('tabpanel').locator('iframe')).toHaveCount(0);
  data.cost[1][1] = 'not-in-structure';
  await input(page).setInputFiles(csvFiles(data));
  await page.getByRole('button', { name: 'Load files' }).click();
  await expect(page.getByRole('alert')).toContainText('cost, row 2: WBS ID "not-in-structure" was not found. Use an ID from the structure sheet.');
  expect(await stored(page)).toMatchObject({ name: 'Library Annex Construction' });
  expect((await stored(page)).sheets.cost[0].wbs_id).toBe('NSH.1');
});

for (const width of [1440, 390]) {
  test('the active program and upload panel have no serious or critical axe violations at ' + width + 'px', async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/overview/');
    await sampleButton(page).click();
    await expect(preview(page)).toBeVisible();
    await page.getByRole('tab', { name: 'Schedule' }).click();
    await page.getByText('Templates and upload instructions', { exact: true }).click();
    const { violations } = await new AxeBuilder({ page }).analyze();
    expect(violations.filter(({ impact }) => ['serious', 'critical'].includes(impact))).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  });
}
