import { test, expect, startRapid, waitForIdle, TEST_MAP } from './fixtures.js';

async function expectActionGlyph(button, href) {
  await expect(button.locator('use')).toHaveAttribute('href', href);
  expect(await button.locator('svg').evaluate(svg => svg.getBBox().width)).toBeGreaterThan(0);
  const [outer, icon] = await Promise.all([button.boundingBox(), button.locator('svg').boundingBox()]);
  expect(Math.abs(outer.x + outer.width / 2 - icon.x - icon.width / 2)).toBeLessThan(1);
  expect(Math.abs(outer.y + outer.height / 2 - icon.y - icon.height / 2)).toBeLessThan(1);
}

test('hosted Fotoshi review and OCR controls retain their layout, actions and Undo', async ({ page, consoleErrors }) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.route('https://editors.fotoshi.com/rapid/overlay/**', route => route.fulfill({ json: { places: [] } }));
  await page.route('https://taginfo.openstreetmap.org/api/4/key/values?*', route => route.fulfill({ json: { data: [], total: 0 } }));
  await page.route('https://editors.fotoshi.com/rapid/ocr', route => route.fulfill({ json: { text: 'Monday-Friday 9am-5pm', cached: true } }));
  await startRapid(page, TEST_MAP);
  const identity = await page.evaluate(async () => {
    const context = rapidContext, editor = context.systems.editor;
    const node = new Rapid.OsmNode(context, { loc: [-85.6323, 41.9495], tags: { name: 'Live OSM fixture', amenity: 'cafe', 'fotoshi:photo': 'saved-photo', website: 'https://old.example' } });
    editor.perform(graph => graph.replace(node).commit());
    editor.commit({ stringID: 'fotoshi.attach_annotation' });
    const images = ['fixture-photo-a', 'fixture-photo-b'].map(oid => ({ oid, loc: node.loc, compass_angle: 90, display_url: 'https://cdn.fotoshi.com/images/' + oid + '-2560.jpeg' }));
    const overture_id = '12345678-1234-1234-1234-123456789abc';
    const place = { fid: 'fixture-feature', loc: node.loc, osm_type: 'n', osm_id: node.id.slice(1), name: 'Stale API fixture', images,
      overture_id, overture: { overture_id, mapping_version: 1, tags: { website: 'https://example.org' }, address_text: ['Fixture address'] },
      tags_suggested: [{ key: 'outdoor_seating', value: 'yes', mapping_version: 'fpi_osm_attributes_v2', evidence: [{ photo_id: images[0].oid, text: 'Outdoor tables' }] }] };
    await context.services.fotoshi.startAsync();
    context.services.fotoshi.cachePlace(place, true);
    context.systems.gfx.scene.enableLayers('fotoshi');
    context.systems.photos.selectPhoto('fotoshi', images[0].oid);
    return node.id;
  });
  const viewer = page.locator('.fotoshi-wrapper');
  await expect(viewer).toBeVisible();
  await expect(viewer.locator('.fotoshi-title')).toHaveText('Live OSM fixture');
  const beforeIds = await viewer.boundingBox();
  await viewer.locator('.fotoshi-reference-ids summary').click();
  await expect(viewer.locator('.fotoshi-reference-id-panel')).toBeVisible();
  const idsPanel = await viewer.locator('.fotoshi-reference-id-panel').boundingBox();
  expect(idsPanel.x).toBeGreaterThanOrEqual(beforeIds.x);
  expect(idsPanel.x + idsPanel.width).toBeLessThanOrEqual(beforeIds.x + beforeIds.width);
  await viewer.getByRole('button', { name: /^copy: Photo ID$/i }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('fixture-photo-a');
  await viewer.getByRole('button', { name: /^copy: Place ID$/i }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('fixture-feature');
  expect(Math.abs((await viewer.boundingBox()).height - beforeIds.height)).toBeLessThanOrEqual(1);
  await viewer.locator('.fotoshi-reference-ids summary').click();
  await expect(viewer.locator('.fotoshi-stage')).toHaveCSS('background-color', 'rgb(0, 0, 0)');
  await page.evaluate(() => {
    const context = rapidContext, editor = context.systems.editor;
    const nodes = [[-85.632,41.949],[-85.6318,41.949],[-85.6318,41.9492],[-85.632,41.9492]].map(loc => new Rapid.OsmNode(context, {loc}));
    const building = new Rapid.OsmWay(context, { nodes: [...nodes.map(node => node.id), nodes[0].id], tags: { building: 'yes' } });
    editor.perform(graph => {
      for (const node of nodes) graph = graph.replace(node);
      return graph.replace(building).commit();
    });
    editor.commit({stringID: 'fotoshi.attach_annotation'});
    context.enter('select', {selection: [building.id]});
  });
  await expect(viewer).toBeVisible();
  await expect(viewer.locator('.fotoshi-title')).toHaveText('Live OSM fixture');
  expect(await page.evaluate(() => rapidContext.systems.photos.currPhotoID)).toBe('fixture-photo-a');
  await waitForIdle(page);
  expect(await page.evaluate(() => {
    const features = rapidContext.systems.gfx.scene.layers.get('fotoshi').features;
    return ['fixture-photo-a', 'fixture-photo-b'].map(id => features.get('fotoshi-photo-' + id)?.style?.viewfield?.color);
  })).toEqual([0x57f21e, 0xffd400]);
  const photoCopy = viewer.locator('.fotoshi-photo-reference-copy button');
  await expectActionGlyph(photoCopy, '#rapid-operation-copy');
  await photoCopy.click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('fixture-photo-a');
  await expect(photoCopy).toHaveAttribute('data-state', 'copy');
  const height = (await viewer.boundingBox()).height;
  const suggestions = viewer.locator('.fotoshi-tag-panel[data-source=suggestions]');
  await suggestions.locator('.fotoshi-tag-panel-open').click();
  expect(Math.abs((await viewer.boundingBox()).height - height)).toBeLessThanOrEqual(1);
  await expect(suggestions.locator('.fotoshi-tag-guidance')).toContainText(/experimental/i);
  await expectActionGlyph(suggestions.locator('.fotoshi-tag-action'), '#rapid-icon-plus');
  await suggestions.locator('.fotoshi-tag-action[data-state=add]').click();
  await expect(suggestions.locator('.fotoshi-tag-action')).toHaveAttribute('data-state', 'applied');
  await expectActionGlyph(suggestions.locator('.fotoshi-tag-action'), '#rapid-icon-apply');
  expect(await page.evaluate(id => rapidContext.systems.editor.staging.graph.entity(id).tags.outdoor_seating, identity)).toBe('yes');
  await page.evaluate(() => rapidContext.systems.editor.undo());
  await expect(suggestions.locator('.fotoshi-tag-action')).toHaveAttribute('data-state', 'add');
  await suggestions.locator('.fotoshi-tag-panel-back').click();
  const overture = viewer.locator('.fotoshi-tag-panel[data-source=overture]');
  await overture.locator('.fotoshi-tag-panel-open').click();
  expect(Math.abs((await viewer.boundingBox()).height - height)).toBeLessThanOrEqual(1);
  const website = overture.locator('.fotoshi-tag-card').filter({ hasText: 'Website' }).locator('.fotoshi-tag-action');
  await expectActionGlyph(website, '#fas-right-left');
  await website.click();
  await expectActionGlyph(website, '#rapid-icon-apply');
  expect(await page.evaluate(() => [...rapidContext.systems.editor.sourcesUsed().data])).toContain('Overture');
  await page.evaluate(() => rapidContext.systems.editor.undo());
  const gers = overture.locator('.fotoshi-tag-card').filter({ hasText: 'GERS ID' }).locator('.fotoshi-tag-action');
  await expectActionGlyph(gers, '#rapid-icon-plus');
  await gers.click();
  await expectActionGlyph(gers, '#rapid-icon-apply');
  await page.evaluate(() => rapidContext.systems.editor.undo());
  const address = overture.locator('.fotoshi-tag-action[data-state=copy]');
  await expectActionGlyph(address, '#rapid-operation-copy');
  await address.click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('Fixture address');
  await expect(address).toHaveAttribute('data-state', 'copy');
  await overture.locator('.fotoshi-tag-panel-back').click();
  await viewer.locator('.fotoshi-ocr-toggle').click();
  await viewer.getByRole('button', { name: 'Read whole photo', exact: true }).click();
  const text = viewer.locator('.fotoshi-ocr-text');
  await expect(text).toHaveValue('Monday-Friday 9am-5pm');
  await viewer.getByRole('button', { name: 'Format Opening Hours', exact: true }).click();
  await expect(text).toHaveValue('Mo-Fr 09:00-17:00');
  await viewer.locator('.fotoshi-ocr-undo').click();
  await expect(text).toHaveValue('Monday-Friday 9am-5pm');
  for (const selector of ['.fotoshi-ocr-icon-action:not(.fotoshi-ocr-undo) svg', '.fotoshi-ocr-undo svg']) {
    expect(await viewer.locator(selector).evaluate(svg => svg.getBBox().width)).toBeGreaterThan(0);
  }
  await viewer.locator('.fotoshi-ocr-dismiss').click();
  await viewer.locator('.fotoshi-expand').click();
  const expanded = await viewer.boundingBox();
  expect(expanded.y).toBeGreaterThanOrEqual(80);
  expect(expanded.y + expanded.height).toBeLessThanOrEqual(page.viewportSize().height - 20);
  await viewer.locator('.fotoshi-minimize').click();
  expect(Math.abs((await viewer.boundingBox()).height - height)).toBeLessThanOrEqual(1);
  await viewer.locator('.fotoshi-close').click();
  await expect(viewer).toBeHidden();
  await page.evaluate(() => rapidContext.behaviors.hover.emit('hoverchange', {target: {layerID: 'fotoshi', data: {id: 'fixture-photo-a'}}}));
  await waitForIdle(page);
  await expect(viewer).toBeHidden();
  expect(await page.evaluate(() => {
    const context = rapidContext;
    return { photo: context.systems.photos.currPhotoID,
      marker: context.systems.gfx.scene.layers.get('fotoshi').features.get('fotoshi-photo-fixture-photo-a')?.style?.marker?.image };
  })).toEqual({photo: null, marker: 'rapid-fotoshi-camera'});
  await page.evaluate(() => rapidContext.systems.photos.selectPhoto('fotoshi', 'fixture-photo-a'));
  await expect(viewer).toBeVisible();
  await page.evaluate(() => {
    const context = rapidContext, service = context.services.mapillary;
    service.startAsync = async () => {};
    service.selectImageAsync = async () => ({ id: 'mapillary-fixture', loc: [-85.6323, 41.9495] });
    service._viewer = { resize() {} };
    context.container().select('.photoviewer .middle-middle').append('div').attr('class', 'photo-wrapper mly-wrapper hide');
    context.systems.gfx.scene.enableLayers('mapillary');
    context.systems.photos.selectPhoto('mapillary', 'mapillary-fixture');
  });
  await expect(page.locator('.mly-wrapper')).toBeVisible();
  await expect(page.locator('.photoviewer')).not.toHaveClass(/fotoshi-card/);
  await expect(viewer).toBeHidden();
  await page.evaluate(() => rapidContext.services.fotoshi.showViewer());
  await expect(viewer).toBeHidden();
  await waitForIdle(page);
  expect(consoleErrors).toEqual([]);
});

test('new-place creation and linking use native Undo and respect scope visibility', async ({ page, consoleErrors }) => {
  await page.route('https://editors.fotoshi.com/rapid/overlay/**', route => route.fulfill({ json: { places: [] } }));
  await page.route('https://taginfo.openstreetmap.org/api/4/key/values?*', route => route.fulfill({ json: { data: [], total: 0 } }));
  await startRapid(page, TEST_MAP);
  await page.evaluate(async () => {
    const context = rapidContext, service = context.services.fotoshi;
    await service.startAsync();
    service.cachePlace({ fid: 'new-fixture', loc: [-85.6323, 41.9495], name: 'New fixture',
      tags: { primary: { amenity: 'bench' } },
      images: [{ oid: 'new-photo', loc: [-85.63231, 41.94951], display_url: 'https://cdn.fotoshi.com/images/fixture-photo-a-2560.jpeg' }] }, true);
    context.systems.gfx.scene.enableLayers('fotoshi');
    context.systems.photos.selectPhoto('fotoshi', 'new-photo');
  });
  const viewer = page.locator('.fotoshi-wrapper');
  await expect(viewer).toBeVisible();
  await viewer.getByRole('button', { name: 'Add to OSM', exact: true }).click();
  const created = await page.evaluate(() => {
    const service = rapidContext.services.fotoshi, editor = rapidContext.systems.editor;
    const place = service.getPlace('new-fixture');
    const entity = editor.staging.graph.entity(place.osm_type + place.osm_id);
    return { id: entity.id, tags: entity.tags };
  });
  expect(created.tags.fotoshi).toBe('new-photo');
  expect(created.tags.amenity).toBe('bench');
  expect(created.tags['ref:fotoshi']).toBeUndefined();
  await page.evaluate(() => rapidContext.systems.editor.undo());
  await expect(viewer.getByRole('button', { name: 'Add to OSM', exact: true })).toBeVisible();
  await page.evaluate(() => rapidContext.systems.gfx.scene.disableLayers('fotoshi-new'));
  await expect(viewer).toBeHidden();
  await page.evaluate(() => {
    rapidContext.systems.gfx.scene.enableLayers('fotoshi-new');
    rapidContext.systems.photos.selectPhoto('fotoshi', 'new-photo');
  });
  await expect(viewer).toBeVisible();
  await viewer.getByRole('button', { name: 'Link to existing', exact: true }).click();
  const targetID = await page.evaluate(() => {
    const context = rapidContext, editor = context.systems.editor;
    const node = new Rapid.OsmNode(context, { loc: [-85.6318, 41.9495], tags: { amenity: 'bench' } });
    editor.perform(graph => graph.replace(node).commit());
    editor.commit({ stringID: 'fotoshi.attach_annotation' });
    context.enter('select', { selection: [node.id] });
    return node.id;
  });
  await expect.poll(() => page.evaluate(id => rapidContext.systems.editor.staging.graph.entity(id).tags.fotoshi, targetID)).toBe('new-photo');
  await expect(viewer.locator('.fotoshi-photo-reference-warning')).toHaveCount(0);
  await expect(viewer.getByRole('button', { name: 'Photo ID added', exact: true })).toBeDisabled();
  await page.evaluate(() => rapidContext.systems.editor.undo());
  expect(await page.evaluate(id => rapidContext.systems.editor.staging.graph.entity(id).tags.fotoshi, targetID)).toBeUndefined();
  await waitForIdle(page);
  expect(consoleErrors).toEqual([]);
});
