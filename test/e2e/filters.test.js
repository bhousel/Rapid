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


// Opens the Filters pane, and waits until it has slid in (a click on a pane that's still off the side scrolls the app)
async function openFilters(page) {
  await page.evaluate(() => rapidContext.systems.ui.Overmap.MapPanes.Filters.togglePane());
  await page.waitForFunction(() => {
    const pane = document.querySelector('.filters-pane');
    return pane?.getBoundingClientRect().right <= globalThis.innerWidth && !pane.getAnimations().length;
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
  await openFilters(page);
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


test('a user writes a filter in the Formula Editor, changes it, and deletes it', async ({ page, consoleErrors }) => {
  await startRapid(page, TEST_MAP);
  await waitForOsmData(page);
  await waitForIdle(page);
  const before = await shownBuildings(page);
  expect(before).toBeGreaterThan(0);

  await openFilters(page);
  await page.locator('.feature-list-link.add-filter').click();

  // A new filter needs a formula before it can be saved
  const $editor = page.locator('.modal-filter-rule');
  const $formula = $editor.locator('.rule-expression');
  await expect($formula).toBeFocused();
  await expect($editor.locator('.ok-button')).toBeDisabled();
  await expect($editor.locator('.delete-button')).toHaveCount(0);
  await expect($editor.locator('.rule-names > .rule-name .rule-name-key')).toHaveText(['tags', 'geometry', 'lists']);
  await expect($editor.locator('.formula-help-item', { hasText: 'pastFuture()' })).toHaveCount(1);

  // As it's typed, it says how many of the features in the view it matches
  await $formula.pressSequentially('tags.building != null');
  await expect($editor.locator('.rule-count')).toHaveText(/^Matches \d+ of \d+ features in view\.$/);
  await $editor.locator('.filter-name-input').fill('My buildings');
  await $editor.getByLabel('Description').fill('Whatever has a building tag');
  await $editor.locator('.ok-button').click();
  await expect($editor).toHaveCount(0);

  // It's on at first, and turning it off hides what it matches
  const $item = page.locator('.layer-feature-list li', { hasText: 'My buildings' });
  await expect($item.locator('input')).toBeChecked();
  expect(await shownBuildings(page)).toBe(before);
  await $item.locator('label').click();
  await expect.poll(() => shownBuildings(page)).toBe(0);

  // Its f(x) opens it again, on a feature that it matches, and it stays off as it changes
  await $item.locator('.filter-fx').click();
  await expect($formula).toHaveValue('tags.building != null');
  await expect($editor.locator('.rule-result')).toHaveClass(/holds/);
  await $formula.fill('tags.building == "no such building"');
  await expect($editor.locator('.rule-result')).toHaveClass(/fails/);
  await $editor.locator('.ok-button').click();
  await expect.poll(() => shownBuildings(page)).toBe(before);
  await expect($item.locator('input')).not.toBeChecked();

  // Deleting it asks first
  await $item.locator('.filter-fx').click();
  await $editor.locator('.delete-button').click();
  await page.getByRole('button', { name: 'Yes, delete it' }).click();
  await expect($editor).toHaveCount(0);
  await expect($item).toHaveCount(0);
  await waitForIdle(page);
  expect(consoleErrors).toEqual([]);
});
