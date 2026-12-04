import { test, expect, startRapid, waitForIdle, waitForOsmData, TEST_MAP } from './fixtures.js';


test('starts, loads OSM data, and logs no errors', async ({ page, consoleErrors }) => {
  await startRapid(page, TEST_MAP);
  await waitForOsmData(page);
  await waitForIdle(page);   // validation runs after the data loads
  expect(consoleErrors).toEqual([]);
});


test('draws the OSM data on the map', async ({ page }) => {
  await startRapid(page, TEST_MAP);
  await waitForOsmData(page);

  // `expect.poll` asks again until the answer passes (or the test times out), since drawing takes a few frames.
  await expect.poll(() => page.evaluate(() => rapidContext.systems.gfx.scene.layers.get('osm').features.size))
    .toBeGreaterThan(100);
});


// A file that startup needs (the list of languages, which l10n can't start without) is lost on the way.
// `page.route` runs before the fixture's routes, and sees the worker's requests too.
test('tries a lost startup file again, and starts', async ({ page }) => {
  let lost = 0;
  await page.route(/\/data\/languages\.min\.json/, route => {
    if (lost++ === 0) return route.abort('internetdisconnected');   // only the first time
    return route.fallback();
  });
  await startRapid(page, TEST_MAP);
  expect(lost).toBe(2);
});


test('says so when it can\'t start, rather than leaving the page blank', async ({ page, consoleErrors }) => {
  await page.route(/\/data\/languages\.min\.json/, route => route.abort('internetdisconnected'));
  await page.goto(`/dist/index-dev.html#background=none&${TEST_MAP}`);

  // (After the first try and two more, 2 and 5 seconds apart.)
  await expect(page.locator('.startup-error-title')).toHaveText(`Rapid couldn't start`, { timeout: 30_000 });
  await expect(page.locator('.startup-error-detail')).toContainText('languages.min.json');   // which file
  await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
  expect(consoleErrors.some(err => /languages\.min\.json/.test(err))).toBe(true);
});
