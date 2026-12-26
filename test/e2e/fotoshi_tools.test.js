import { test, expect, startRapid, TEST_MAP } from './fixtures.js';

test('Fotoshi keeps the photo visible during OCR and preserves native multiselection', async ({ page }) => {
  const photoURL = 'https://cdn.fotoshi.com/images/fixture-640.jpeg';
  await page.route('https://cdn.fotoshi.com/images/fixture-*.jpeg', route => route.fulfill({
    contentType: 'image/svg+xml',
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="180"><rect width="300" height="180" fill="white"/></svg>'
  }));
  await page.route('https://editors.fotoshi.com/rapid/ocr', route =>
    route.fulfill({ json: { text: 'Monday-Friday 9am-5pm' } }));
  await startRapid(page, TEST_MAP);
  const selected = await page.evaluate(async photoURL => {
    const context = rapidContext, editor = context.systems.editor;
    const nodes = [0, 0.0001].map(offset => new Rapid.OsmNode(context, {
      loc: [-85.6323 + offset, 41.9495], tags: { amenity: 'cafe' }
    }));
    editor.perform(graph => nodes.reduce((result, node) => result.replace(node), graph).commit());
    editor.commit({ stringID: 'operations.add.annotation.point' });
    const ids = nodes.map(node => node.id);
    context.enter('select', { selection: ids });
    const [node] = nodes;
    const place = {
      fid: 'fixture-feature', loc: node.loc, osm_type: 'n', osm_id: node.id.slice(1),
      images: [{ oid: 'fixture-photo', display_url: photoURL }],
      tags_suggested: [{ key: 'outdoor_seating', value: 'yes', label: 'Possible outdoor seating', mapping_version: 'fpi_osm_attributes_v2',
        evidence: [{ photo_id: 'fixture-photo', text: 'Outdoor tables' }] }]
    };
    await context.services.fotoshi.startAsync();
    context.services.fotoshi.cachePlace(place, true);
    context.systems.gfx.scene.enableLayers('fotoshi');
    context.systems.photos.selectPhoto('fotoshi', 'fixture-photo');
    return ids;
  }, photoURL);
  const viewer = page.locator('.fotoshi-wrapper');
  await expect(viewer).toBeVisible();
  const legend = viewer.locator('.fotoshi-legend');
  const info = viewer.locator('.fotoshi-legend-info');
  await expect(page.locator('.fotoshi-legend-info + .fotoshi-report')).toHaveCount(1);
  await expect(legend).toBeHidden();
  const legendClosedHeight = (await viewer.boundingBox()).height;
  await info.click();
  expect((await viewer.boundingBox()).height).toBe(legendClosedHeight);
  await expect(legend.locator('.fotoshi-legend-row')).toHaveCount(4);
  await expect(legend).toBeVisible();
  await info.click();
  await expect(legend).toBeHidden();
  expect(await page.evaluate(() => rapidContext.selectedIDs())).toEqual(selected);
  await expect(viewer.locator('.fotoshi-id-button:visible')).toHaveCount(0);
  const suggestions = viewer.locator('.fotoshi-tag-panel-open');
  expect((await viewer.locator('.fotoshi-report').boundingBox()).x).toBeLessThan((await suggestions.boundingBox()).x);
  await suggestions.click();
  await expect(viewer.locator('.fotoshi-tag-label')).toHaveText('Outdoor seating');
  await expect(viewer.locator('.fotoshi-tag-guidance')).toHaveText('Experimental suggestions. Use photo evidence to update tags.');
  await expect(viewer.locator('.fotoshi-tag-card .fotoshi-tag-action:visible')).toHaveCount(0);
  await expect(viewer.locator('.fotoshi-tag-evidence-toggle')).toBeVisible();
  await viewer.locator('.fotoshi-tag-panel-back').click();
  await page.waitForFunction(() => document.querySelector('.fotoshi-image')?.naturalWidth > 0);
  const initialHeight = (await viewer.boundingBox()).height;
  await viewer.locator('.fotoshi-ocr-toggle').click();
  await viewer.locator('.fotoshi-ocr-hint button').click();
  const panel = viewer.locator('.fotoshi-ocr-panel');
  await expect(panel.locator('textarea')).toHaveValue('Monday-Friday 9am-5pm');
  await panel.getByRole('button', { name: 'Change letter case' }).click();
  await expect(panel.locator('textarea')).toHaveValue('MONDAY-FRIDAY 9AM-5PM');
  await panel.locator('.fotoshi-ocr-undo').click();
  await expect(panel.locator('textarea')).toHaveValue('Monday-Friday 9am-5pm');
  expect((await viewer.boundingBox()).height).toBeLessThanOrEqual(initialHeight + 1);
  await expect(panel.locator('.fotoshi-ocr-header strong')).toHaveText('Text from photo: check before using.');
  await panel.locator('.fotoshi-ocr-retry').click();
  await expect(panel).toBeVisible();
  const crop = await viewer.locator('.fotoshi-ocr-layer').boundingBox();
  const centerX = crop.x + crop.width / 2;
  const centerY = crop.y + crop.height / 2;
  const rescanned = page.waitForRequest('https://editors.fotoshi.com/rapid/ocr');
  await page.mouse.move(centerX - 12, centerY - 12);
  await page.mouse.down();
  await page.mouse.move(centerX + 12, centerY + 12);
  await page.mouse.up();
  expect((await rescanned).postDataJSON().box).not.toEqual([0, 0, 1, 1]);
  await expect(panel.locator('textarea')).toHaveValue('Monday-Friday 9am-5pm');
  const stage = await viewer.locator('.fotoshi-stage').boundingBox();
  expect((await panel.boundingBox()).y).toBeGreaterThanOrEqual(stage.y + stage.height - 1);
  await panel.locator('.fotoshi-ocr-format').click();
  await expect(panel.locator('textarea')).toHaveValue('Mo-Fr 09:00-17:00');
  await panel.locator('.fotoshi-ocr-undo').click();
  await expect(panel.locator('textarea')).toHaveValue('Monday-Friday 9am-5pm');
  const text = panel.locator('textarea');
  const close = panel.locator('.fotoshi-ocr-dismiss');
  const closeBox = await close.boundingBox();
  expect(closeBox.height).toBe(24);
  expect((await text.boundingBox()).y - closeBox.y - closeBox.height).toBeGreaterThanOrEqual(6);
  const uncertainHours = '2ª a 6ª das 9h às 18h, exceto feriados';
  await text.fill(uncertainHours);
  const beforeFailure = await text.boundingBox();
  await panel.locator('.fotoshi-ocr-format').click();
  await expect(text).toHaveValue(uncertainHours);
  await expect(panel.getByRole('status')).toHaveText('Could not format opening hours.');
  expect(await text.boundingBox()).toEqual(beforeFailure);
  expect((await panel.boundingBox()).height).toBeLessThanOrEqual(165);
  await text.fill('2ª a 6ª das 9h às 18h');
  await panel.locator('.fotoshi-ocr-format').click();
  await expect(text).toHaveValue('Mo-Fr 09:00-18:00');
  await panel.locator('.fotoshi-ocr-dismiss').click();
  await expect(panel).toBeHidden();
  expect(await page.evaluate(() => rapidContext.selectedIDs())).toEqual(selected);

  // Use the native click handler with an unmatched marker as its hit target.
  await page.evaluate(photoURL => {
    const context = rapidContext;
    const candidate = {
      fid: 'fixture-unmatched', loc: [-85.632, 41.9495],
      images: [{ oid: 'fixture-unmatched-photo', display_url: photoURL }]
    };
    context.services.fotoshi.cachePlace(candidate, true);
    const marker = new Rapid.MarkerData(context, {
      id: candidate.fid, serviceID: 'fotoshi', spatialID: 'fotoshi-places',
      loc: candidate.loc, source: candidate
    });
    const behavior = context.behaviors.select;
    behavior.lastClick = { target: { layerID: 'fotoshi', data: marker } };
    behavior._doSelect();
  }, photoURL);
  await expect(viewer.locator('.fotoshi-report')).toHaveAttribute('href', /fixture-unmatched-photo/);
  expect(await page.evaluate(() => rapidContext.selectedIDs())).toEqual(selected);
});
