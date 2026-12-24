import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';

test('Risk opens the linked record and keeps register sorting available', async ({ page }) => {
  await page.goto('/risk/?risk=R-002');
  await expect(page.locator('[data-risk-id="R-002"]')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('heading', { name: 'PPE Controllability Inadequacy with Docked Starship HLS', level: 2 })).toBeVisible();
  await page.getByLabel('Sort risks').selectOption('title_asc');
  await expect(page.locator('[data-risk-id="R-002"]')).toHaveAttribute('aria-selected', 'true');
});

test('WBS opens a linked node and switches between tree and diagram', async ({ page }) => {
  await page.goto('/wbs/?wbs=1.3');
  await expect(page.getByRole('heading', { name: 'Power and Propulsion Element', exact: true })).toBeVisible();
  await page.getByRole('tab', { name: 'Diagram' }).click();
  await expect(page.locator('#structureSvg')).toBeVisible();
  await page.getByRole('tab', { name: 'Tree' }).click();
  await expect(page.getByRole('navigation', { name: 'Work breakdown structure' })).toBeVisible();
});

test('Risk shows modelled mitigation scores and ranks launch and cost effects', async ({ page }) => {
  await page.goto('/risk/?risk=R-002');
  const detail = page.locator('#risk-model');
  await expect(detail.getByText('3 × 5 = 15', { exact: true })).toBeVisible();
  await expect(detail.getByText('Modelled post-mitigation score', { exact: true })).toBeVisible();
  await expect(detail.getByText('9.07', { exact: true })).toBeVisible();
  await expect(detail.getByText('19.86 days earlier (0.65 months)', { exact: true })).toBeVisible();
  await expect(detail.getByText('$8.09M', { exact: true })).toBeVisible();

  const rows = page.getByRole('listbox', { name: 'Risks' }).getByRole('option');
  const sort = page.getByLabel('Sort risks');
  await sort.selectOption({ label: 'Launch date impact' });
  await expect(rows.nth(0)).toHaveAttribute('data-risk-id', 'R-002');
  await expect(rows.nth(1)).toHaveAttribute('data-risk-id', 'R-020');
  await sort.selectOption({ label: 'Cost impact' });
  await expect(rows.nth(0)).toHaveAttribute('data-risk-id', 'R-002');
  await expect(rows.nth(1)).toHaveAttribute('data-risk-id', 'R-001');
  await expect(rows.last()).toContainText('(if enabled)');
  await expect(rows.nth(0)).toContainText('19.86 days earlier · $8.09M net saved');
  await sort.selectOption({ label: 'Priority score' });
  await expect(rows.nth(0)).toHaveAttribute('data-risk-id', 'R-001');
});

test('Risk preserves the baseline, saves a local review and exports both', async ({ page }) => {
  await page.goto('/risk/?risk=R-002');
  const history = page.getByRole('region', { name: 'Review history' });
  const baseline = history.getByRole('listitem').filter({ hasText: 'Register baseline' });
  await expect(history.getByRole('listitem')).toHaveCount(1);
  await expect(baseline).toContainText('2025-03-31');
  await expect(baseline).toContainText('3 × 5 = 15');

  await history.getByText('Record a local review', { exact: true }).click();
  await history.getByLabel('Review date').fill('2025-04-01');
  await history.getByLabel('Likelihood (1–5)').fill('2');
  await history.getByLabel('Impact (1–5)').fill('4');
  await history.getByLabel('Review status').fill('   ');
  await history.getByRole('button', { name: 'Save local review' }).click();
  await expect(history.getByRole('status')).toContainText('Enter a valid review date');
  await expect(history.getByRole('listitem')).toHaveCount(1);
  await history.getByLabel('Review status').fill('Mitigation reviewed');
  await history.getByRole('button', { name: 'Save local review' }).click();
  await expect(history.getByRole('status')).toContainText('Local review saved');
  await page.reload();
  await expect(history.getByRole('listitem')).toHaveCount(2);
  await expect(history.getByRole('listitem').filter({ hasText: 'Local review' })).toContainText('2 × 4 = 8');

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    history.getByRole('button', { name: 'Export review history (JSON)' }).click(),
  ]);
  expect(download.suggestedFilename()).toBe('gateway-risk-review-history.json');
  const { risks } = JSON.parse(await readFile(await download.path(), 'utf8'));
  expect(risks.find(({ riskId }) => riskId === 'R-002').reviewHistory).toEqual([
    { date: '2025-03-31', likelihood: 3, impact: 5, priority: 15, status: 'Open - Under Analysis', source: 'register_baseline' },
    { date: '2025-04-01', likelihood: 2, impact: 4, priority: 8, status: 'Mitigation reviewed', source: 'local_review' },
  ]);
});

test('Risk keeps the register and review history when model data is unavailable', async ({ page }) => {
  await page.route('**/schedule/data/gateway-schedule.json', (route) => route.abort());
  await page.goto('/risk/?risk=R-002');
  await expect(page.locator('#risk-model')).toContainText('Modelled impacts unavailable');
  await expect(page.getByRole('region', { name: 'Review history' })).toContainText('2025-03-31');
  await expect(page.locator('[data-risk-id="R-002"]')).toHaveAttribute('aria-selected', 'true');
});

test('WBS displays the station before the tree and keeps draft summaries opt-in', async ({ page }) => {
  await page.goto('/wbs/?wbs=1.3');
  const station = page.getByRole('img', { name: /Lunar Gateway.*solar arrays/ });
  const tree = page.getByRole('navigation', { name: 'Work breakdown structure' });
  await expect(station).toBeVisible();
  await expect(station).toHaveJSProperty('naturalWidth', 2821);
  await expect(page.locator('figure.station-picture figcaption')).toBeVisible();
  await expect(tree).toBeVisible();
  const pictureBox = await station.boundingBox();
  expect(pictureBox.y + pictureBox.height).toBeLessThan((await tree.boundingBox()).y);

  const toggle = page.getByRole('button', { name: "Show draft one-line summaries (pending Greg's review)" });
  const badge = page.getByText("Draft — pending Greg's review", { exact: true });
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await expect(badge).toHaveCount(0);
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await expect(badge).toBeVisible();
  await expect(page.locator('.draft-summary')).toContainText('What it is: The spacecraft');
  await expect(page.locator('.draft-summary')).toContainText('What fails without it: The station');
  await page.getByRole('tab', { name: 'Diagram' }).click();
  await expect(page.locator('#structureView').getByText("Draft — pending Greg's review")).toBeVisible();
  await toggle.click();
  await expect(badge).toHaveCount(0);
});

test('WBS reports a draft load failure and retries only after opting in again', async ({ page }) => {
  await page.route('**/wbs-plain-summaries.draft.json', (route) => route.abort(), { times: 1 });
  await page.goto('/wbs/?wbs=1.3');
  const toggle = page.getByRole('button', { name: "Show draft one-line summaries (pending Greg's review)" });
  await toggle.click();
  await expect(page.locator('#draftSummaryStatus')).toContainText('Draft summaries are unavailable');
  await expect(page.locator('.draft-summary')).toHaveCount(0);
  await toggle.click();
  await toggle.click();
  await expect(page.getByText("Draft — pending Greg's review", { exact: true })).toBeVisible();
});
