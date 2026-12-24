import { test, expect, startRapid, waitForIdle, locToPage, TEST_MAP } from './fixtures.js';

test('Fotoshi uses the native viewer and wraps its gallery without taking ownership from other providers', async ({ page, consoleErrors }) => {
  const photos = [
    { oid: 'fixture-photo-a', loc: [-85.6323, 41.9495], compass_angle: 90, license: 'CC-BY-4.0' },
    { oid: 'fixture-photo-b', loc: [-85.6323, 41.9495], compass_angle: 180, license: 'CC-BY-4.0' }
  ];
  const place = { fid: 'fixture-feature', loc: photos[0].loc, name: 'Simulated Fotoshi place', images: photos };
  await page.route('https://tiles.fotoshi.com/coverage_points/**', route =>
    route.fulfill({ contentType: 'application/vnd.mapbox-vector-tile', body: '' }));
  await page.route('https://editors.fotoshi.com/rapid/overlay/**', route =>
    route.fulfill({ json: { place } }));
  // This test does not exercise the inspector's Taginfo value suggestions.
  await page.route('https://taginfo.openstreetmap.org/api/4/key/values?*', route =>
    route.fulfill({ json: { data: [], total: 0 } }));
  await startRapid(page, TEST_MAP);
  await page.evaluate(async place => {
    const context = rapidContext;
    context.enter('browse');
    await context.services.fotoshi.startAsync();
    context.services.fotoshi.cachePlace(place, true);
    context.systems.gfx.scene.enableLayers('fotoshi');
    context.systems.photos.selectPhoto('fotoshi', place.images[0].oid);
  }, place);
  const viewer = page.locator('.fotoshi-wrapper');
  await expect(viewer).toBeVisible();
  await expect(viewer.locator('.fotoshi-title')).toHaveText(place.name);
  await expect(viewer.locator('.fotoshi-stage')).toHaveCSS('width', '380px');
  await viewer.getByRole('button', { name: /^Previous photo/ }).click();
  await expect.poll(() => page.evaluate(() => rapidContext.systems.photos.currPhotoID)).toBe('fixture-photo-b');
  await viewer.getByRole('button', { name: /^Next photo/ }).click();
  await expect.poll(() => page.evaluate(() => rapidContext.systems.photos.currPhotoID)).toBe('fixture-photo-a');
  expect(await page.evaluate(() => rapidContext.mode.id)).toBe('browse');
  await expect.poll(() => page.evaluate(() => rapidContext.systems.gfx.scene.layers.get('fotoshi').features.size)).toBe(3);
  await page.evaluate(() => {
    rapidContext.systems.photos.hideViewer();
  });
  await waitForIdle(page);
  const point = await locToPage(page, photos[0].loc);
  await page.mouse.click(point.x, point.y);
  await expect(viewer).toBeVisible();
  expect(await page.evaluate(() => rapidContext.systems.photos.currPhotoLayerID)).toBe('fotoshi');
  await page.evaluate(() => {
    const context = rapidContext;
    context.systems.photos.selectPhoto(null);
    context.systems.gfx.scene.disableLayers('fotoshi');
    context.services.fotoshi.hideViewer();
  });
  await expect(viewer).toBeHidden();
  await waitForIdle(page);
  expect(consoleErrors).toEqual([]);
});
