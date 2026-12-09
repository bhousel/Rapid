import { test, expect, startRapid, waitForIdle, waitForOsmData, locToPage, TEST_MAP } from './fixtures.js';


test('Fotoshi shows a place\'s photos and reads text from them, without touching the selection', async ({ page, consoleErrors }) => {
  const photos = [
    { oid: 'fixture-photo-a', loc: [-85.6323, 41.9495], compass_angle: 90, username: 'someone', license: 'CC-BY-4.0',
      display_url: 'https://cdn.fotoshi.example/images/fixture-photo-a-2560.jpeg' },
    { oid: 'fixture-photo-b', loc: [-85.6323, 41.9495], compass_angle: 180, license: 'CC-BY-4.0',
      display_url: 'https://cdn.fotoshi.example/images/fixture-photo-b-2560.jpeg' }
  ];
  // At the middle of the map, so selecting a photo doesn't move the map away from the recorded OSM data
  const place = { fid: 'fixture-place', loc: [-85.6322, 41.9495], name: 'Fixture Cafe', category: 'Cafe', images: photos };
  const ocrRequests = [];

  await page.route('https://editors.fotoshi.com/rapid/**', route => {
    const url = route.request().url();
    if (url.includes('/overlay/tiles/')) {
      const { images, ...preview } = place;
      return route.fulfill({ json: { places: [{ ...preview, preview: images[0] }] } });
    } else if (url.includes('/overlay/places/')) {
      return route.fulfill({ json: { place } });
    } else if (url.endsWith('/ocr')) {
      ocrRequests.push(route.request().postDataJSON());
      return route.fulfill({ json: { text: 'Fixture Cafe\nMonday-Friday 9am-5pm' } });
    }
    return route.abort();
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

  await page.evaluate(() => rapidContext.systems.gfx.scene.enableLayers('fotoshi'));
  await expect.poll(() => page.evaluate(() => !!rapidContext.services.fotoshi.getImage('fixture-place.fixture-photo-a'))).toBe(true);
  await waitForIdle(page);

  // Click the photo's marker
  const point = await locToPage(page, photos[0].loc);
  await page.mouse.click(point.x, point.y);

  const viewer = page.locator('.fotoshi-wrapper');
  await expect(viewer).toBeVisible();
  await expect.poll(() => page.evaluate(() => rapidContext.systems.photos.currPhotoID)).toBe('fixture-place.fixture-photo-a');
  await expect(viewer.locator('.fotoshi-place-name')).toHaveText('Fixture Cafe');
  await expect(viewer.locator('.photo-attribution')).toContainText('@someone');
  await expect(viewer.locator('.fotoshi-thumbnail')).toHaveCount(2);
  expect(await page.evaluate(() => rapidContext.selectedIDs())).toEqual([roadID]);

  // Step through the place's photos, going around at the end
  await viewer.locator('.fotoshi-next').click();
  await expect.poll(() => page.evaluate(() => rapidContext.systems.photos.currPhotoID)).toBe('fixture-place.fixture-photo-b');
  await viewer.locator('.fotoshi-next').click();
  await expect.poll(() => page.evaluate(() => rapidContext.systems.photos.currPhotoID)).toBe('fixture-place.fixture-photo-a');
  await viewer.locator('.fotoshi-thumbnail').nth(1).click();
  await expect.poll(() => page.evaluate(() => rapidContext.systems.photos.currPhotoID)).toBe('fixture-place.fixture-photo-b');

  // Read the text on the photo, and turn its opening hours into a value
  await viewer.locator('.fotoshi-ocr-toggle').click();
  await viewer.getByRole('button', { name: 'Read the whole photo' }).click();
  const text = viewer.locator('.fotoshi-ocr-text');
  await expect(text).toHaveValue('Fixture Cafe\nMonday-Friday 9am-5pm');
  expect(ocrRequests).toEqual([{ photo_id: 'fixture-photo-b', box: [0, 0, 1, 1] }]);

  await viewer.getByRole('button', { name: 'Format Opening Hours' }).click();
  await expect(text).toHaveValue('Fixture Cafe\nMo-Fr 09:00-17:00');
  await viewer.locator('.fotoshi-ocr-undo').click();
  await expect(text).toHaveValue('Fixture Cafe\nMonday-Friday 9am-5pm');

  // Text read from one photo goes away with it
  await viewer.locator('.fotoshi-previous').click();
  await expect.poll(() => page.evaluate(() => rapidContext.systems.photos.currPhotoID)).toBe('fixture-place.fixture-photo-a');
  await expect(viewer.locator('.fotoshi-ocr-panel')).toBeHidden();

  await page.evaluate(() => rapidContext.systems.photos.hideViewer());
  await expect(viewer).toBeHidden();
  expect(await page.evaluate(() => rapidContext.selectedIDs())).toEqual([roadID]);

  await waitForIdle(page);
  expect(consoleErrors).toEqual([]);
});
