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
        idField: 'id',
        dictionary: {
          transforms: [
            { order: 0, formula: '{"highway": source.highway}' },
            { order: 1, formula: 'source.footway == "sidewalk" ? {"footway": "sidewalk", "surface": "paved"} : {}' }
          ]
        }
      }
    }
  }]
};
const SIDEWALK_MIDDLE = [-85.632635, 41.948896];

// A made-up ArcGIS server, with roads in two layers (and a simplified copy of one), near `TEST_MAP`
const SERVER_URL = 'https://gis.example.com/arcgis/rest/services/County/My_Roads/MapServer';
const SERVER_LAYERS = [[1, 'Highways, small scale', 650001], [2, 'Highways', 1001], [8, 'Streets', 1001]].map(([id, name, maxScale]) => ({
  id, name, maxScale,
  geometryType: 'esriGeometryPolyline',
  capabilities: 'Map,Query,Data',
  supportedQueryFormats: 'JSON, geoJSON',
  maxRecordCount: 1000,
  fields: [{ name: 'OBJECTID', type: 'esriFieldTypeOID' }, { name: 'GlobalID', type: 'esriFieldTypeGlobalID' }, { name: 'NAME', type: 'esriFieldTypeString' }]
}));


/**
 * Answers for the made-up server: its layers, a sample of their features, where they are, and the
 * features in a tile (the same road in every tile, and in a sample). Like a real MapServer, it finds nothing in a box
 * unless it's told that the box is in degrees.
 */
function answerForServer(route) {
  const url = new URL(route.request().url());
  const params = url.searchParams;
  const headers = { 'access-control-allow-origin': '*' };
  if (url.pathname.endsWith('/layers')) return route.fulfill({ headers, json: { layers: SERVER_LAYERS } });
  if (url.pathname.endsWith('/MapServer')) return route.fulfill({ headers, json: { serviceDescription: 'Roads of the county' } });

  const layerID = Number(url.pathname.match(/MapServer\/(\d+)\/query$/)[1]);
  const properties = { OBJECTID: 7, GlobalID: `road-${layerID}`, NAME: 'Main St' };
  if (params.has('returnExtentOnly')) {
    const extent = { xmin: -86, ymin: 41, xmax: -85, ymax: 42, spatialReference: { wkid: 4326 } };
    return route.fulfill({ headers, json: { extent } });
  }
  if (params.get('f') === 'json') return route.fulfill({ headers, json: { features: [{ attributes: properties }] } });

  const y = 41.9489 + layerID / 10000;
  const road = { type: 'Feature', properties, geometry: { type: 'MultiLineString', coordinates: [[[-85.6330, y], [-85.6322, y]]] } };
  return route.fulfill({ headers, json: { type: 'FeatureCollection', features: (params.get('inSR') === '4326' || !params.has('geometry')) ? [road] : [] } });
}


test('shows a Rapid dataset, and adds a feature from it to OSM', async ({ page, consoleErrors }) => {
  await startRapid(page, TEST_MAP);
  await waitForOsmData(page);

  await page.evaluate(dataset => {
    const rapid = rapidContext.systems.rapid;
    const ds = dataset.scopes[0].datasets.e2e_paths;
    ds.sourceUrl = new URL(ds.sourceUrl, location.origin).href;
    rapidContext.systems.config.merge(dataset);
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
  expect(added).toEqual([{ tags: { highway: 'footway', footway: 'sidewalk', surface: 'paved' }, nodes: 2 }]);   // (surface from the mapping's group of tags)

  // ..and the Rapid layer doesn't show it anymore, though it keeps its features while the view
  // doesn't change: accepting it asks the layer for a redraw
  await expect.poll(() => page.evaluate(() => {
    const layer = rapidContext.systems.gfx.scene.layers.get('rapid');
    return [...layer.features.values()].filter(f => f.visible && f.data?.dataID === 'e2e_paths:1').length;
  })).toBe(0);

  expect(consoleErrors).toEqual([]);
});


test('says on the Rapid menu that a dataset couldn\'t be loaded, and tries again', async ({ page, consoleErrors }) => {
  await startRapid(page, TEST_MAP);
  await waitForOsmData(page);

  let isDown = true;
  await page.context().route(/e2e-down\.geojson/, route => isDown ?
    route.fulfill({ status: 410 }) :
    route.fulfill({ json: { type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [-85.6323, 41.9495] } }] } })
  );
  await page.evaluate(() => {
    const rapid = rapidContext.systems.rapid;
    rapidContext.systems.config.merge({ assetID: 'e2e_down', scopes: [{ scope: '*', datasets: {
      e2e_down: { label: 'E2E down', sourceUrl: new URL('/e2e-down.geojson', location.origin).href }
    } }] });
    rapid.enableDatasets('e2e_down');
  });

  await page.locator('button.rapid-features').click();
  const problem = page.locator('.rapid-row-dataset', { hasText: 'E2E down' }).locator('.rapid-row-problem');
  await expect(problem).toHaveText(/Rapid will try again soon/);

  isDown = false;   // (the menu stays open)
  await expect(problem).toBeHidden({ timeout: 30_000 });
  expect(await page.evaluate(() => rapidContext.systems.rapid.catalog.get('e2e_down').loadState)).toBe('loaded');
  expect(consoleErrors.filter(text => !/e2e_down|410/.test(text))).toEqual([]);
});


