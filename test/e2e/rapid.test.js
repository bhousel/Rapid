import { test, expect, locToPage, startRapid, waitForIdle, waitForOsmData, TEST_MAP } from './fixtures.js';

// A Rapid dataset with one sidewalk, in an empty spot near `TEST_MAP`.
// Its data comes from the dev server, which serves the whole repo.
const DATASET = {
  assetID: 'e2e_datasets',
  scopes: [{
    scope: '*',
    datasets: {
      e2e_paths: {
        label: 'E2E paths',
        color: '#ff00ff',
        sourceUrl: '/test/e2e/data/paths.geojson',   // made absolute in the page
        conflated: false,
        dictionary: {
          transforms: [
            { order: 0, function: 'ignore', source: 'id', isID: true },
            { order: 1, function: 'copy', source: 'highway', target: 'highway' },
            { order: 2, function: 'copy', source: 'footway', target: 'footway' }
          ]
        }
      }
    }
  }]
};
const SIDEWALK_MIDDLE = [-85.632635, 41.948896];


test('shows a Rapid dataset, and adds a feature from it to OSM', async ({ page, consoleErrors }) => {
  await startRapid(page, TEST_MAP);
  await waitForOsmData(page);

  await page.evaluate(dataset => {
    const rapid = rapidContext.systems.rapid;
    const ds = dataset.scopes[0].datasets.e2e_paths;
    ds.sourceUrl = new URL(ds.sourceUrl, location.origin).href;
    rapid.merge(dataset);
    rapid.enableDatasets('e2e_paths');
  }, DATASET);

  // The sidewalk is drawn on the map
  await expect.poll(() => page.evaluate(() => rapidContext.systems.gfx.scene.layers.get('rapid').features.size))
    .toBeGreaterThan(0);
  await waitForIdle(page);

  // It's drawn by the layer's batches, not in Pixi's scene: the layer finds it under the pointer itself
  const drawn = await page.evaluate(() => {
    const features = [...rapidContext.systems.gfx.scene.layers.get('rapid').features.values()].filter(f => f.visible);
    return features.map(f => ({ batched: f.sceneContainer !== f.container, inScene: !!f.container.parent }));
  });
  expect(drawn.length).toBeGreaterThan(0);
  expect(drawn.every(f => f.batched && !f.inScene)).toBe(true);

  // A frame that only moves the view a little, inside the cull box, leaves the layer's features as they are
  const kept = await page.evaluate(async () => {
    const { gfx, map } = rapidContext.systems;
    const before = gfx.lastRenderFrame.id;
    map.pan([20, 0]);
    while (gfx.lastRenderFrame.id === before) await new Promise(resolve => { requestAnimationFrame(resolve); });
    return gfx.lastRenderFrame.layers.get('rapid').kept;
  });
  expect(kept).toBe(true);
  await waitForIdle(page);

  // Clicking it selects it, and the sidebar offers to add it
  const point = await locToPage(page, SIDEWALK_MIDDLE);
  await page.mouse.click(point.x, point.y);
  await expect.poll(() => page.evaluate(() => rapidContext.selectedIDs())).toEqual(['e2e_paths:1']);

  await page.locator('.sidebar').getByRole('button', { name: 'Add This Feature' }).click();

  // Now it's a new OSM way, with the tags from the dataset
  await expect.poll(() => page.evaluate(() => rapidContext.systems.rapid.isAcceptedOrIgnored('e2e_paths:1'))).toBe(true);
  const added = await page.evaluate(() => {
    const editor = rapidContext.systems.editor;
    const ways = editor.intersects().filter(entity => entity.type === 'way' && entity.isNew());
    return ways.map(way => ({ tags: way.tags, nodes: way.nodes.length }));
  });
  expect(added).toEqual([{ tags: { highway: 'footway', footway: 'sidewalk' }, nodes: 2 }]);

  // ..and the Rapid layer doesn't show it anymore, though it keeps its features while the view
  // doesn't change: accepting it asks the layer for a redraw
  await expect.poll(() => page.evaluate(() => {
    const layer = rapidContext.systems.gfx.scene.layers.get('rapid');
    return [...layer.features.values()].filter(f => f.visible && f.data?.dataID === 'e2e_paths:1').length;
  })).toBe(0);

  expect(consoleErrors).toEqual([]);
});


