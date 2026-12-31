import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const ALL_PAGES = [
  { name: 'Simulation', path: '/' },
  { name: 'Overview', path: '/overview/' },
  { name: 'WBS', path: '/wbs/' },
  { name: 'Cost', path: '/cost/' },
  { name: 'Schedule', path: '/schedule/' },
  { name: 'Risk', path: '/risk/' },
  { name: 'Documents', path: '/documents/' },
  { name: 'Confidence', path: '/confidence/' },
];

function collectPageErrors(page) {
  const errors = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
  });
  page.on('pageerror', (err) => {
    errors.push(`pageerror: ${err.message}`);
  });
  return errors;
}

test.describe('All 8 pages smoke & accessibility', () => {
  for (const { name, path } of ALL_PAGES) {
    test(`${name} (${path}) loads cleanly with no console errors and no serious/critical axe violations`, async ({ page }) => {
      const errors = collectPageErrors(page);

      await page.goto(path, { waitUntil: 'networkidle' });
      await page.waitForTimeout(500);

      expect(errors, `Console/page errors on ${path}`).toEqual([]);

      const axe = await new AxeBuilder({ page }).analyze();
      const seriousOrCritical = axe.violations.filter((v) =>
        ['serious', 'critical'].includes(v.impact),
      );
      expect(
        seriousOrCritical,
        `Serious/critical axe violations on ${path}: ${JSON.stringify(
          seriousOrCritical.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.length })),
          null,
          2,
        )}`,
      ).toEqual([]);

      // Verify every focusable interactive control has an accessible name
      const unnamed = await page.evaluate(() => {
        const sel = 'button, a, input, select, textarea, [role=button], [role=link], [role=checkbox], [role=switch], [tabindex="0"]';
        const els = [...document.querySelectorAll(sel)];
        const bad = [];
        for (const el of els) {
          const style = window.getComputedStyle(el);
          if (style.display === 'none' || style.visibility === 'hidden') continue;
          const tag = el.tagName.toLowerCase();
          const hasName = Boolean(
            (el.getAttribute('aria-label') || '').trim() ||
            (el.getAttribute('aria-labelledby') || '').trim() ||
            (tag !== 'input' && tag !== 'select' && (el.textContent || '').trim()) ||
            (el.id && document.querySelector(`label[for="${el.id}"]`)?.textContent?.trim()) ||
            el.closest('label')?.textContent?.trim(),
          );
          if (!hasName) bad.push(el.outerHTML.slice(0, 120));
        }
        return bad;
      });
      expect(unnamed, `Unnamed interactive controls on ${path}`).toEqual([]);

      // Verify illustrative disclaimer and GAO pause notice appear on every page
      const bodyText = await page.locator('body').innerText();
      expect(bodyText).toContain('Illustrative data built from public NASA material. Not actual contract values or an official government position.');
      expect(bodyText).toContain('Plan as of early 2026 - NASA paused Gateway in March 2026 (GAO-26-108556');
    });
  }
});

test('Simulation runs offline using vendored Three.js and textures', async ({ page }) => {
  const errors = collectPageErrors(page);

  // Block all external network requests to simulate offline venue Wi-Fi
  await page.route('**/*', (route) => {
    const url = route.request().url();
    if (url.startsWith('http://127.0.0.1') || url.startsWith('http://localhost') || url.startsWith('data:') || url.startsWith('blob:')) {
      return route.continue();
    }
    return route.abort();
  });

  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#launch-start', { state: 'visible', timeout: 10_000 });
  await page.click('#launch-start');

  // Wait for loading screen to clear and WebGL canvas to be present
  await page.waitForSelector('canvas', { state: 'attached', timeout: 15_000 });
  await page.waitForTimeout(1000);

  // Ensure no uncaught pageerrors occurred even with external CDN blocked
  const pageErrors = errors.filter((e) => e.startsWith('pageerror:'));
  expect(pageErrors).toEqual([]);
});

