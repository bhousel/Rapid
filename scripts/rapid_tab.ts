import type { Page } from '@playwright/test';

//
// Finds the tab that the scripts drive (`bun run cdp`, `measure`, `accept-chain`): Rapid as this
// computer's server serves it (`bun run start`, http://127.0.0.1:8080), the dev build first.
//
// The debug Chrome can have other Rapids open too, such as a deployed one, and a script that took
// the first tab with `index.html` in its url changed the developer's datasets there (Dec 18).
// A device that's driven from here (`RAPID_CDP_URL`) loads the page from its own 127.0.0.1:8080,
// forwarded to this computer, so the same origin finds it there.
//

/** The origins that `scripts/server.ts` is reached at */
const LOCAL_ORIGINS = new Set<string>(['http://127.0.0.1:8080', 'http://localhost:8080']);


/**
 * Returns the path of a tab's page, if it's served from this computer's server.
 * @param page - The tab
 * @return The path (e.g. `/dist/index-dev.html`), or `undefined` for any other page
 */
function localPath(page: Page): string | undefined {
  try {
    const url = new URL(page.url());
    return LOCAL_ORIGINS.has(url.origin) ? url.pathname : undefined;
  } catch {
    return undefined;   // (a url that doesn't parse isn't ours)
  }
}


/**
 * Returns the tab with Rapid from this computer's server: the dev build (`index-dev.html`) if one
 * is open, otherwise `index.html`.
 * @param pages - The browser's open tabs
 * @return The tab, or `undefined` if none has it
 */
export function findRapidTab(pages: Page[]): Page | undefined {
  return pages.find(page => localPath(page)?.endsWith('/index-dev.html'))
    ?? pages.find(page => localPath(page)?.endsWith('/index.html'));
}


/**
 * Says that no tab has Rapid from this computer's server, and which tabs with another Rapid were
 * left alone.
 * @param pages - The browser's open tabs
 * @return The message
 */
export function noRapidTabMessage(pages: Page[]): string {
  const others = pages.map(page => page.url()).filter(url => /\/index(-dev)?\.html/.test(url));
  const lines = ['No tab with Rapid from http://127.0.0.1:8080. Open http://127.0.0.1:8080/dist/index-dev.html, or start Chrome with `bun run start:chrome`.'];
  if (others.length) {
    lines.push(`Left alone: ${others.join(', ')}`);
  }
  return lines.join('\n');
}
