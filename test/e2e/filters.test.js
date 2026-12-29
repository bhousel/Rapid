import { expect, locToPage, startRapid, test, TEST_MAP, waitForIdle, waitForOsmData } from './fixtures.js';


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

  await page.evaluate(() => rapidContext.systems.filters.saveFilterAsync({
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

  // It's in the list of filters with the others, by the name that the user gave it, before "Everything Else"
  await openFilters(page);
  await expect(page.locator('.filter-list li .filter-list-name').nth(-2)).toHaveText('My <big> buildings');
  await expect(page.locator('.filter-list li .filter-list-name').last()).toHaveText('Everything Else');
  const $item = page.locator('.filter-list li', { hasText: 'My <big> buildings' });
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
  await page.locator('.filter-list-link.add-filter').click();

  // A new filter needs a formula and a name before it can be saved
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
  await expect($editor.locator('.ok-button')).toBeDisabled();
  await $editor.locator('.filter-name-input').fill('My buildings');
  await $editor.getByLabel('Description').fill('Whatever has a building tag');
  await $editor.locator('.ok-button').click();
  await expect($editor).toHaveCount(0);

  // It's on at first, and turning it off hides what it matches
  const $item = page.locator('.filter-list li', { hasText: 'My buildings' });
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


test('a vertex that a custom filter hides is shown while its line is hovered, and a filter can show vertices alone', async ({ page, consoleErrors }) => {
  await startRapid(page, TEST_MAP);
  await waitForOsmData(page);
  await waitForIdle(page);

  // Tag a node along a road (as if it was downloaded that way), away from the road's ends
  const road = await page.evaluate(async () => {
    const editor = rapidContext.systems.editor;
    const way = editor.intersects().find(entity => entity.type === 'way' && entity.tags.name === 'East Bennett Street');
    const graph = editor.staging.graph;
    const nodeID = way.nodes.slice(1, -1).find(id => graph.parentWays(graph.entity(id)).length === 1) ?? way.nodes[1];
    const node = graph.entity(nodeID);
    editor.perform(Rapid.actionChangeTags(nodeID, { ...node.tags, highway: 'crossing' }));
    editor.commit({ annotation: 'test', selectedIDs: [] });
    const [a, b] = way.nodes.slice(0, 2).map(id => graph.entity(id).loc);
    return { id: way.id, nodeID: nodeID, loc: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] };
  });
  await waitForIdle(page);

  const isShown = id => page.evaluate(dataID => {
    const layer = rapidContext.systems.gfx.scene.layers.get('osm');
    return [...layer.features.values()].some(feature => feature.visible && feature.data?.id === dataID);
  }, id);
  const hovered = () => page.evaluate(() => [...rapidContext.systems.gfx.scene.getDataWithClass('hover')]);
  expect(await isShown(road.nodeID)).toBe(true);

  // Off, it hides the crossing, and not its road
  await page.evaluate(() => rapidContext.systems.filters.saveFilterAsync({
    id: 'custom-crossings', formula: 'geometry == "vertex" && tags.highway == "crossing"', enabled: false
  }));
  await expect.poll(() => isShown(road.nodeID)).toBe(false);
  expect(await isShown(road.id)).toBe(true);

  // Hovering the road shows it, and it's hidden again after that, with or without a pass
  const point = await locToPage(page, road.loc);
  await page.mouse.move(point.x - 40, point.y - 40);
  await page.mouse.move(point.x, point.y, { steps: 5 });
  await expect.poll(hovered).toEqual([road.id]);
  await expect.poll(() => isShown(road.nodeID)).toBe(true);
  await page.evaluate(() => rapidContext.systems.gfx.immediateRedraw());
  await waitForIdle(page);
  expect(await isShown(road.nodeID)).toBe(true);
  await page.mouse.move(point.x - 40, point.y - 40, { steps: 5 });
  await expect.poll(hovered).not.toContain(road.id);
  await expect.poll(() => isShown(road.nodeID)).toBe(false);

  // So does selecting it
  await page.evaluate(id => { rapidContext.enter('select', { selection: [id] }); }, road.id);
  await expect.poll(() => isShown(road.nodeID)).toBe(true);
  await page.evaluate(() => { rapidContext.enter('browse'); });
  await expect.poll(() => isShown(road.nodeID)).toBe(false);

  // On, it shows the crossing without its road, with everything else off
  await page.evaluate(() => {
    const filters = rapidContext.systems.filters;
    filters.disableAll();
    filters.enable('custom-crossings');
  });
  await expect.poll(() => isShown(road.id)).toBe(false);
  await expect.poll(() => isShown(road.nodeID)).toBe(true);
  await waitForIdle(page);
  expect(consoleErrors).toEqual([]);
});


test('a filter that comes with Rapid can be changed and deleted, and "Restore defaults" brings it back', async ({ page, consoleErrors }) => {
  await startRapid(page, TEST_MAP);
  await waitForOsmData(page);
  await waitForIdle(page);
  const before = await shownBuildings(page);
  expect(before).toBeGreaterThan(0);

  await openFilters(page);
  const $items = page.locator('.filter-list li');
  const $buildings = $items.filter({ hasText: /^Buildings/ });
  await expect($items).toHaveCount(16);

  // Off, it hides the buildings. With another formula, it doesn't match them anymore
  await $buildings.locator('label').click();
  await expect.poll(() => shownBuildings(page)).toBe(0);
  await $buildings.locator('.filter-fx').click();
  const $editor = page.locator('.modal-filter-rule');
  await expect($editor.locator('.filter-name-input')).toHaveValue('Buildings');
  await expect($editor.locator('.rule-result')).toHaveClass(/holds/);
  await $editor.locator('.rule-expression').fill('tags.building == "no such building"');
  await $editor.locator('.ok-button').click();
  await expect.poll(() => shownBuildings(page)).toBe(before);

  // Deleted, it's gone from the list
  await $buildings.locator('.filter-delete').click();
  await page.getByRole('button', { name: 'Yes, delete it' }).click();
  await expect($items).toHaveCount(15);
  await expect($buildings).toHaveCount(0);

  // ..and after a reload too
  await page.reload();
  await page.waitForFunction(() => globalThis.rapidContext?.systems?.editor?.started, null, { timeout: 60_000 });
  await waitForOsmData(page);
  await waitForIdle(page);
  await openFilters(page);
  await expect($items).toHaveCount(15);

  // It's back as it was at first: on, with its own formula
  await page.locator('.filter-list-link.restore-defaults').click();
  await page.getByRole('button', { name: 'Yes, restore them' }).click();
  await expect($items).toHaveCount(16);
  await expect($buildings.locator('input')).toBeChecked();
  expect(await shownBuildings(page)).toBe(before);
  await $buildings.locator('label').click();
  await expect.poll(() => shownBuildings(page)).toBe(0);
  await waitForIdle(page);
  expect(consoleErrors).toEqual([]);
});


test('changing a filter shows and hides features and the pins on areas, and doesn\'t style anything again', async ({ page, consoleErrors }) => {
  await startRapid(page, TEST_MAP);
  await waitForOsmData(page);
  await waitForIdle(page);

  // What's shown, and the label of each pin that's drawn on an area
  const shown = () => page.evaluate(() => {
    const features = [...rapidContext.systems.gfx.scene.layers.get('osm').features.values()].filter(feature => feature.visible);
    const pins = features.filter(feature => feature.id.includes('-poi-'));
    return {
      featureIDs: features.map(feature => feature.id).sort(),
      pins: Object.fromEntries(pins.map(feature => [feature.data.id, feature.label]))
    };
  });
  const numPins = async () => Object.keys((await shown()).pins).length;

  const before = await shown();
  const [firstID, secondID] = Object.keys(before.pins).filter(id => before.pins[id]).sort();
  expect(secondID).toBeTruthy();

  await page.evaluate(() => {
    const styles = rapidContext.systems.styles;
    const styleMatch = styles.styleMatch;
    globalThis.numStyled = 0;
    styles.styleMatch = function(...args) {
      globalThis.numStyled++;
      return styleMatch.apply(this, args);
    };
  });

  // Points off hides the pins with the points, and on shows them again
  await page.evaluate(() => rapidContext.systems.filters.disable('points'));
  await expect.poll(numPins).toBe(0);
  await waitForIdle(page);
  await page.evaluate(() => rapidContext.systems.filters.enable('points'));
  await expect.poll(shown).toEqual(before);
  await page.evaluate(() => rapidContext.systems.filters.disable('buildings'));
  await expect.poll(() => shownBuildings(page)).toBe(0);
  await page.evaluate(() => rapidContext.systems.filters.enable('buildings'));
  await expect.poll(shown).toEqual(before);
  await waitForIdle(page);
  expect(await page.evaluate(() => globalThis.numStyled)).toBe(0);

  // Areas that change while the pins are hidden have the right ones after: a new name, or none
  await page.evaluate(() => rapidContext.systems.filters.disable('points'));
  await expect.poll(numPins).toBe(0);
  await page.evaluate(([firstID, secondID]) => {
    const editor = rapidContext.systems.editor;
    const tags = editor.staging.graph.entity(firstID).tags;
    editor.perform(Rapid.actionChangeTags(firstID, { ...tags, name: 'Another name' }));
    editor.perform(Rapid.actionChangeTags(secondID, { building: 'yes' }));
    editor.commit({ annotation: 'test', selectedIDs: [] });
  }, [firstID, secondID]);
  await waitForIdle(page);
  expect(await numPins()).toBe(0);
  await page.evaluate(() => rapidContext.systems.filters.enable('points'));
  const { [secondID]: _, ...others } = before.pins;
  await expect.poll(async () => (await shown()).pins).toEqual({ ...others, [firstID]: 'Another name' });
  await waitForIdle(page);
  expect(consoleErrors).toEqual([]);
});


test('a range of levels hides what is on the others, and a new point starts on the level that is shown', async ({ page, consoleErrors }) => {
  await startRapid(page, TEST_MAP);
  await waitForOsmData(page);
  await waitForIdle(page);

  const shownRoads = () => page.evaluate(() => {
    const { editor, gfx } = rapidContext.systems;
    const graph = editor.staging.graph;
    return [...gfx.scene.layers.get('osm').features.values()]
      .filter(feature => feature.visible && feature.data?.type === 'way' && graph.hasEntity(feature.data.id)?.tags.highway)
      .length;
  });
  const roads = await shownRoads();
  expect(roads).toBeGreaterThan(0);

  // From "any", the first press is the ground, and the second is a level up, which has no roads
  await openFilters(page);
  await page.locator('.section-filters .hide-toggle').click();
  const $up = page.getByRole('button', { name: 'Level or layer: Go up' });
  await $up.click();
  await expect(page.getByLabel('Level or layer: Min')).toHaveValue('0');
  await page.getByLabel('Level or layer: Min').fill('2');
  await page.getByLabel('Level or layer: Min').press('Enter');
  await expect(page.getByLabel('Level or layer: Max')).toHaveValue('2');
  await expect.poll(shownRoads).toBe(0);
  await expect(page.locator('.filter-info .chip-levels')).toHaveText('2');
  await waitForIdle(page);

  // Added by the user on this level: the presets are there to pick from, and the point is on level 2
  await page.locator('button.add-point').click();
  const { x, y } = await locToPage(page, await page.evaluate(() => rapidContext.viewport.centerLoc()));
  await page.mouse.click(x - 75, y);   // (there's a building in the middle, and a point on its wall would be a vertex)
  await expect(page.locator('.preset-search-input')).toBeFocused();
  const tags = await page.evaluate(() => rapidContext.systems.editor.staging.graph.entity(rapidContext.selectedIDs()[0]).tags);
  expect(tags).toEqual({ level: '2' });

  await page.locator('.section-layer-filters').getByRole('link', { name: 'Show all' }).click();
  await expect.poll(shownRoads).toBe(roads);
  await waitForIdle(page);
  expect(consoleErrors).toEqual([]);
});


test('the footer counts a point that an edit hides, and not after an undo', async ({ page, consoleErrors }) => {
  await startRapid(page, TEST_MAP);
  await waitForOsmData(page);
  await waitForIdle(page);
  await page.evaluate(() => rapidContext.systems.filters.setLevelRange('height', { min: 1, max: 999 }));
  await waitForIdle(page);

  const hiddenCount = () => page.evaluate(() => rapidContext.systems.filters.levelCount);
  await expect(page.locator('.filter-info .chip-features')).toHaveText(String(await hiddenCount()));

  // A new point, whose only tag puts it on a level that isn't shown
  await page.locator('button.add-point').click();
  const { x, y } = await locToPage(page, await page.evaluate(() => rapidContext.viewport.centerLoc()));
  await page.mouse.click(x - 75, y);
  await expect(page.locator('.preset-search-input')).toBeFocused();
  await waitForIdle(page);
  const before = await hiddenCount();
  const pointID = await page.evaluate(() => {
    const { editor } = rapidContext.systems;
    const nodeID = rapidContext.selectedIDs()[0];
    editor.perform(Rapid.actionChangeTags(nodeID, { level: '0' }));
    editor.commit({ annotation: 'level', selectedIDs: [nodeID] });
    return nodeID;
  });
  await page.evaluate(() => { rapidContext.enter('browse'); });
  await expect.poll(hiddenCount).toBe(before + 1);
  await expect(page.locator('.filter-info .chip-features')).toHaveText(String(before + 1));

  await page.evaluate(() => { rapidContext.systems.editor.undo(); });
  await page.evaluate(() => { rapidContext.enter('browse'); });
  await expect.poll(hiddenCount).toBe(before);
  await expect(page.locator('.filter-info .chip-features')).toHaveText(String(before));
  expect(await page.evaluate(id => rapidContext.systems.editor.staging.graph.hasEntity(id)?.tags.level, pointID)).not.toBe('0');
  expect(consoleErrors).toEqual([]);
});


test('a range of dates hides what did not exist then', async ({ page, consoleErrors }) => {
  await startRapid(page, TEST_MAP);
  await waitForOsmData(page);
  await waitForIdle(page);

  // Give two buildings dates: these are edits, and edited features are hidden like any other
  const ids = await page.evaluate(() => {
    const { editor, gfx } = rapidContext.systems;
    const graph = editor.staging.graph;
    const ids = [...gfx.scene.layers.get('osm').features.values()]
      .filter(feature => feature.visible && graph.hasEntity(feature.data?.id)?.tags.building)
      .map(feature => feature.data.id);
    const [a, b] = [...new Set(ids)].map(id => graph.entity(id));
    editor.perform(
      Rapid.actionChangeTags(a.id, { ...a.tags, start_date: '1850', end_date: '1920s' }),
      Rapid.actionChangeTags(b.id, { ...b.tags, start_date: '~1970' })
    );
    editor.commit({ annotation: 'dates', selectedIDs: [] });
    return [a.id, b.id];
  });
  await waitForIdle(page);

  const shown = () => page.evaluate(ids => {
    const features = [...rapidContext.systems.gfx.scene.layers.get('osm').features.values()];
    return ids.map(id => features.some(feature => feature.visible && feature.data?.id === id));
  }, ids);
  await expect.poll(shown).toEqual([true, true]);

  await openFilters(page);
  await page.locator('.section-filters .hide-toggle').click();
  await page.locator('.section-layer-filters .hide-toggle').click();
  const hiddenIn = async (min, max) => {
    await page.getByLabel('Date: Min').fill(min);
    await page.getByLabel('Date: Min').press('Enter');
    await page.getByLabel('Date: Max').fill(max);
    await page.getByLabel('Date: Max').press('Enter');
    await waitForIdle(page);
    return page.evaluate(() => rapidContext.systems.filters.dateCount);
  };
  expect(await hiddenIn('1939', '1945-05')).toBe(2);
  await expect.poll(shown).toEqual([false, false]);
  await expect(page.locator('.filter-info .chip-dates')).toHaveText('1939 – 1945-05');
  expect(await hiddenIn('1925', '1925')).toBe(1);
  await expect.poll(shown).toEqual([true, false]);

  await page.locator('.section-date-filters').getByRole('link', { name: 'Show all' }).click();
  await expect(page.getByLabel('Date: Min')).toHaveValue('');
  await expect.poll(shown).toEqual([true, true]);
  await waitForIdle(page);
  expect(consoleErrors).toEqual([]);
});
