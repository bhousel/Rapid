import './polyfills.ts';

// Capture the script URL at eval time (document.currentScript is only
// available synchronously during script execution, not later in callbacks).
const _scriptURL = globalThis.document?.currentScript?.src ?? null;

import * as RAPID from './index.js';
globalThis.Rapid = { ...RAPID };
globalThis.Rapid.isDebug = true;
globalThis.Rapid.scriptURL = _scriptURL;

// Include rapid-sdk as a single `sdk` namespace.
// (This works because we know there are no name conflicts)
import * as SDKMATH from '@rapid-sdk/math';
import * as SDKUTIL from '@rapid-sdk/util';
globalThis.Rapid.sdk = { ...SDKMATH, ...SDKUTIL };

import * as d3 from 'd3';
globalThis.d3 = d3;

import * as PIXI from 'pixi.js';
globalThis.PIXI = PIXI;

// Spector is loaded the first time `UiSpector` is shown, not at startup: loading it builds a GLSL
// parser, which took 1 s of every startup of the dev build (Dec 2026). Then it's `globalThis.SPECTOR`.
// (esbuild bundles it, but only runs it when the `import()` does.)
globalThis.Rapid.loadSpectorAsync = () => import('spectorjs')
  .then(SPECTOR => globalThis.SPECTOR = SPECTOR);
