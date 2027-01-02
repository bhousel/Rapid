import { test, expect, osmSceneState, startRapid, waitForIdle, waitForOsmData, TEST_MAP } from './fixtures.js';

// This one file changes presets, styles and variables. Without presets for buildings, `building`
// doesn't say that a closed way is an area, so they're drawn as lines.
const CONFIG = 'config=http://127.0.0.1:8080/test/e2e/data/config.json';


/** What the schema and the styles say, and how the map looks */
async function readState(page) {
  await waitForOsmData(page);
  await waitForIdle(page);
  const scene = await osmSceneState(page);
  const rest = await page.evaluate(() => {
    const { editor, gfx, schema } = rapidContext.systems;
    const graph = editor.staging.graph;
    const styles = {};
    for (const feature of gfx.scene.layers.get('osm').features.values()) {
      if (feature.visible) styles[feature.id] = feature.style;
    }
    const buildings = editor.intersects(graph).filter(entity => entity.type === 'way' && entity.tags.building);
    return {
      street: schema.matchTags({ highway: 'residential' }, 'line').props.name,
      buildings: Object.fromEntries(buildings.map(way => [way.id, way.geometry(graph)])),
      nsi: rapidContext.services.nsi.status,
      hasBrands: schema.getScope('osm').presets.size > 20_000,
      styles: styles
    };
  });
  return { scene, ...rest };
}

/** Changes the url hash, as someone who edits the link does */
async function setLink(page, param) {
  await page.evaluate(param => {
    const params = new URLSearchParams(location.hash.slice(1));
    params.delete('config');
    if (/background=/.test(param)) params.delete('background');
    location.hash = `#${params}${param ? `&${param}` : ''}`;
  }, param);
}

const waitForStreet = (page, name) => page.waitForFunction(name => {
  return rapidContext.systems.schema.matchTags({ highway: 'residential' }, 'line').props.name === name;
}, name);


test('a config file in the link changes the presets and styles, at startup or later', async ({ page, consoleErrors }) => {
  test.slow();
  await startRapid(page, TEST_MAP);
  await page.waitForFunction(() => rapidContext.services.nsi.status === 'ok');
  const before = await readState(page);
  expect(new Set(Object.values(before.buildings))).toEqual(new Set(['area']));
  expect(before.hasBrands).toBe(true);

  // Change the link while Rapid runs
  await setLink(page, CONFIG);
  await waitForStreet(page, 'E2E Street');
  const changed = await readState(page);
  expect(Object.values(changed.buildings)).toContain('line');   // (one that's also a shop is still an area)
  expect(changed.hasBrands).toBe(true);
  expect(Object.values(changed.styles).some(style => style.stroke?.color === 0x123456)).toBe(true);
  expect(changed.scene).not.toEqual(before.scene);

  // Start with that link: everything looks the same
  await page.reload();
  await page.waitForFunction(() => globalThis.rapidContext?.services?.nsi?.status === 'ok');
  const started = await readState(page);
  expect(started).toEqual(changed);

  // Take it out again
  await setLink(page, '');
  await waitForStreet(page, before.street);
  expect(await readState(page)).toEqual(before);
  expect(consoleErrors).toEqual([]);
});


