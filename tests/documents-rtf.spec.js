import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

test('Documents keeps the selected source and its raw-file handoff', async ({ page, request }) => {
  await page.goto('/documents/?doc=doc-card');
  await expect(page.locator('[data-document-id="doc-card"]')).toHaveAttribute('aria-selected', 'true');
  const raw = page.getByRole('link', { name: /Open (raw|RTF) file/ });
  await expect(raw).toHaveAttribute('target', '_blank');
  const response = await request.get(new URL(await raw.getAttribute('href'), page.url()).href);
  expect(response.ok()).toBe(true);
  expect(await response.text()).toMatch(/^\{\\rtf1/);
});

for (const [doc, heading, content] of [
  ['doc-card', /COST ANALYSIS REQUIREMENTS DESCRIPTION/, '$375 million'],
  ['doc-wbs-dictionary', /WORK BREAKDOWN STRUCTURE DICTIONARY/, '€565M'],
  ['doc-authority-guide', /GATEWAY DATA AUTHORITY GUIDE/, 'direct public announcement date'],
  ['doc-cost-basis', /COST BASIS OF ESTIMATE AND TRACEABILITY GUIDE/, 'Level-3 WBS values were then scaled'],
]) {
  test('renders the protected ' + doc + ' RTF in the document pane', async ({ page }) => {
    await page.goto('/documents/?doc=' + doc);
    const preview = page.getByRole('region', { name: 'Document text' });
    await expect(preview.getByRole('heading', { name: heading })).toBeVisible();
    await expect(preview).toContainText(content);
    await expect(preview.locator('.rtf-content ul').first()).toBeVisible();
    await expect(preview.locator('strong').first()).toBeVisible();
    if (doc === 'doc-card') await expect(preview.locator('em').first()).toContainText('Fictional Control ID');
  });
}

test('query highlights a single addressable sentence and its URL is repeatable', async ({ page }) => {
  await page.goto('/documents/?doc=doc-card&q=' + encodeURIComponent('$375 million firm-fixed-price contract'));
  const mark = page.locator('.rtf-content mark');
  await expect(mark).toContainText('The PPE is a solar electric propulsion (SEP) spacecraft');
  await expect(mark).not.toContainText('Key characteristics');
  await expect(mark).toBeFocused();
  await expect(mark).toBeInViewport();
  await expect(page.getByRole('link', { name: 'Open in Cost Explorer · 1.3' })).toBeVisible();

  const id = await mark.locator('..').getAttribute('data-sentence-id');
  await page.goto('/documents/?doc=doc-card&sentence=' + id);
  await expect(mark).toContainText('$375 million firm-fixed-price contract');
  await expect(mark).toBeInViewport();

  await page.goto('/documents/?doc=doc-card&q=Risk%20R-001');
  await page.getByRole('link', { name: 'Open in Risk Explorer · R-001' }).click();
  await expect(page.locator('[data-risk-id="R-001"]')).toHaveAttribute('aria-selected', 'true');
});

test('Cost row citation highlights its related passage and returns to the exact cost row', async ({ page }) => {
  await page.goto('/cost/?row=1.1.1');
  const row = page.locator('[id="cost-row-1.1.1"]');
  await row.getByRole('link', { name: /Cost Analysis Requirements Description/ }).click();
  const params = new URL(page.url()).searchParams;
  expect(Object.fromEntries(params)).toMatchObject({
    doc: 'doc-card', q: 'Program Control and Reporting', wbs: '1.1.1', from: 'cost',
  });
  await expect(page.locator('.rtf-content mark')).toContainText('Program Management');
  await expect(page.locator('#rtf-status')).toContainText('A related WBS 1.1 passage is highlighted');
  await page.getByRole('link', { name: 'Back to Cost Explorer · WBS 1.1.1' }).click();
  await expect(row).toHaveAttribute('aria-current', 'true');
  await expect(row).toBeInViewport();

  await page.locator('[id="cost-row-1.9"]').getByRole('link', { name: 'Phasing method' }).click();
  await expect(page.locator('.rtf-content mark')).toContainText('The master schedule extract is the primary driver');
  await page.getByRole('link', { name: 'Back to Cost Explorer · WBS 1.9' }).click();
  await expect(page.locator('[id="cost-row-1.9"]')).toHaveAttribute('aria-current', 'true');
});

test('WBS and Overview link to the appropriate document passages', async ({ page }) => {
  await page.goto('/wbs/?wbs=1.3.2');
  await page.getByRole('link', { name: 'WBS dictionary passage' }).click();
  await expect(page.locator('.rtf-content mark')).toContainText('1.3.2 Solar Power Array');
  await page.getByRole('link', { name: 'Back to WBS Explorer · WBS 1.3.2' }).click();
  await expect(page.locator('.overview-hero__title')).toContainText('Solar Power Array');

  await page.goto('/overview/');
  await page.getByRole('link', { name: 'How the cost estimate was built' }).click();
  await expect(page.locator('.rtf-content mark')).toContainText('Level-2 WBS current costs');
});

test('missing passages and unavailable previews do not remove the original file link', async ({ page }) => {
  await page.goto('/documents/?doc=doc-authority-guide&q=no-such-passage');
  await expect(page.locator('#rtf-status')).toHaveText('No matching sentence was found in this document.');
  await expect(page.locator('.rtf-content mark')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Open raw file' })).toBeVisible();

  await page.route('**/gateway_data_authority_guide.rtf', (route) => route.abort());
  await page.reload();
  await expect(page.locator('#rtf-status')).toContainText('The document preview could not be loaded.');
  await expect(page.getByRole('link', { name: 'Open raw file' })).toBeVisible();
});

for (const width of [1440, 390]) {
  test('highlighted document has no serious or critical axe violations at ' + width + 'px', async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/documents/?doc=doc-wbs-dictionary&q=WBS+1.3');
    await expect(page.locator('.rtf-content mark')).toBeInViewport();
    const { violations } = await new AxeBuilder({ page }).analyze();
    expect(violations.filter(({ impact }) => ['serious', 'critical'].includes(impact))).toEqual([]);
  });
}

test('phones open a long document as one page, with the rest a tap away', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/documents/?doc=doc-card');
  const more = page.getByRole('button', { name: 'Read the whole document' });
  await expect(more).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBeLessThan(5000);
  await more.click();
  await expect(more).toBeHidden();
  await expect(page.locator('.rtf-content')).toBeFocused();
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBeGreaterThan(10_000);
});