test('sets up a Rapid dataset on the Dataset Settings screen, one step of its data flow at a time', async ({ page, consoleErrors }) => {
  await startRapid(page, TEST_MAP);
  await waitForOsmData(page);

  await page.evaluate(dataset => {
    const rapid = rapidContext.systems.rapid;
    const ds = dataset.scopes[0].datasets.e2e_paths;
    ds.sourceUrl = new URL(ds.sourceUrl, location.origin).href;
    rapidContext.systems.config.merge(dataset);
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
  await expect(flow.getByRole('tab', { selected: true })).toHaveText(/^Source/);
  await expect(flow.getByRole('tab', { name: /Transform/ })).toContainText('2 rules');
  await expect(flow.getByRole('tab', { name: /Match/ })).toContainText('Off');
  await expect(flow.getByRole('tab', { name: /Clean/ })).toContainText('Merges, excludes');
  const panel = settings.getByRole('tabpanel');
  await expect(panel.getByRole('heading', { name: 'Source', exact: true })).toBeVisible();

  await flow.getByRole('tab', { name: /Transform/ }).click();
  await expect(panel.getByRole('heading', { name: 'Transform', exact: true })).toBeVisible();

  // Transform: Sources, Rules and Preview side by side. Each rule shows the fields it reads; the
  // Preview shows the loaded sidewalk going in, and the tags the rules give it coming out.
  const rules = panel.locator('.transform-rules .transform-row');
  await expect(rules.locator('.transform-sources')).toHaveText(['highway', 'footway']);
  await expect(rules.locator('.transform-tags')).toHaveText(['highway', 'footway, surface']);
  await expect(panel.locator('.sources-tree .tree-key')).toHaveText(['id', 'highway', 'footway']);
  await expect(panel.locator('.sources-tree .tree-used')).toHaveText(['', '0', '1']);
  await expect(panel.locator('.transform-preview .preview-tag')).toHaveText(['"highway": "footway",', '"footway": "sidewalk",', '"surface": "paved"']);

  // A rule's f(x) opens in an editor of its own, on top of the screen
  await rules.nth(1).locator('.transform-fx').click();
  const editor = page.locator('.modal-transform-rule');
  await expect(editor.locator('.rule-result .preview-tag')).toHaveText(['"footway": "sidewalk",', '"surface": "paved"']);
  await editor.locator('.cancel-button').click();
  await expect(editor).toHaveCount(0);

  // The heading says which dataset this is, whichever step is showing
  await expect(settings.locator('.modal-heading')).toContainText('E2E paths');

  // Only the step's panel scrolls: the flow chart and the buttons stay where they are
  const scrolls = await settings.evaluate(modal => {
    const canScroll = selector => getComputedStyle(modal.querySelector(selector)).overflowY === 'auto';
    const content = modal.querySelector('.content');
    return { panel: canScroll('.dataset-settings-wrap'), contentFits: content.scrollHeight <= content.clientHeight };
  });
  expect(scrolls).toEqual({ panel: true, contentFits: true });

  // Clean: exclude lines shorter than half a meter. Its box says what it does as it's typed in.
  await flow.getByRole('tab', { name: /Clean/ }).click();
  await expect(panel.getByRole('heading', { name: 'Clean', exact: true })).toBeVisible();
  await panel.getByLabel('Merge points closer than').fill('');
  await expect(flow.getByRole('tab', { name: /Clean/ })).toContainText('Excludes small ones');
  await panel.getByLabel('Merge points closer than').fill('0.1');
  await panel.getByLabel('Exclude lines shorter than').fill('0.5');
  await expect(flow.getByRole('tab', { name: /Clean/ })).toContainText('Merges, excludes');

  // ..and exclude the steps: an exclude rule in CEL, written in the formula editor, which says how
  // many of the loaded features it would
  await panel.getByRole('link', { name: 'Add a new exclude rule' }).click();
  const conditionEditor = page.locator('.modal-exclude-rule');
  await conditionEditor.locator('.rule-expression').fill('source.highway == "steps"');
  await conditionEditor.getByRole('button', { name: 'OK', exact: true }).click();
  await expect(conditionEditor).toHaveCount(0);
  await expect(panel.locator('.exclude-row .transform-sources')).toHaveText('highway');
  await expect(panel.locator('.exclude-count')).toHaveText('0 of 1');

  // Match: turn matching on. Its box, and the boxes after it, say so.
  await flow.getByRole('tab', { name: /Match/ }).click();
  await expect(panel.getByRole('heading', { name: 'Match', exact: true })).toBeVisible();
  await panel.getByLabel('Enable matching (conflation)').check();
  await expect(flow.getByRole('tab', { name: /Match/ })).toContainText('No rules');
  await panel.getByRole('link', { name: 'Add a match rule to match footways' }).click();
  await panel.getByRole('link', { name: 'Add a match rule to match buildings' }).click();
  await expect(flow.getByRole('tab', { name: /Match/ })).toContainText('2 rules');
  await expect(flow.getByRole('tab', { name: /Filter/ })).toContainText('New only');
  await expect(flow.getByRole('tab', { name: /Accept/ })).toContainText('Ends, crossings');

  // A rule's condition is written in the editor that its f(x) opens. One that can't be read is
  // marked, in the editor, on its row and on the step's box, and OK won't save it.
  const fx = panel.locator('.match-table .rule-row .transform-fx').first();
  const editRule = async (text) => {
    await fx.click();
    const ruleEditor = page.locator('.modal-match-rule');
    await ruleEditor.locator('.rule-expression').fill(text);
    return ruleEditor;
  };
  let ruleEditor = await editRule('candidate.highway ==');
  await expect(ruleEditor.locator('.rule-error')).toBeVisible();
  await ruleEditor.getByRole('button', { name: 'OK', exact: true }).click();
  await expect(fx).toHaveClass(/invalid/);
  await expect(flow.getByRole('tab', { name: /Match/ })).toHaveClass(/invalid/);

  // From another step, OK goes to the step that needs fixing
  await flow.getByRole('tab', { name: /Filter/ }).click();
  await panel.getByLabel('Show features that are already mapped').check();
  await settings.getByRole('button', { name: 'OK', exact: true }).click();
  await expect(flow.getByRole('tab', { selected: true })).toHaveText(/^Match/);
  await expect(settings).toBeVisible();

  ruleEditor = await editRule('candidate.highway in ["footway", "steps"]');
  await expect(ruleEditor.locator('.rule-error')).toBeHidden();
  await ruleEditor.getByRole('button', { name: 'OK', exact: true }).click();
  await expect(flow.getByRole('tab', { name: /Match/ })).not.toHaveClass(/invalid/);

  // Accept: a new line joins at its ends and where it crosses, each by a switch
  await flow.getByRole('tab', { name: /Accept/ }).click();
  await expect(panel.getByRole('heading', { name: 'Accept', exact: true })).toBeVisible();
  await expect(panel.getByLabel('Connect the ends of a new line')).toBeChecked();
  await panel.getByLabel('Connect a new line where it crosses another').uncheck();
  await expect(flow.getByRole('tab', { name: /Accept/ })).toContainText('Ends only');

  // OK saves what was done in every step
  await settings.getByRole('button', { name: 'OK', exact: true }).click();
  await expect(settings).toBeHidden();

  const saved = await page.evaluate(() => {
    const ds = rapidContext.systems.rapid.datasets.get('e2e_paths');
    return {
      conflated: ds.conflated,
      showMatched: ds.conflation.showMatched,
      rules: ds.conflation.rules.map(rule => rule.formula ?? null),
      joinEnds: ds.conflation.joinEnds,
      joinCrossings: ds.conflation.joinCrossings,
      clean: ds.clean,
      numTransforms: ds.dictionary.transforms.length
    };
  });
  expect(saved).toEqual({
    conflated: true,
    showMatched: true,
    rules: [
      'candidate.highway in ["footway", "steps"]',
      'tags.building != null && tags.building != "no" && candidate.building != null && candidate.building != "no"'
    ],
    joinEnds: true,
    joinCrossings: false,
    clean: { mergeMeters: 0.1, minLineMeters: 0.5, minAreaMeters: 0.04, leaveOut: ['source.highway == "steps"'], cutByStretch: false },
    numTransforms: 2
  });

  expect(consoleErrors).toEqual([]);
});


// Two streets of the test map, each a meter off what OSM has and running on 80 m past its east end
// (into nothing), so each is a line with a stretch already mapped and a stretch that's new.
const ROADS = {
  assetID: 'e2e_datasets',
  scopes: [{
    scope: '*',
    datasets: {
      e2e_roads: {
        label: 'E2E roads',
        color: '#00ffff',
        sourceUrl: '/test/e2e/data/roads.geojson',   // made absolute in the page
        idField: 'id',
        conflated: true,
        conflation: {
          rules: [{ source: { geometry: 'line' }, candidate: { geometry: 'line' }, formula: 'same(tags.highway, candidate.highway) && sameKind(tags, candidate)', sameDist: 3, sameAngle: 30 }]
        },
        dictionary: {
          transforms: [
            { order: 1, formula: '{"highway": source.highway}' },
            { order: 2, formula: '{"name": source.name}' }
          ]
        }
      }
    }
  }]
};

/** Adds a dataset's definition to the catalog, and turns it on. */
async function addDataset(page, dataset) {
  await page.evaluate(dataset => {
    const rapid = rapidContext.systems.rapid;
    for (const ds of Object.values(dataset.scopes[0].datasets)) {
      ds.sourceUrl = new URL(ds.sourceUrl, location.origin).href;
    }
    rapidContext.systems.config.merge(dataset);
    rapid.enableDatasets(Object.keys(dataset.scopes[0].datasets));
  }, dataset);
}

/** The pieces of the roads' lines that the Rapid layer draws, with their status. */
async function drawnPieces(page) {
  return page.evaluate(() => {
    const layer = rapidContext.systems.gfx.scene.layers.get('rapid');
    const { conflation, rapid } = rapidContext.systems;
    const ds = rapid.catalog.get('e2e_roads');
    return [...layer.features.values()]
      .filter(f => f.visible && f.data?.dataID?.startsWith('e2e_roads'))
      .map(f => ({ id: f.data.dataID, status: conflation.getResult(ds, f.data)?.status }))
      .sort((a, b) => a.id.localeCompare(b.id));
  });
}


/** Where the middle of a new piece's first stretch is, on the page. */
async function pieceMiddle(page, sourceID) {
  const loc = await page.evaluate(sourceID => {
    const { conflation, rapid, spatial } = rapidContext.systems;
    const run = conflation.getResult(rapid.catalog.get('e2e_roads'), spatial.getData(sourceID)).runs
      .find(run => run.status === 'unmatched');
    const [a, b] = run.coords;
    return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  }, sourceID);
  return locToPage(page, loc);
}


test('remembers the pieces that were accepted and ignored, after a reload', async ({ page, consoleErrors }) => {
  const ACCEPTED = 'e2e_roads.pieces:1@0-0.3406';
  const IGNORED = 'e2e_roads.pieces:2@0-0.2749';

  await startRapid(page, TEST_MAP);
  await waitForOsmData(page);
  await addDataset(page, ROADS);

  // Each street is mapped in OSM but for its east end, so only that piece of it is drawn, as new
  const NEW_PIECES = [{ id: ACCEPTED, status: 'unmatched' }, { id: IGNORED, status: 'unmatched' }];
  await expect.poll(() => drawnPieces(page)).toEqual(NEW_PIECES);
  await waitForIdle(page);

  // Accept the first, ignore the second
  const sidebar = page.locator('.sidebar');
  let point = await pieceMiddle(page, 'e2e_roads:1');
  await page.mouse.click(point.x, point.y);
  await expect.poll(() => page.evaluate(() => rapidContext.selectedIDs())).toEqual([ACCEPTED]);
  await sidebar.getByRole('button', { name: 'Add This Feature' }).click();
  await page.keyboard.press('Escape');
  await waitForIdle(page);

  point = await pieceMiddle(page, 'e2e_roads:2');
  await page.mouse.click(point.x, point.y);
  await expect.poll(() => page.evaluate(() => rapidContext.selectedIDs())).toEqual([IGNORED]);
  await sidebar.getByRole('button', { name: 'Ignore This Feature' }).click();

  await expect.poll(() => drawnPieces(page)).toEqual([]);
  await waitForIdle(page);   // the backup is written a second after the last edit

  // Reload. Before the session is restored, both pieces are new again
  await page.reload();
  await page.waitForFunction(() => globalThis.rapidContext?.systems?.editor?.started, null, { timeout: 60_000 });
  await addDataset(page, ROADS);
  await expect.poll(() => drawnPieces(page)).toEqual(NEW_PIECES);

  // Restoring it brings back what was accepted and ignored, and neither piece is drawn
  await page.locator('.modal').getByText('Restore', { exact: true }).click();
  await expect.poll(() => drawnPieces(page)).toEqual([]);

  const after = await page.evaluate(() => {
    const { editor, rapid } = rapidContext.systems;
    const ways = editor.intersects().filter(entity => entity.type === 'way' && entity.isNew());
    return {
      acceptIDs: [...rapid.acceptIDs],
      ignoreIDs: [...rapid.ignoreIDs],
      newWays: ways.map(way => way.tags.name)
    };
  });
  expect(after).toEqual({ acceptIDs: [ACCEPTED], ignoreIDs: [IGNORED], newWays: ['East Bennett Street'] });

  await waitForIdle(page);
  expect(consoleErrors).toEqual([]);
});


test('has data to set up a server\'s dataset with, while the map is somewhere else', async ({ page, consoleErrors }) => {
  await page.context().route(url => url.href.startsWith(SERVER_URL), answerForServer);
  await page.context().route('https://api.openstreetmap.org/api/0.6/map.json*', route => route.fulfill({ json: { version: '0.6', elements: [] } }));   // (the ocean)
  await startRapid(page, 'map=17/0.0000/0.0000');

  await page.locator('button.rapid-features').click();
  await page.locator('.row-custom-dataset').click();
  const screen = page.locator('.modal-add-dataset');
  await screen.locator('.field-url').fill(`${SERVER_URL}/8`);
  await screen.getByRole('button', { name: 'Next' }).click();

  const settings = page.locator('.modal-dataset-settings');
  await expect(settings.locator('.row-description textarea')).toHaveValue('Roads of the county');
  await expect(settings.locator('.row-thumbnailurl input')).toHaveValue(/data-roads\.png$/);
  await settings.getByText('Transform', { exact: true }).first().click();
  await expect(settings.locator('.sources-tree')).toContainText('NAME');

  // The map hasn't moved
  expect(await page.evaluate(() => rapidContext.viewport.centerLoc().map(n => Math.abs(Math.round(n))))).toEqual([0, 0]);
  await waitForIdle(page);
  expect(consoleErrors).toEqual([]);
});


test('adds layers of an ArcGIS server as a dataset, and loads them again after a reload', async ({ page, consoleErrors }) => {
  await page.context().route(url => url.href.startsWith(SERVER_URL), answerForServer);
  await startRapid(page, TEST_MAP);
  await waitForOsmData(page);

  await page.locator('button.rapid-features').click();
  await page.locator('.row-custom-dataset').click();
  const screen = page.locator('.modal-add-dataset');
  const next = screen.getByRole('button', { name: 'Next' });

  // The url names a layer, so that one starts out checked. Check another.
  await screen.locator('.field-url').fill(`${SERVER_URL}/8`);
  await expect(screen.getByRole('checkbox', { name: 'Streets' })).toBeChecked();
  await expect(screen.getByRole('checkbox')).toHaveCount(3);
  await screen.getByRole('checkbox', { name: 'Highways Lines', exact: true }).check();
  await expect(screen.locator('.row-name input')).toHaveValue('My Roads');
  await next.click();

  // Its settings open. The server's details can't be changed.
  const settings = page.locator('.modal-dataset-settings');
  await expect(settings).toBeVisible();
  await expect(settings.locator('.row-sourceurl input')).toHaveValue(SERVER_URL);
  await expect(settings.locator('.row-sourcelayers input')).toHaveValue('Highways, Streets');
  await expect(settings.locator('.row-idfield input')).toHaveValue('GlobalID');
  await expect(settings.locator('.row-sourcelayers input')).toBeDisabled();
  await settings.getByRole('button', { name: 'OK' }).click();

  // The features of both layers load, named by the ID field
  const loaded = () => page.evaluate(() => rapidContext.systems.spatial.getAllItems('user-My_Roads').map(d => d.dataID).sort());
  const expected = ['user-My_Roads:2-road-2', 'user-My_Roads:8-road-8'];
  await expect.poll(loaded).toEqual(expected);
  await waitForIdle(page);

  // It's still there after a reload, with the same IDs
  await page.reload();
  await waitForOsmData(page);
  await expect.poll(loaded).toEqual(expected);
  await waitForIdle(page);

  expect(consoleErrors).toEqual([]);
});


test('shows a small dataset however far the map is zoomed out', async ({ page, consoleErrors }) => {
  const URL = '/test/e2e/data/stations.geojson';   // 3 points, in 3 states
  const props = { sourceUrl: URL, conflated: false, idField: 'id', dictionary: { transforms: [{ order: 0, formula: 'source' }] } };
  const STATIONS = {
    assetID: 'e2e_stations',
    scopes: [{
      scope: '*',
      datasets: {
        e2e_counted: { ...props, label: 'Counted', extent: [[-90, 39], [-82, 44]], featureCount: 3 },
        e2e_uncounted: { ...props, label: 'Uncounted' }
      }
    }]
  };
  const drawn = () => page.evaluate(() => {
    const layer = rapidContext.systems.gfx.scene.layers.get('rapid');
    return [...layer.features.values()].filter(f => f.visible).map(f => f.data.dataID).sort();
  });
  const zoomTo = zoom => page.evaluate(zoom => {
    const map = rapidContext.systems.map;
    map.setMapParams([-85.632, 41.949], zoom, 0, 0);
  }, zoom);
  const COUNTED = ['e2e_counted:1', 'e2e_counted:2', 'e2e_counted:3'];
  const UNCOUNTED = ['e2e_uncounted:1', 'e2e_uncounted:2', 'e2e_uncounted:3'];

  await startRapid(page, 'map=6.00/41.9490/-85.6320');
  await addDataset(page, STATIONS);

  // One that's known to be small loads and shows; the other waits for the map to zoom in
  await expect.poll(drawn).toEqual(COUNTED);
  expect(await page.evaluate(() => rapidContext.systems.rapid.catalog.get('e2e_uncounted').loadState)).toBe('none');

  // Once it has loaded it's known to be small too, right where the map is (its points show from zoom 16 otherwise)
  await zoomTo(13);
  await expect.poll(drawn).toEqual(expect.arrayContaining(['e2e_counted:1', 'e2e_uncounted:1']));
  await zoomTo(6);
  await expect.poll(drawn).toEqual([...COUNTED, ...UNCOUNTED]);
  await waitForIdle(page);

  // A point can be selected from out there
  await page.evaluate(() => rapidContext.systems.rapid.disableDatasets('e2e_uncounted'));
  await expect.poll(drawn).toEqual(COUNTED);
  await waitForIdle(page);
  const point = await locToPage(page, [-82.999, 39.961]);
  await page.mouse.click(point.x, point.y);
  await expect.poll(() => page.evaluate(() => rapidContext.selectedIDs())).toEqual(['e2e_counted:2']);
  await page.keyboard.press('Escape');

  // With too many features, it's hidden out there
  await page.evaluate(() => {
    const { gfx, rapid } = rapidContext.systems;
    rapid.catalog.get('e2e_counted').featureCount = 20001;
    gfx.immediateRedraw('rapid');
  });
  await expect.poll(drawn).toEqual([]);

  await waitForIdle(page);
  expect(consoleErrors).toEqual([]);
});