test('sets up a Rapid dataset on the Dataset Settings screen, one step of its data flow at a time', async ({ page, consoleErrors }) => {
  await startRapid(page, TEST_MAP);
  await waitForOsmData(page);

  await page.evaluate(dataset => {
    const rapid = rapidContext.systems.rapid;
    const ds = dataset.scopes[0].datasets.e2e_paths;
    ds.sourceUrl = new URL(ds.sourceUrl, location.origin).href;
    rapid.merge(dataset);
    rapid.enableDatasets('e2e_paths');
  }, DATASET);
  await waitForIdle(page);

  // Open the dataset's settings from the list of datasets
  await page.locator('button.rapid-features').click();
  const row = page.locator('.modal-dataset-toggle .rapid-dataset-rows > *', { hasText: 'E2E paths' });
  await row.locator('.rapid-dataset-settings').click();

  const settings = page.locator('.modal-dataset-settings');
  await expect(settings).toBeVisible();

  // The flow chart has a box for each step, in order, and the first step's panel is showing
  const flow = settings.getByRole('tablist');
  await expect(flow.getByRole('tab')).toHaveText([/^Source/, /^Clean/, /^Transform/, /^Match/, /^Filter/, /^Accept/]);
  await expect(flow.getByRole('tab', { selected: true })).toHaveText(/^Transform/);
  await expect(flow.getByRole('tab', { name: /Transform/ })).toContainText('3 rows');
  await expect(flow.getByRole('tab', { name: /Match/ })).toContainText('Off');
  await expect(flow.getByRole('tab', { name: /Clean/ })).toContainText('Merges, drops');
  const panel = settings.getByRole('tabpanel');
  await expect(panel.getByRole('heading', { name: 'Transform' })).toBeVisible();

  // The heading says which dataset this is, whichever step is showing
  await expect(settings.locator('.modal-heading')).toContainText('E2E paths');

  // Only the step's panel scrolls: the flow chart and the buttons stay where they are
  const scrolls = await settings.evaluate(modal => {
    const canScroll = selector => getComputedStyle(modal.querySelector(selector)).overflowY === 'auto';
    const content = modal.querySelector('.content');
    return { panel: canScroll('.dataset-settings-wrap'), contentFits: content.scrollHeight <= content.clientHeight };
  });
  expect(scrolls).toEqual({ panel: true, contentFits: true });

  // Clean: leave out lines shorter than half a meter. Its box says what it does as it's typed in.
  await flow.getByRole('tab', { name: /Clean/ }).click();
  await expect(panel.getByRole('heading', { name: 'Clean' })).toBeVisible();
  await panel.getByLabel('Merge points closer than').fill('');
  await expect(flow.getByRole('tab', { name: /Clean/ })).toContainText('Drops small ones');
  await panel.getByLabel('Merge points closer than').fill('0.1');
  await panel.getByLabel('Leave out lines shorter than').fill('0.5');
  await expect(flow.getByRole('tab', { name: /Clean/ })).toContainText('Merges, drops');

  // Match: turn matching on. Its box, and the boxes after it, say so.
  await flow.getByRole('tab', { name: /Match/ }).click();
  await expect(panel.getByRole('heading', { name: 'Match' })).toBeVisible();
  await panel.getByLabel('Match this dataset against the map').check();
  await expect(flow.getByRole('tab', { name: /Match/ })).toContainText('6 rules');   // lines, buildings, and four for points
  await expect(flow.getByRole('tab', { name: /Filter/ })).toContainText('New only');
  await expect(flow.getByRole('tab', { name: /Accept/ })).toContainText('Ends, crossings');

  // A condition that can't be read is marked, on its row and on the step's box, and OK won't save it
  const conditions = panel.locator('.match-table .rule-row .field-targetProps').first();
  await conditions.fill('highway=');
  await conditions.blur();
  await expect(conditions).toHaveClass(/invalid/);
  await expect(flow.getByRole('tab', { name: /Match/ })).toHaveClass(/invalid/);

  // From another step, OK goes to the step that needs fixing
  await flow.getByRole('tab', { name: /Filter/ }).click();
  await panel.getByLabel('Show features that are already mapped').check();
  await settings.getByRole('button', { name: 'OK' }).click();
  await expect(flow.getByRole('tab', { selected: true })).toHaveText(/^Match/);
  await expect(settings).toBeVisible();

  await panel.locator('.match-table .rule-row .field-targetProps').first().fill('highway=footway,steps');
  await panel.locator('.match-table .rule-row .field-targetProps').first().blur();
  await expect(flow.getByRole('tab', { name: /Match/ })).not.toHaveClass(/invalid/);

  // Accept: a new line joins at its ends and where it crosses, each by a switch
  await flow.getByRole('tab', { name: /Accept/ }).click();
  await expect(panel.getByRole('heading', { name: 'Accept' })).toBeVisible();
  await expect(panel.getByLabel('Connect the ends of a new line')).toBeChecked();
  await panel.getByLabel('Connect a new line where it crosses another').uncheck();
  await expect(flow.getByRole('tab', { name: /Accept/ })).toContainText('Ends only');

  // OK saves what was done in every step
  await settings.getByRole('button', { name: 'OK' }).click();
  await expect(settings).toBeHidden();

  const saved = await page.evaluate(() => {
    const ds = rapidContext.systems.rapid.datasets.get('e2e_paths');
    return {
      conflated: ds.conflated,
      showMatched: ds.conflation.showMatched,
      rules: ds.conflation.rules.map(rule => rule.target.props ?? null),
      joinEnds: ds.conflation.joinEnds,
      joinCrossings: ds.conflation.joinCrossings,
      clean: ds.clean,
      numTransforms: ds.dictionary.transforms.length
    };
  });
  expect(saved).toEqual({
    conflated: true,
    showMatched: true,
    rules: [[{ key: 'highway', op: 'in', value: ['footway', 'steps'] }], [{ key: 'building' }], null, null, null, null],
    joinEnds: true,
    joinCrossings: false,
    clean: { mergeMeters: 0.1, minLineMeters: 0.5, minAreaMeters: 0.04 },
    numTransforms: 3
  });

  expect(consoleErrors).toEqual([]);
});