test('a config file in the link adds imagery that the link can show', async ({ page, consoleErrors }) => {
  const tiles = { first: 0, second: 0 };
  page.on('request', request => {
    const which = request.url().match(/example\.com\/tiles\/(\w+)\//)?.[1];
    if (which) tiles[which]++;
  });
  const shown = () => page.evaluate(() => rapidContext.systems.imagery.baseLayerSource().id);
  const saved = () => page.evaluate(() => rapidContext.systems.settings.get('imagery.lastUsed') ?? null);

  // Change the link while Rapid runs: the imagery isn't there until the file is
  await startRapid(page, TEST_MAP);
  expect(await shown()).toBe('none');
  await setLink(page, `background=E2E_Aerial&${CONFIG}`);
  await expect.poll(shown).toBe('E2E_Aerial');
  await expect.poll(() => tiles.first).toBeGreaterThan(0);

  // Start with that link
  tiles.first = 0;
  await waitForIdle(page);   // (a request that the reload cancels counts as an error)
  await page.reload();
  await page.waitForFunction(() => globalThis.rapidContext?.systems?.imagery?.baseLayerSource()?.id === 'E2E_Aerial');
  await expect.poll(() => tiles.first).toBeGreaterThan(0);

  // An app has imagery with the same ID. The link's counts over it, until it's taken out: then the app's tiles are drawn.
  await page.evaluate(() => {
    const config = rapidContext.systems.config;
    const props = config.items('osm', 'imagery').get('e2e_aerial').props;
    config.merge({
      assetID: 'e2e_app',
      scopes: [{ scope: 'osm', imagery: { E2E_Aerial: { ...props, template: props.template.replace('first', 'second') } } }]
    });
  });
  await waitForIdle(page);
  expect(tiles.second).toBe(0);
  await setLink(page, '');
  await expect.poll(() => tiles.second).toBeGreaterThan(0);
  expect(await shown()).toBe('E2E_Aerial');
  expect(await saved()).toBe(null);
  expect(consoleErrors).toEqual([]);
});


test('a config file in the link adds a dataset that the link can show', async ({ page, consoleErrors }) => {
  // The features of the dataset that are drawn on the map, by their data IDs
  const drawn = () => page.evaluate(() => {
    const layer = rapidContext.systems.gfx.scene.layers.get('rapid');
    return [...layer.features.values()].filter(f => f.visible).map(f => f.data?.dataID).sort();
  });
  const saved = () => page.evaluate(() => rapidContext.systems.settings.get('rapid.enabledDatasetIDs') ?? null);

  // Change the link while Rapid runs: the dataset isn't there until the file is
  await startRapid(page, TEST_MAP);
  await setLink(page, `dataset_ids=e2e_city&${CONFIG}`);
  await expect.poll(drawn).toEqual(['e2e_city:1']);
  const tags = () => page.evaluate(() => {
    const { rapid, spatial } = rapidContext.systems;
    return rapid.catalog.get('e2e_city').dictionary.applyTransforms(spatial.getData('e2e_city:1').properties);
  });
  expect(await tags()).toEqual({ highway: 'footway', footway: 'sidewalk' });

  // Start with that link
  await waitForIdle(page);   // (a request that the reload cancels counts as an error)
  await page.reload();
  await page.waitForFunction(() => globalThis.rapidContext?.systems?.rapid?.started);
  await expect.poll(drawn).toEqual(['e2e_city:1']);

  // An app has a dataset with the same ID. The link's counts over it, until it's taken out: then the
  // app's data is drawn, and none of the link's.
  await page.evaluate(() => {
    rapidContext.systems.config.merge({
      assetID: 'e2e_app',
      scopes: [{ scope: '*', datasets: { e2e_city: { label: 'E2E App', sourceUrl: '/test/e2e/data/roads.geojson', idField: 'id' } } }]
    });
  });
  await waitForIdle(page);
  expect(await drawn()).toEqual(['e2e_city:1']);
  await setLink(page, '');
  await expect.poll(drawn).toEqual(['e2e_city:1', 'e2e_city:2']);
  expect(await page.evaluate(() => rapidContext.systems.spatial.getData('e2e_city:1').properties.highway)).not.toBe('footway');

  // And without the app's there's nothing
  await page.evaluate(() => rapidContext.systems.config.remove('e2e_app'));
  await expect.poll(drawn).toEqual([]);
  expect(await saved()).toBe(null);
  expect(consoleErrors).toEqual([]);
});


test('a config file can turn its dataset on, until the user turns it off', async ({ page, consoleErrors }) => {
  await page.context().route(/data\/config\.json/, async route => {
    const response = await route.fetch();
    const config = await response.json();
    config.scopes[0].datasets.e2e_city.enabled = true;
    await route.fulfill({ json: config });
  });
  const drawn = () => page.evaluate(() => {
    const layer = rapidContext.systems.gfx.scene.layers.get('rapid');
    return [...layer.features.values()].filter(f => f.visible).map(f => f.data?.dataID);
  });

  // The link doesn't name the dataset
  await startRapid(page, `${TEST_MAP}&${CONFIG}`);
  await expect.poll(drawn).toEqual(['e2e_city:1']);

  // Turn it off on the Rapid menu
  await page.locator('button.rapid-features').click();
  const row = page.locator('.rapid-row-dataset', { hasText: 'E2E City Paths' });
  await row.locator('.rapid-dataset-visible').click();
  await expect.poll(drawn).toEqual([]);

  // After a reload it's still on the menu, and off
  await waitForIdle(page);   // (a request that the reload cancels counts as an error)
  await page.reload();
  await page.waitForFunction(() => globalThis.rapidContext?.systems?.rapid?.started);
  await page.keyboard.press('Escape');
  const state = await page.evaluate(() => {
    const { addedDatasetIDs, enabledDatasetIDs } = rapidContext.systems.rapid;
    return { added: [...addedDatasetIDs], enabled: [...enabledDatasetIDs] };
  });
  expect(state.added).toContain('e2e_city');
  expect(state.enabled).toEqual([]);
  expect(consoleErrors).toEqual([]);
});


test('says on screen that a config file in the link can\'t be used', async ({ page, consoleErrors }) => {
  const MISSING = 'http://127.0.0.1:8080/test/e2e/data/e2e_missing.json';
  const INVALID = 'http://127.0.0.1:8080/test/e2e/data/paths.geojson';   // not a config file
  const message = page.locator('.api-status-message', { hasText: /Part of this link/ });

  // At startup. The good file is still used, and the message is there after the welcome screen.
  await startRapid(page, `${TEST_MAP}&${CONFIG},${MISSING},${INVALID}`);
  await waitForStreet(page, 'E2E Street');
  await expect(message).toBeVisible();
  await expect(message).toContainText(`${MISSING}, ${INVALID}`);
  await expect(message).not.toContainText('config.json');

  // It's gone when the link's files are all good
  await setLink(page, CONFIG);
  await expect(message).toBeHidden();

  // Change the link while Rapid runs, then dismiss the message
  await setLink(page, `config=${MISSING}`);
  await expect(message).toContainText(MISSING);
  await message.getByText('Dismiss').click();
  await expect(message).toBeHidden();
  expect(consoleErrors.filter(text => !/404/.test(text))).toEqual([]);
});
