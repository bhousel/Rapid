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