test('Open-in handoffs preserve WBS scope across apps', async ({ page }) => {
  await page.goto('/overview/', { waitUntil: 'networkidle' });
  // Click PPE (WBS 1.3) bar row on Overview
  const ppeBar = page.locator('button.bar-row[data-wbs="1.3"]');
  await expect(ppeBar).toBeVisible();
  await ppeBar.click();
  await expect(page).toHaveURL(/wbs=1\.3/);

  // Follow an Open-in link to WBS Explorer
  const openInWbs = page.locator('a[href*="/wbs/"][href*="wbs=1.3"], a[href*="../wbs/"][href*="wbs=1.3"]').first();
  await expect(openInWbs).toBeVisible();
  await openInWbs.click();
  await page.waitForLoadState('networkidle');
  await expect(page).toHaveURL(/\/wbs\/.*wbs=1\.3/);

  // From WBS Explorer, follow Open-in to Cost Explorer
  const openInCost = page.locator('a[href*="../cost/"][href*="wbs=1.3"]').first();
  await expect(openInCost).toBeVisible();
  await openInCost.click();
  await page.waitForLoadState('networkidle');
  await expect(page).toHaveURL(/\/cost\/.*wbs=1\.3/);
});

test('WBS Schedule shows linked work when no task is critical or a milestone', async ({ page }) => {
  await page.goto('/wbs/?wbs=1.3.2');
  await page.locator('button[data-action="open-detail"][data-detail="schedule"]').click();
  await expect(page.getByRole('heading', { name: 'PPE Solar Power Array (ROSA) Manufacturing' })).toBeVisible();
});

test('Schedule milestone selection and WBS deep links open the inspector', async ({ page }) => {
  await page.goto('/schedule/');
  await page.getByRole('button', { name: 'All', exact: true }).click();
  await page.locator('.lane-milestone[data-select-id="M-003"]').click();
  await expect(page.getByRole('heading', { name: 'PPE award', exact: true })).toBeVisible();
  await expect(page).toHaveURL(/milestone=M-003/);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'PPE award', exact: true })).toBeVisible();

  await page.goto('/schedule/?wbs=1.3');
  await expect(page).toHaveURL(/wbs=1\.3/);
  await expect(page.locator('.lane-milestone[aria-pressed="true"]')).toBeVisible();
});

test('Schedule draws dependencies, shows network slack, and lets keyboard users follow an edge', async ({ page }) => {
  await page.goto('/schedule/?milestone=M-024&wbs=1.3');
  const timeline = page.getByRole('region', { name: 'Selected task dependencies' });
  await expect(timeline.locator('svg .dependency-path')).toHaveCount(3);
  await expect(timeline.getByText('+694d slack', { exact: true })).toBeVisible();
  const detail = page.locator('#detailPanel');
  await expect(detail.getByText('+694d slack', { exact: true })).toBeVisible();
  await expect(detail.getByRole('heading', { name: 'What is this waiting on?' })).toBeVisible();
  await expect(detail.getByRole('heading', { name: 'What does this hold up?' })).toBeVisible();
  const predecessor = detail.getByRole('button', { name: /T-130.*Falcon Heavy/ });
  await predecessor.focus();
  await predecessor.press('Enter');
  await expect(page).toHaveURL(/task=T-130/);
  await expect(page).toHaveURL(/wbs=1\.3/);
  const taskHeading = detail.getByRole('heading', { name: 'Falcon Heavy Vehicle Mate and Launch Pad Operations' });
  await expect(taskHeading).toBeFocused();
  await expect(detail.getByText('FS · -5d lag', { exact: true })).toBeVisible();
  await page.reload();
  await expect(taskHeading).toBeVisible();
});

test('Schedule does not show launch readiness dependencies for the Falcon Heavy award', async ({ page }) => {
  await page.goto('/schedule/?milestone=M-006');
  const detail = page.locator('#detailPanel');
  await expect(detail.getByRole('heading', { name: 'Falcon Heavy award', exact: true })).toBeVisible();
  await expect(detail).toContainText('Feb 9, 2021');
  await expect(detail.getByText(/Anchored to task|d slack/)).toHaveCount(0);
  await expect(detail.getByRole('heading', { name: 'What is this waiting on?' })).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Selected task dependencies' })).toHaveCount(0);

  await page.goto('/schedule/?milestone=M-023');
  await expect(detail.getByRole('heading', { name: 'What is this waiting on?' })).toBeVisible();
  await expect(detail).toContainText('T-131');
});

test('Schedule distinguishes critical and unlinked endpoints and handles unavailable data', async ({ page }) => {
  await page.goto('/schedule/?milestone=M-001');
  await expect(page.locator('#detailPanel').getByText('0d slack (Critical)', { exact: true })).toBeVisible();
  await expect(page.getByText('No direct predecessors.')).toBeVisible();
  await page.goto('/schedule/?task=T-165');
  await expect(page.getByText('No direct successors.')).toBeVisible();

  await page.route('**/gateway-schedule.json', (route) => route.fulfill({ status: 503 }));
  await page.goto('/schedule/');
  await expect(page.getByRole('heading', { name: 'Unable to load the Schedule Explorer' })).toBeVisible();
});

