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
  await page.goto('/confidence/', { waitUntil: 'networkidle' });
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

test('NRHO simulation places perilune over the north pole and spends most of its period over the southern hemisphere', async ({ page }) => {
  await page.goto('/', { waitUntil: 'networkidle' });
  await page.locator('#launch-start').click();
  await page.waitForFunction(() => Boolean(window.__GATEWAY_ORBIT__), { timeout: 15000 });

  // Verify updated HUD labels and simplified orbit disclosure
  await expect(page.locator('#hud')).toContainText('1,450 / 69,500 km');
  await expect(page.locator('#oleg')).toContainText('simplified orbit');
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
    const dt = 10;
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

  // Perilune is directly over the north pole (+Y) at ~1,450 km altitude
  expect(orbitCheck.peri.y).toBeGreaterThan(0);
  expect(Math.abs(orbitCheck.peri.x)).toBeLessThan(1e-4);
  expect(orbitCheck.peri.altKm).toBeCloseTo(1450, 0);

  // Apolune is directly over the south pole (-Y) at ~69,500 km altitude
  expect(orbitCheck.apo.y).toBeLessThan(0);
  expect(Math.abs(orbitCheck.apo.x)).toBeLessThan(1e-4);
  expect(orbitCheck.apo.altKm).toBeCloseTo(69500, 0);

  // Station spends the vast majority of its orbital period over the southern hemisphere
  expect(orbitCheck.southFraction).toBeGreaterThan(0.85);

  // Velocity readout agrees with simulated position change
  expect(orbitCheck.reportedSpeed).toBeCloseTo(orbitCheck.expectedSpeed, 6);
});
