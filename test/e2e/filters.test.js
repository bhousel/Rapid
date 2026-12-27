import { expect, startRapid, test, TEST_MAP, waitForIdle, waitForOsmData } from './fixtures.js';


// The buildings that the OSM layer shows
function shownBuildings(page) {
  return page.evaluate(() => {
    const { editor, gfx } = rapidContext.systems;
    const graph = editor.staging.graph;
    return [...gfx.scene.layers.get('osm').features.values()]
      .filter(feature => feature.visible && graph.hasEntity(feature.data?.id)?.tags.building)
      .length;
  });
}


test('a custom filter hides what its formula matches, and is still there after a reload', async ({ page, consoleErrors }) => {
  await startRapid(page, TEST_MAP);
  await waitForOsmData(page);
  await waitForIdle(page);
  const before = await shownBuildings(page);
  expect(before).toBeGreaterThan(0);

  await page.evaluate(() => rapidContext.systems.filters.saveCustomFilterAsync({
    id: 'custom-test', name: 'My <big> buildings', formula: 'geometry == "area" && tags.building != null', enabled: false
  }));
  await expect.poll(() => shownBuildings(page)).toBe(0);
  expect(await page.evaluate(() => rapidContext.systems.filters.isEnabled('buildings'))).toBe(true);
  await expect.poll(() => page.evaluate(() => rapidContext.systems.filters.getStats()['custom-test'].count)).toBeGreaterThan(0);

  // A reload reads it back, off as it was
  await page.reload();
  await page.waitForFunction(() => globalThis.rapidContext?.systems?.editor?.started, null, { timeout: 60_000 });
  await waitForOsmData(page);
  await waitForIdle(page);
  expect(await page.evaluate(() => rapidContext.systems.database.status)).toBe('ok');
  expect(await shownBuildings(page)).toBe(0);

  // It's in the list of filters with the others, by the name that the user gave it
  await page.evaluate(() => rapidContext.systems.ui.Overmap.MapPanes.MapData.togglePane());
  const $item = page.locator('.layer-feature-list li', { hasText: 'My <big> buildings' });
  await expect($item).toHaveCount(1);
  await expect($item.locator('input')).not.toBeChecked();

  // Turning it on shows them again
  await page.evaluate(() => rapidContext.systems.filters.toggle('custom-test'));
  await expect($item.locator('input')).toBeChecked();
  await expect.poll(() => shownBuildings(page)).toBe(before);
  await waitForIdle(page);
  expect(consoleErrors).toEqual([]);
});
