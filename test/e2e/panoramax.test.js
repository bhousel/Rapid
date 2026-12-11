import { test, expect, startRapid, waitForIdle, waitForOsmData, TEST_MAP } from './fixtures.js';


test('Panoramax shows a photo, and steps along its sequence, without touching the selection', async ({ page, consoleErrors }) => {
  // At the middle of the map, so selecting a photo doesn't move the map away from the recorded OSM data
  const loc = [-85.6323, 41.9495];
  const item = (id, links) => ({
    id: id,
    collection: 'fixture-sequence',
    geometry: { type: 'Point', coordinates: loc },
    providers: [{ name: 'someone', roles: ['producer'] }],
    properties: { datetime: '2025-03-20T08:55:23+00:00', 'view:azimuth': 90, 'pers:interior_orientation': { field_of_view: 70 } },
    assets: { sd: { href: `https://panoramax.example/${id}/sd.jpg` }, hd: { href: `https://panoramax.example/${id}/hd.jpg` } },
    links: [{ rel: 'license', href: 'https://creativecommons.org/licenses/by-sa/4.0/' }, ...links]
  });
  const items = {
    'fixture-photo-1': item('fixture-photo-1', [{ rel: 'next', href: 'https://api.panoramax.xyz/api/collections/fixture-sequence/items/fixture-photo-2' }]),
    'fixture-photo-2': item('fixture-photo-2', [{ rel: 'prev', href: 'https://api.panoramax.xyz/api/collections/fixture-sequence/items/fixture-photo-1' }])
  };

  // (On the browser context, so it answers the worker's tile requests too)
  await page.context().route('https://api.panoramax.xyz/**', route => {
    const url = route.request().url();
    if (url.endsWith('.mvt')) {
      return route.fulfill({ contentType: 'application/vnd.mapbox-vector-tile', body: Buffer.alloc(0) });   // no photos here
    }
    const id = url.split('/api/pictures/')[1];
    return items[id] ? route.fulfill({ json: items[id] }) : route.fulfill({ status: 404, json: {} });
  });

  await startRapid(page, TEST_MAP);
  await waitForOsmData(page);

  // Select a road, which the photos must leave selected
  const roadID = await page.evaluate(() => {
    const editor = rapidContext.systems.editor;
    const way = editor.intersects().find(entity => entity.type === 'way' && entity.tags.name === 'East Bennett Street');
    rapidContext.enter('select', { selection: [way.dataID] });
    return way.dataID;
  });

  // Select a photo that no tile has, the way a link does
  await page.evaluate(() => rapidContext.systems.photos.selectPhoto('panoramax', 'fixture-photo-1'));

  const viewer = page.locator('.panoramax-wrapper');
  await expect(viewer).toBeVisible();
  await expect(viewer.locator('.panoramax-image')).toHaveAttribute('src', 'https://panoramax.example/fixture-photo-1/sd.jpg');
  await expect(viewer.locator('.photo-attribution')).toContainText('someone');
  await expect(viewer.locator('.panoramax-previous')).toBeDisabled();
  expect(await page.evaluate(() => rapidContext.systems.gfx.scene.layers.get('panoramax').enabled)).toBe(true);

  // Step along the sequence
  await viewer.locator('.panoramax-next').click();
  await expect.poll(() => page.evaluate(() => rapidContext.systems.photos.currPhotoID)).toBe('fixture-photo-2');
  await expect(viewer.locator('.panoramax-image')).toHaveAttribute('src', 'https://panoramax.example/fixture-photo-2/sd.jpg');
  await expect(viewer.locator('.panoramax-next')).toBeDisabled();

  // Full size
  await viewer.locator('#panoramax-hires-input').check();
  await expect(viewer.locator('.panoramax-image')).toHaveAttribute('src', 'https://panoramax.example/fixture-photo-2/hd.jpg');

  expect(await page.evaluate(() => rapidContext.selectedIDs())).toEqual([roadID]);

  await page.evaluate(() => rapidContext.systems.photos.hideViewer());
  await expect(viewer).toBeHidden();

  await waitForIdle(page);
  expect(consoleErrors).toEqual([]);
});
