import { expect, startRapid, test } from './fixtures.js';


test('each pane on the right opens and closes with its key, one at a time', async ({ page, consoleErrors }) => {
  await startRapid(page);

  const $shown = page.locator('.map-pane.shown');
  const panes = [['b', 'Background'], ['l', 'Layers'], ['f', 'Filters'], ['i', 'Issues'], ['p', 'Preferences'], ['h', 'Help']];
  await expect(page.locator('.map-pane-control')).toHaveCount(panes.length);

  for (const [key, title] of panes) {
    await page.keyboard.press(key);
    await expect($shown.locator('.pane-heading h2')).toHaveText([title]);
  }
  await page.keyboard.press('h');
  await expect($shown).toHaveCount(0);

  // The filters are in a pane of their own, not in with the layers
  await expect(page.locator('.filters-pane .layer-feature-list li')).toHaveCount(16);
  await expect(page.locator('.layers-pane .layer-feature-list')).toHaveCount(0);
  expect(consoleErrors).toEqual([]);
});
