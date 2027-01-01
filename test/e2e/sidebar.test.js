import { test, expect, locToPage, startRapid, waitForIdle, waitForOsmData, TEST_MAP } from './fixtures.js';


/**
 * Finds East Bennett Street, and records in `globalThis.hovered` what the sidebar's throttle
 * hovers, as it runs: a data ID, or `null` for nothing.
 * @param page - The Playwright page
 * @return The road's `id`, and the `loc` of the middle of its first segment
 */
async function watchHovers(page) {
  return page.evaluate(() => {
    const { editor, ui } = rapidContext.systems;
    const graph = editor.staging.graph;
    const way = editor.intersects().find(entity => entity.type === 'way' && entity.tags.name === 'East Bennett Street');
    const [a, b] = way.nodes.slice(0, 2).map(nodeID => graph.entity(nodeID).loc);

    const sidebar = ui.Sidebar;
    const hover = sidebar._hover;
    globalThis.hovered = [];
    sidebar._hover = target => {
      hover(target);
      globalThis.hovered.push(target?.id ?? null);
    };
    return { id: way.id, loc: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] };
  });
}


test('keeps showing what is selected when a hover from before it arrives late', async ({ page, consoleErrors }) => {
  await startRapid(page, TEST_MAP);
  await waitForOsmData(page);
  await waitForIdle(page);
  const road = await watchHovers(page);

  // The pointer goes over the road and off it again, and the road is selected right after that:
  // the second hover is still waiting in the throttle
  await page.evaluate(id => {
    const { editor, ui } = rapidContext.systems;
    ui.Sidebar.hover(editor.staging.graph.entity(id));
    ui.Sidebar.hover(null);
    rapidContext.enter('select', { selection: [id] });
  }, road.id);

  await expect.poll(() => page.evaluate(() => globalThis.hovered)).toEqual([road.id, null]);
  expect(await page.evaluate(() => rapidContext.selectedIDs())).toEqual([road.id]);

  const sidebar = page.locator('.sidebar');
  await expect(sidebar.getByRole('button', { name: 'Residential Road' })).toBeVisible();
  await expect(sidebar.locator('.feature-list-wrap')).toBeHidden();
  expect(consoleErrors).toEqual([]);
});


test('keeps the upload form when saving with the pointer over a feature', async ({ page, consoleErrors }) => {
  await startRapid(page, TEST_MAP);
  await waitForOsmData(page);
  await waitForIdle(page);
  const road = await watchHovers(page);

  // As if logged in, with a made-up user: the form is only shown then
  await page.evaluate(() => {
    const osm = rapidContext.services.osm;
    osm.authenticated = () => true;
    osm.getUserDetailsAsync = () => Promise.resolve({ id: '1', display_name: 'tester', changesets_count: 1 });
    osm.getUserChangesetsAsync = () => Promise.resolve([]);
    osm.getUserPreferencesAsync = () => Promise.resolve({});
  });

  const point = await locToPage(page, road.loc);
  await page.mouse.move(point.x, point.y);
  await expect.poll(() => page.evaluate(() => globalThis.hovered.at(-1))).toBe(road.id);

  // Save mode has no hover behavior, and turning it off un-hovers the road
  await page.evaluate(() => { rapidContext.enter('save'); });
  await expect.poll(() => page.evaluate(() => globalThis.hovered.at(-1))).toBe(null);

  expect(await page.evaluate(() => rapidContext.mode.id)).toBe('save');
  await expect(page.locator('.sidebar .save-section')).toBeVisible();
  expect(consoleErrors).toEqual([]);
});


test('keeps the tags of a crossing and its node the same when a field changes', async ({ page, consoleErrors }) => {
  // The inspector asks taginfo what values the crossing's fields can have
  await page.route(/^https:\/\/taginfo\.openstreetmap\.org\//, route => route.fulfill({ json: { data: [] } }));
  await startRapid(page, TEST_MAP);
  await waitForOsmData(page);
  await waitForIdle(page);

  // Draw a crossing over East Bennett Street, and select it
  await page.evaluate(() => {
    const { editor } = rapidContext.systems;
    const { actionAddEntity, OsmNode, OsmWay } = Rapid;
    const graph = editor.staging.graph;
    const road = editor.intersects().find(entity => entity.type === 'way' && entity.tags.name === 'East Bennett Street');
    const [a, b] = road.nodes.slice(0, 2).map(nodeID => graph.entity(nodeID).loc);
    const x = (a[0] + b[0]) / 2;
    const y = (a[1] + b[1]) / 2;

    const node = (id, loc, tags = {}) => actionAddEntity(new OsmNode(rapidContext, { id: id, loc: loc, tags: tags }));
    editor.perform(
      node('n-1001', [x, y - 0.0001]),
      node('n-1002', [x, y], { highway: 'crossing' }),
      node('n-1003', [x, y + 0.0001]),
      actionAddEntity(road.addNode('n-1002', 1)),
      actionAddEntity(new OsmWay(rapidContext, { id: 'w-1001', nodes: ['n-1001', 'n-1002', 'n-1003'], tags: { highway: 'footway', footway: 'crossing' } }))
    );
    editor.commit({ annotation: 'drew a crossing', selectionAfter: ['w-1001'] });
    rapidContext.enter('select', { selection: ['w-1001'] });
  });

  const islands = () => page.evaluate(() => {
    const graph = rapidContext.systems.editor.staging.graph;
    return ['w-1001', 'n-1002'].map(entityID => graph.entity(entityID).tags['crossing:island'] ?? null);
  });

  expect(await islands()).toEqual([null, null]);
  await page.locator('.form-field-crossing_island .form-field-input-check').click();
  await expect.poll(islands).toEqual(['yes', 'yes']);
  expect(consoleErrors).toEqual([]);
});