test('Ctrl-K global search opens, filters results, and navigates', async ({ page }) => {
  await page.goto('/overview/', { waitUntil: 'networkidle' });

  await page.keyboard.press('Control+k');
  const searchInput = page.locator('input[type="search"], .suite-search__input').first();
  await expect(searchInput).toBeVisible();

  await searchInput.fill('Power and Propulsion');
  await page.waitForTimeout(250);

  const firstResult = page.locator('.suite-search__item, [data-search-result], .suite-search a').first();
  await expect(firstResult).toBeVisible();
  await firstResult.click();
  await page.waitForLoadState('networkidle');
  expect(page.url()).not.toMatch(/\/overview\/$/);
});

test('Confidence Lab fixed-seed headline numbers match snapshot', async ({ page }) => {
  await page.goto('/confidence/?model=classic', { waitUntil: 'networkidle' });
  await page.waitForSelector('#tiles .tile');

  const snapshot = await page.evaluate(() => {
    const tiles = [...document.querySelectorAll('#tiles .tile')].map((el) => ({
      label: el.querySelector('.tile__label')?.textContent?.trim(),
      value: el.querySelector('.tile__value')?.textContent?.trim(),
      sub: el.querySelector('.tile__sub')?.textContent?.trim(),
    }));
    return {
      tiles,
      jointValue: document.getElementById('jointValue')?.textContent?.trim(),
      jointSub: document.getElementById('jointSub')?.textContent?.trim(),
      scenarioNote: document.getElementById('scenarioNote')?.textContent?.trim(),
      riskCount: document.getElementById('riskCount')?.textContent?.trim(),
    };
  });

  expect(snapshot).toEqual({
    tiles: [
      {
        label: 'Confidence in $7.3B',
        value: '1.8%',
        sub: 'of trials come in at or under the estimate · 41% on element ranges alone',
      },
      {
        label: 'Cost at 70% confidence',
        value: '$8.98B',
        sub: '$1.67B over the estimate · NASA baselines at 70%',
      },
      {
        label: 'Median launch slip',
        value: '14 months',
        sub: 'PPE-HALO launch: Apr 2027 to Jul 2028',
      },
    ],
    jointValue: 'Under 1%',
    jointSub: 'Cost alone 1.8% · date alone under 1%',
    scenarioNote: '10,000 trials',
    riskCount: '21 of 22 risk events on',
  });
});

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test(`Confidence Lab opens on interactive tools at ${viewport.width}x${viewport.height}`, async ({ page }) => {
    const { width, height } = viewport;
    await page.setViewportSize({ width, height });
    await page.goto('/confidence/');
    await expect(page.getByLabel('Confidence model')).toHaveValue('jcl');
    await expect(page.getByRole('heading', { name: 'What do you think the odds are?' })).toHaveCount(0);

    const riskConsequence = page.locator('#consequenceScale');
    await expect(riskConsequence).toBeVisible();
    expect(await riskConsequence.evaluate((input) => input.closest('label')?.textContent)).toContain('Risk consequence');
    const tileValues = page.locator('#tiles .tile__value');
    await expect(tileValues.first()).toHaveText(/\d/);
    for (const sliderId of ['consequenceScale', 'correlation', 'delayCostShare']) {
      const sliderBox = await page.locator(`#${sliderId}`).boundingBox();
      expect(sliderBox).not.toBeNull();
      expect(sliderBox.y + sliderBox.height).toBeLessThanOrEqual(height);
    }
    expect(await page.evaluate(() => {
      const tiles = document.getElementById('tiles');
      return tiles?.nextElementSibling === document.querySelector('.scenario');
    })).toBe(true);
    const before = await tileValues.allTextContents();
    await riskConsequence.focus();
    await riskConsequence.press('ArrowRight');
    await expect.poll(async () => {
      const after = await tileValues.allTextContents();
      return after.some((value, index) => value !== before[index]);
    }, { timeout: 30_000 }).toBe(true);
    await expect(page.getByRole('heading', { name: 'Criticality index' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Plan vs reality' })).toBeVisible();
    await page.getByRole('heading', { name: 'If HALO is three months late' }).click();
    await expect(page.getByText('493 days', { exact: true })).toBeVisible();
    await expect(page.getByText('0 days of launch slip', { exact: true })).toBeVisible();

    const axe = await new AxeBuilder({ page }).analyze();
    expect(axe.violations.filter(({ impact }) => ['serious', 'critical'].includes(impact))).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  });
}

for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
  test(`Confidence Lab keeps the layout stable while JCL runs at ${viewport.width}x${viewport.height}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    let releaseWorker;
    const workerGate = new Promise((resolve) => { releaseWorker = resolve; });
    await page.route('**/confidence/worker.js', async (route) => {
      const response = await route.fetch();
      await workerGate;
      await route.fulfill({ response });
    });

    try {
      await page.goto('/confidence/');
      await expect(page.locator('#modelStatus')).toHaveText('Running Schedule-driven JCL…');
      const tiles = page.locator('#tiles');
      await expect(tiles).toBeVisible();
      await expect(tiles).toHaveAttribute('aria-busy', 'true');
      await expect(tiles.locator('.tile__value')).toHaveCount(3);
      await expect(tiles.locator('.tile__value').first()).toHaveText('…');
      const loadingLabels = await tiles.locator('.tile__label').allTextContents();
      const scenario = page.locator('.scenario');
      const loadingBox = await scenario.boundingBox();
      expect(loadingBox).not.toBeNull();

      releaseWorker();
      await expect(tiles.locator('.tile__value').first()).toHaveText(/\d/);
      const loadedLabels = await tiles.locator('.tile__label').allTextContents();
      expect(loadedLabels).toEqual(loadingLabels);
      const loadedBox = await scenario.boundingBox();
      expect(loadedBox).not.toBeNull();
      expect(Math.abs(loadedBox.y - loadingBox.y)).toBeLessThanOrEqual(8);
    } finally {
      releaseWorker();
    }
  });
}

test('Confidence Lab syncs R-021 and persists, compares, exports and clears scenario snapshots', async ({ page }) => {
  await page.goto('/confidence/');
  await expect(page.locator('#riskCount')).toHaveText('21 of 22 risk events on');
  await page.getByRole('button', { name: 'Save as Scenario A' }).click();
  const comparison = page.getByRole('region', { name: 'Saved scenario comparison' });
  await expect(comparison.getByText('Not saved').first()).toBeVisible();

  const planRisk = page.getByRole('switch', { name: /Include R-021/ });
  await planRisk.focus();
  await planRisk.press('Space');
  await expect(planRisk).toBeChecked();
  await expect(page.locator('#riskCount')).toHaveText('22 of 22 risk events on');
  await page.locator('#risksFold summary').click();
  await expect(page.locator('#toggle-R-021')).toBeChecked();
  await page.locator('#toggle-R-021').uncheck();
  await expect(planRisk).not.toBeChecked();

  await page.getByLabel('Confidence model').selectOption('classic');
  await expect(page).toHaveURL(/model=classic/);
  await expect(page.getByRole('heading', { name: 'Criticality index' })).toBeHidden();
  await page.getByRole('button', { name: 'Save as Scenario B' }).click();
  await expect(comparison.getByText('Classic model', { exact: true })).toBeVisible();
  await expect(comparison.getByText('Schedule-driven JCL', { exact: true })).toBeVisible();
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export scenarios (JSON)' }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe('lunar-gateway-confidence-scenarios.json');
  const stream = await download.createReadStream();
  let exported = '';
  for await (const chunk of stream) exported += chunk;
  expect(JSON.parse(exported)).toMatchObject({ A: { model: 'jcl' }, B: { model: 'classic' } });

  await page.reload();
  await expect(comparison.getByText('Classic model', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Clear saved' }).click();
  await expect(page.getByText('No scenarios saved yet.')).toBeVisible();
});

test('Confidence Lab keeps the scenario controls and Classic available after a worker failure', async ({ page }) => {
  await page.route('**/confidence/worker.js', (route) => route.abort());
  await page.goto('/confidence/');
  await expect(page.locator('#consequenceScale')).toBeVisible();
  await expect(page.getByText('Could not run Schedule-driven JCL. Retry or choose Classic model.')).toBeVisible();
  await page.getByLabel('Confidence model').selectOption('classic');
  await expect(page.locator('#tiles').getByText('$8.98B')).toBeVisible();
  await page.getByRole('heading', { name: 'Old vs New headline numbers' }).click();
  await expect(page.getByText('Schedule-driven baseline unavailable.')).toBeVisible();
});

test('Confidence Lab preserves saved scenarios across tabs', async ({ page, context }) => {
  const otherTab = await context.newPage();
  await otherTab.addInitScript(() => window.addEventListener('storage', (event) => event.stopImmediatePropagation()));
  for (const tab of [page, otherTab]) {
    await tab.goto('/confidence/?model=classic');
    await expect(tab.getByText('No scenarios saved yet.')).toBeVisible();
  }
  await page.getByRole('button', { name: 'Save as Scenario A' }).click();
  await otherTab.getByRole('button', { name: 'Save as Scenario B' }).click();
  for (const tab of [page, otherTab]) {
    const comparison = tab.getByRole('region', { name: 'Saved scenario comparison' });
    await expect(comparison.getByText('Classic model', { exact: true })).toHaveCount(2);
  }
  await otherTab.getByRole('button', { name: 'Clear saved' }).click();
  await expect(page.getByText('No scenarios saved yet.')).toBeVisible();
});

test('Confidence Lab keeps the scenario controls and public timeline usable without model data and can retry', async ({ page }) => {
  const costData = '**/cost/data/gateway-cost.json';
  await page.route(costData, (route) => route.abort());
  await page.goto('/confidence/');
  const consequence = page.locator('#consequenceScale');
  await expect(consequence).toBeVisible();
  await expect(consequence).toBeDisabled();
  await expect(page.getByText('Could not load model inputs. Check your connection and retry.')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Plan vs reality' })).toBeVisible();
  await expect(page.locator('#tiles')).toBeHidden();

  await page.unroute(costData);
  await page.getByRole('button', { name: 'Retry model' }).click();
  await expect(page.locator('#tiles').getByText('$9.02B')).toBeVisible();
  await expect(consequence).toBeEnabled();
  await expect(page.locator('#tiles').getByText('17 months', { exact: true })).toBeVisible();
});

test('Keyboard navigation works for WBS tabs and Overview matrix cells', async ({ page }) => {
  await page.goto('/wbs/', { waitUntil: 'networkidle' });
  const diagramTab = page.locator('#structureViewBtn');
  await diagramTab.focus();
  await page.keyboard.press('Enter');
  await expect(diagramTab).toHaveAttribute('aria-selected', 'true');

  await page.goto('/overview/', { waitUntil: 'networkidle' });
  const filledCell = page.locator('button.matrix__cell--filled').first();
  await filledCell.focus();
  await page.keyboard.press('Enter');
  await expect(filledCell).toHaveClass(/matrix__cell--selected/);
});

test('Simulation opens a module deep link and hands back to free exploration after skipping the tour', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Tour Mode (90s)' }).click();
  await expect(page.getByText('Lunar Operating Context', { exact: true })).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('#tour-count')).toHaveText('Shot 1 of 8');
  await page.getByRole('button', { name: 'Skip Tour' }).click();
  await expect(page.locator('#tour-overlay')).toHaveAttribute('aria-hidden', 'true');
  await page.keyboard.press('Digit0');
  await expect(page.locator('#sp-0')).toHaveClass(/active/);
  await page.keyboard.press('KeyM');
  await expect(page.locator('canvas')).toBeVisible();
  await page.goto('/?module=PPE');
  await page.getByRole('button', { name: 'Start Demo' }).click();
  await expect(page.locator('#i-abbr')).toHaveText('PPE');
  await expect(page).toHaveURL(/module=PPE/);
  expect(errors.filter((error) => error.startsWith('pageerror:'))).toEqual([]);
});

test('NRHO simulation places perilune over the north pole and spends most of its period over the southern hemisphere', async ({ page }) => {
  await page.goto('/', { waitUntil: 'networkidle' });
  await page.locator('#launch-start').click();
  await page.waitForFunction(() => Boolean(window.__GATEWAY_ORBIT__), { timeout: 15000 });

  // Verify telemetry and the model disclosure use the generated trajectory.
  await expect(page.locator('#hud')).toContainText('1,488 / 69,433 km');
  await expect(page.locator('#oleg')).toContainText('CR3BP model');
  await expect(page.locator('#oleg')).toContainText('north pole');
  await expect(page.locator('#oleg')).toContainText('south pole');

  const orbitCheck = await page.evaluate(() => {
    const o = window.__GATEWAY_ORBIT__;
    const peri = o.sampleAt(0);
    const apo = o.sampleAt(o.T_REAL / 2);

    const N = 360;
    let southCount = 0;
    for (let i = 0; i < N; i += 1) {
      const s = o.sampleAt((i / N) * o.T_REAL);
      if (s.y < 0) southCount += 1;
    }

    // Verify speed readout agrees with position change at an arbitrary point
    const t0 = o.T_REAL * 0.25;
    const dt = 1;
    const pA = o.sampleAt(t0 - dt / 2);
    const pB = o.sampleAt(t0 + dt / 2);
    const dx = pB.x - pA.x;
    const dy = pB.y - pA.y;
    const dz = pB.z - pA.z;
    const distKm = (Math.hypot(dx, dy, dz) / o.ORBIT_VIS / o.MOON_R) * o.MOON_R_KM;
    const expectedSpeed = distKm / dt;
    const reportedSpeed = o.sampleAt(t0).speedKmS;

    return {
      peri,
      apo,
      southFraction: southCount / N,
      expectedSpeed,
      reportedSpeed,
    };
  });

  // The corrected orbit is three-dimensional and passes near, not exactly over, the poles.
  expect(orbitCheck.peri.y).toBeGreaterThan(0);
  expect(Math.abs(orbitCheck.peri.x)).toBeGreaterThan(0.1);
  expect(orbitCheck.peri.altKm).toBeGreaterThanOrEqual(1450);
  expect(orbitCheck.peri.altKm).toBeLessThanOrEqual(1510);

  expect(orbitCheck.apo.y).toBeLessThan(0);
  expect(Math.abs(orbitCheck.apo.x)).toBeGreaterThan(30);
  expect(Math.abs(orbitCheck.apo.altKm - 69500)).toBeLessThan(100);

  // Station spends the vast majority of its orbital period over the southern hemisphere
  expect(orbitCheck.southFraction).toBeGreaterThan(0.85);

  // Velocity readout agrees with simulated position change
  expect(orbitCheck.reportedSpeed).toBeCloseTo(orbitCheck.expectedSpeed, 6);
});

test('Generated NRHO table closes smoothly with polar apsides and consistent position and speed', async ({ request }) => {
  const data = await (await request.get('/suite-assets/data/gateway-nrho.json')).json();
  const { makeOrbit } = await import('../suite-assets/nrho.js');
  const orbit = makeOrbit(data);
  const { samples, periodSeconds: period, moonRadiusKm } = data;
  expect(samples).toHaveLength(2048);
  expect(period / 86400).toBeCloseTo(6.56, 2);
  expect(data.closureKm).toBeLessThan(0.001);
  const radii = samples.map(row => Math.hypot(...row.slice(0, 3)));
  const peri = radii.indexOf(Math.min(...radii));
  const apo = radii.indexOf(Math.max(...radii));
  expect(peri).toBe(0);
  expect(apo).toBe(samples.length / 2);
  expect(radii[peri] - moonRadiusKm).toBeGreaterThanOrEqual(1450);
  expect(radii[peri] - moonRadiusKm).toBeLessThanOrEqual(1510);
  expect(Math.abs(radii[apo] - moonRadiusKm - 69500)).toBeLessThan(100);
  expect(samples[peri][1] / radii[peri]).toBeGreaterThan(0.99);
  expect(samples[apo][1] / radii[apo]).toBeLessThan(-0.98);
  expect(orbit.sample(0)).toEqual(orbit.sample(period));
  for (const t of [0, period * 0.17, period / 2, period - 0.1]) {
    const a = orbit.sample(t - 0.05).position;
    const b = orbit.sample(t + 0.05).position;
    expect(orbit.sample(t).speedKmS).toBeCloseTo(Math.hypot(...b.map((v, i) => (v - a[i]) / 0.1)), 6);
  }
});

test('Immersive simulation scrubs assembly gates, colors the station and captures the canvas without errors', async ({ page }, testInfo) => {
  const errors = collectPageErrors(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await page.locator('#launch-start').click();
  await expect(page.locator('#sp-0')).toHaveClass(/active/);
  await page.locator('#assembly summary').click();
  const scrub = page.getByRole('slider', { name: /Plan date/ });
  await expect(scrub).toBeEnabled();
  const jump = iso => scrub.evaluate((input, date) => {
    input.value = (Date.parse(date) - Date.UTC(2027, 0, 1)) / 86400000;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }, iso);
  await page.getByLabel('Color by').selectOption('schedule');
  await jump('2027-04-30');
  await expect(page.locator('#assembly-list [data-module=PPE]')).toContainText('In transit');
  await jump('2028-02-28');
  await expect(page.locator('#assembly-list [data-module=PPE]')).toContainText('On orbit');
  await expect(page.locator('#assembly-list [data-module=IHAB]')).toContainText('Planned');
  await jump('2028-09-30');
  await expect(page.locator('#assembly-list [data-module=IHAB]')).toContainText('Planned');
  await jump('2028-10-01');
  await expect(page.locator('#assembly-list [data-module=IHAB]')).toContainText('In transit');
  await jump('2028-10-09');
  await expect(page.locator('#assembly-list [data-module=IHAB]')).toContainText('In transit');
  await jump('2028-10-10');
  await expect(page.locator('#assembly-list [data-module=IHAB]')).toContainText('On orbit');
  await jump('2030-03-15');
  await expect(page.locator('#assembly-list [data-module=EVR]')).toContainText('On orbit');
  await jump('2030-10-15');
  await expect(page.locator('#assembly-list [data-module=AIRLOCK]')).toContainText('On orbit');
  await expect(page.locator('#assembly-list [data-module=USHAB]')).toContainText('No scheduled arrival');
  await page.getByRole('button', { name: 'Play build' }).click();
  await expect(page.getByRole('button', { name: 'Pause build' })).toBeVisible();
  await page.locator('#assembly summary').click();
  const collapsedScrub = page.locator('#assembly-scrub');
  await expect(collapsedScrub).toBeHidden();
  const collapsedDay = Number(await collapsedScrub.inputValue());
  await expect.poll(async () => Number(await collapsedScrub.inputValue())).toBeGreaterThan(collapsedDay);
  await page.locator('#assembly summary').click();
  await page.getByRole('button', { name: 'Pause build' }).click();
  await page.getByRole('button', { name: 'Show assembled' }).click();
  await page.getByLabel('Color by').selectOption('cost');
  await expect(page.locator('#assembly-legend')).toContainText('higher illustrative WBS base estimate');
  await page.getByLabel('Color by').selectOption('risk');
  await expect(page.locator('#assembly-list [data-module=PPE]')).toContainText('20/25 · critical');
  await page.getByLabel('Color by').selectOption('normal');
  await page.locator('#assembly summary').click();
  await page.getByRole('button', { name: 'South pole view' }).click();
  await expect(page.locator('#sim-view-note')).toContainText('gold marker: lunar south pole');
  const canvas = page.locator('canvas');
  await expect(canvas).toBeVisible();
  const path = testInfo.outputPath('south-pole-canvas.png');
  const screenshot = await canvas.screenshot({ path });
  expect(screenshot.byteLength).toBeGreaterThan(10000);
  await testInfo.attach('South pole canvas', { path, contentType: 'image/png' });
  await page.getByRole('button', { name: 'Person for scale' }).click();
  await expect(page.locator('#sim-view-note')).toContainText('1.75 m');
  expect(errors).toEqual([]);
});

test('Camera controls can be reached by scrolling the HUD on a short phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 450 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await page.locator('#launch-start').click();
  const hud = page.locator('#hud.show');
  const camera = page.getByRole('button', { name: 'Person for scale' });
  await expect(hud).toBeVisible();
  await expect(camera).not.toBeInViewport();
  const { x, y } = await hud.boundingBox();
  await page.mouse.move(x + 20, y + 24);
  await page.mouse.wheel(0, 720);
  await expect(camera).toBeInViewport();
  await camera.click();
  await expect(camera).toHaveAttribute('aria-pressed', 'true');
});

test('Simulation offers a usable 2D orbit when WebGL 2 is unavailable', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.addInitScript(() => {
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, ...params) {
      return type.startsWith('webgl') ? null : getContext.call(this, type, ...params);
    };
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'View 2D Orbit' }).click();
  await expect(page.getByRole('heading', { name: 'Lunar Gateway orbit' })).toBeFocused();
  await expect(page.getByRole('img', { name: /Moon and southern NRHO/ })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Explore the schedule' })).toBeVisible();
  expect(errors).toEqual([]);
});
