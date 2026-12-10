import { select } from 'd3-selection';
import { utilCDNPath } from './dependencies.ts';

import type { AssetSystem } from '../core/AssetSystem.ts';


/**
 * Loads the Pannellum panorama viewer's JS and CSS into the document head, once.
 * Streetside and Panoramax both use it, and either may ask first: if the files are already
 * in the head (loaded, or still loading), this waits for them rather than adding them again.
 * @param assets - The AssetSystem, which knows where the files are
 * @return Promise resolved when Pannellum is ready to use
 */
export function utilLoadPannellumAsync(assets: AssetSystem): Promise<void> {
  if ('pannellum' in globalThis) return Promise.resolve();

  // Tell the AssetSystem what to load..
  const latestPath = utilCDNPath('pannellum', 'build');
  const localPath = 'data/modules/pannellum';

  assets.registerAsset('pannellum_css', {
    latest: `${latestPath}/pannellum.min.css`,
    local:  `${localPath}/pannellum.css`  // note no .min
  });
  assets.registerAsset('pannellum_js', {
    latest: `${latestPath}/pannellum.min.js`,
    local:  `${localPath}/pannellum.js`  // note no .min
  });

  const $head = select('head');

  const css = new Promise<void>((resolve, reject) => {
    let link = $head.select('#rapideditor-pannellum-css').node() as HTMLLinkElement | null;
    if (link?.sheet) {
      resolve();   // already loaded
      return;
    }
    if (!link) {
      link = $head
        .append('link')
        .attr('id', 'rapideditor-pannellum-css')
        .attr('rel', 'stylesheet')
        .attr('crossorigin', 'anonymous')
        .attr('href', assets.getAssetURL('pannellum_css'))
        .node() as HTMLLinkElement;
    }
    link.addEventListener('load', () => resolve(), { once: true });
    link.addEventListener('error', reject, { once: true });
  });

  const js = new Promise<void>((resolve, reject) => {
    let script = $head.select('#rapideditor-pannellum-js').node() as HTMLScriptElement | null;
    if (!script) {
      script = $head
        .append('script')
        .attr('id', 'rapideditor-pannellum-js')
        .attr('crossorigin', 'anonymous')
        .attr('src', assets.getAssetURL('pannellum_js'))
        .node() as HTMLScriptElement;
    }
    script.addEventListener('load', () => resolve(), { once: true });
    script.addEventListener('error', reject, { once: true });
  });

  return Promise.all([css, js]).then(() => {});
}
