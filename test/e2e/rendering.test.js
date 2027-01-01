import { test, expect, locToPage, osmSceneState, startRapid, waitForIdle, waitForOsmData, TEST_MAP } from './fixtures.js';


// Frame stats read Pixi's internals (its instruction lists and GPU contexts), which can change in any
// Pixi release. These tests check that they still look the way `modules/pixi/lib/RenderStats.ts` expects.
// They don't check how much a frame costs: there are no budgets yet (see `design/graphics-system.md`).

test('records what each frame drew, from Rapid\'s layers and Pixi\'s instructions', async ({ page, consoleErrors }) => {
  await startRapid(page, TEST_MAP);
  await waitForOsmData(page);
  await waitForIdle(page);

  // Draw a frame with the data in view, and take the first one that began after the request.
  // (A frame already under way doesn't count: the OSM layer may have kept its features in it.)
  const since = await page.evaluate(() => {
    rapidContext.systems.gfx.immediateRedraw();
    return performance.now();
  });
  const requested = since => rapidContext.systems.gfx.renderFrames.find(frame => frame.time >= since);
  await page.waitForFunction(requested, since);

  const frame = await page.evaluate(since => {
    return rapidContext.systems.gfx.renderFrames.find(frame => frame.time >= since).toJSON();
  }, since);

  // From the APP phase: each layer's time and features
  expect(frame.appMs).toBeGreaterThan(0);
  expect(frame.layers.osm.enabled).toBe(true);
  expect(frame.layers.osm.visible).toBeGreaterThan(50);
  expect(frame.layers.osm.renderMs).toBeGreaterThan(0);
  expect(frame.layers.osm.kept).toBe(false);                  // a redraw was requested, so it did its pass
  expect(frame.layers.osm.steps).toHaveProperty('gather');    // ..and timed its steps (a step can take 0 ms)
  expect(frame.layers.osm.steps).toHaveProperty('vertices');

  // From the DRAW phase: Pixi's instructions, read from its internals
  expect(frame.draw.ms).toBeGreaterThan(0);
  expect(frame.draw.renderGroups).toBeGreaterThan(5);   // the scene's containers are render groups
  expect(frame.draw.rebuiltGroups).toBeLessThanOrEqual(frame.draw.renderGroups);
  expect(frame.draw.instructions.batch).toBeGreaterThan(0);
  expect(Object.keys(frame.draw.batchTextures).length).toBeGreaterThan(0);
  expect(frame.draw.triangles).toBeGreaterThan(100);    // counted from the batches' sizes
  for (const graphic of frame.draw.unbatched) {
    expect(graphic.reason).not.toBe('unknown');   // we found its GPU context
    expect(graphic.floats).toBeGreaterThan(0);
  }
  expect(frame.draw.gl).toBeUndefined();   // detailed stats are off

  expect(consoleErrors).toEqual([]);
});


// The cull box: a layer has features ready for more than the view, so that a frame where only the
// view moved has nothing to do (see "The cull box" in `design/graphics-system.md`).
test('keeps the OSM features as they are while only the view moves, and does the work when something changes', async ({ page, consoleErrors }) => {
  await startRapid(page, TEST_MAP);
  await waitForOsmData(page);
  await waitForIdle(page);

  // Makes a change, waits for a frame that began after it, and returns that frame's stats.
  // (A frame that held a pass back doesn't count: the pass it's waiting for is still to come.)
  const frameAfter = change => page.evaluate(async change => {
    const { gfx, map } = rapidContext.systems;
    const since = performance.now();
    if (change.pan) map.pan(change.pan);
    if (change.redraw) gfx.immediateRedraw();
    const settled = () => gfx.renderFrames.find(frame => frame.time >= since && !frame.held);
    while (!settled()) {
      await new Promise(resolve => { requestAnimationFrame(resolve); });
    }
    return settled().toJSON();
  }, change);

  // A small pan: nothing asked for a redraw, and the view is still inside the cull box
  await frameAfter({ pan: [10, 6] });
  await waitForIdle(page);   // in case the pan loaded something
  const panned = await frameAfter({ pan: [-10, -6] });
  expect(panned.contentChanged).toBe(false);
  expect(panned.layers.osm.kept).toBe(true);
  expect(panned.layers.osm.visible).toBeGreaterThan(50);
  expect(panned.layers.osm.updated).toBe(0);

  // A redraw request: something may have changed, so the layer does its pass. Nothing did.
  const redrawn = await frameAfter({ redraw: true });
  expect(redrawn.contentChanged).toBe(true);
  expect(redrawn.layers.osm.kept).toBe(false);
  expect(redrawn.layers.osm.visible).toBe(panned.layers.osm.visible);
  expect(redrawn.layers.osm.shown + redrawn.layers.osm.hidden).toBe(0);

  // A pan out of the cull box: the frame has a new box, and the layer follows it there without a
  // pass. It hides what the box left behind and looks at what it moved over (`_moveBox`).
  const far = await frameAfter({ pan: [400, 0] });
  expect(far.cullBox).not.toEqual(panned.cullBox);
  expect(far.layers.osm.kept).toBe(true);
  expect(far.layers.osm.steps.box).toBeGreaterThanOrEqual(0);
  expect(far.layers.osm.hidden).toBeGreaterThan(0);

  // Once it has caught up with the new box, it shows what a full pass shows there
  await waitForIdle(page);
  const followed = await osmSceneState(page);
  expect(followed.length).toBeGreaterThan(50);
  await frameAfter({ redraw: true });
  await waitForIdle(page);
  expect(await osmSceneState(page)).toEqual(followed);

  // ..and the same after going back, where its features were only hidden
  await frameAfter({ pan: [-400, 0] });
  await waitForIdle(page);
  const back = await osmSceneState(page);
  await frameAfter({ redraw: true });
  await waitForIdle(page);
  expect(await osmSceneState(page)).toEqual(back);

  expect(consoleErrors).toEqual([]);
});


// Frame pacing: a frame that only moves the view doesn't wait, and a pass waits for the gap after the
// last pass (see "Frame pacing" in `design/graphics-system.md`).
test('draws frames as fast as the view moves, and holds a pass back until its gap is over', async ({ page, consoleErrors }) => {
  await startRapid(page, TEST_MAP);
  await waitForOsmData(page);
  await waitForIdle(page);

  // Move the view a little on every tick, staying inside the cull box.
  const panned = await page.evaluate(async () => {
    const { gfx, map } = rapidContext.systems;
    const nextFrame = () => new Promise(resolve => { requestAnimationFrame(resolve); });
    const TICKS = 30;
    const startID = gfx.lastRenderFrame.id;
    let moves = 0;
    const onMove = () => moves++;
    gfx.on('move', onMove);
    for (let i = 0; i < TICKS; i++) {
      map.pan([i < TICKS / 2 ? 2 : -2, 0]);
      await nextFrame();
    }
    await nextFrame();
    await nextFrame();
    gfx.off('move', onMove);
    const frames = gfx.renderFrames.filter(frame => frame.id > startID);
    return { ticks: TICKS, moves: moves, frames: frames.length, kept: frames.filter(frame => frame.layers.get('osm').kept).length };
  });
  // A slow machine draws a frame in the tick after it was made, so not every tick has one.
  // (With a fixed wait of 250 ms between frames, there would be 2 or 3.)
  expect(panned.frames).toBeGreaterThanOrEqual(panned.ticks / 3);
  expect(panned.kept).toBeGreaterThanOrEqual(panned.ticks / 3);
  // ..and whatever follows the map on screen (the edit menu) hears about each move
  expect(panned.moves).toBeGreaterThanOrEqual(panned.ticks / 3);

  // Then, right after an expensive pass, move the view out of the cull box. The frames until the
  // gap is over move the view with the features as they are, and then a frame gets the new box.
  // (The OSM layer follows the box there without a pass of its own: see `_moveBox`.)
  const held = await page.evaluate(async () => {
    const { gfx, map } = rapidContext.systems;
    const nextFrame = () => new Promise(resolve => { requestAnimationFrame(resolve); });
    const boxOf = frame => JSON.stringify(frame.toJSON().cullBox);

    // Wait until no frame is being made, so that no real pass finishes after the made-up one below.
    let lastID;
    do {
      lastID = gfx.lastRenderFrame.id;
      await nextFrame();
      await nextFrame();
    } while (gfx.lastRenderFrame.id !== lastID);
    const boxBefore = boxOf(gfx.lastRenderFrame);

    gfx.pacer.passed(performance.now(), 125);   // as if a pass that cost 125 ms just finished: the next waits 250 ms
    const since = performance.now();
    map.pan([400, 0]);

    const framesAfter = () => gfx.renderFrames.filter(frame => frame.time >= since);
    while (!framesAfter().some(frame => !frame.held)) {
      await nextFrame();
    }
    const frames = framesAfter();
    const pass = frames.find(frame => !frame.held);
    return {
      heldFrames: frames.filter(frame => frame.held && frame.time < pass.time).map(frame => {
        return { kept: frame.layers.get('osm').kept, sameBox: boxOf(frame) === boxBefore };
      }),
      waitedMs: pass.time - since,
      pass: { movedBox: pass.layers.get('osm').steps.box !== undefined, sameBox: boxOf(pass) === boxBefore }
    };
  });
  expect(held.heldFrames.length).toBeGreaterThan(0);
  for (const frame of held.heldFrames) {
    expect(frame).toEqual({ kept: true, sameBox: true });
  }
  expect(held.waitedMs).toBeGreaterThan(200);
  expect(held.pass).toEqual({ movedBox: true, sameBox: false });

  await waitForIdle(page);
  expect(consoleErrors).toEqual([]);
});


// A deadline on the frame: after a zoom every feature has to be drawn again, and the ones a frame
// has no time for are drawn in the frames after it (see "A deadline on the frame" in
// `design/graphics-system.md`).
test('after a zoom, draws the features again over the following frames, with the styles they had', async ({ page, consoleErrors }) => {
  await startRapid(page, TEST_MAP);
  await waitForOsmData(page);
  await waitForIdle(page);

  const zoomed = await page.evaluate(async () => {
    const { gfx, map, styles } = rapidContext.systems;
    const nextFrame = () => new Promise(resolve => { requestAnimationFrame(resolve); });
    const layer = gfx.scene.layers.get('osm');

    // Count the styles worked out from tags, and give the frames no time for work that can wait.
    let styleMatches = 0;
    const styleMatch = styles.styleMatch;
    styles.styleMatch = function(...args) {
      styleMatches++;
      return styleMatch.apply(this, args);
    };
    // (Out of time, a frame lets work go on for a moment, which on a fast machine is enough for all
    // of them: here it's 20 steps of work a frame.)
    const frameProto = Object.getPrototypeOf(gfx.lastRenderFrame);
    const hasTime = frameProto.hasTime;
    const mayGoOn = frameProto.mayGoOn;
    frameProto.hasTime = () => false;
    frameProto.mayGoOn = function() {
      this._steps = (this._steps ?? 0) + 1;
      return this._steps <= 20;
    };

    const startID = gfx.lastRenderFrame.id;
    map.zoom(map.zoom() + 0.25);
    while (!gfx.renderFrames.some(frame => frame.id > startID && frame.dirtyScene)) {
      await nextFrame();
    }
    const dirtyAfterFirst = [...layer.features.values()].filter(feature => feature.visible && feature.dirty).length;
    while (gfx.pending) {
      await nextFrame();
    }

    frameProto.hasTime = hasTime;
    frameProto.mayGoOn = mayGoOn;
    styles.styleMatch = styleMatch;

    const frames = gfx.renderFrames.filter(frame => frame.id > startID);
    const first = frames.find(frame => frame.dirtyScene);
    const features = [...layer.features.values()].filter(feature => feature.visible);
    return {
      features: features.length,
      styleMatches: styleMatches,
      first: { unfinished: first.unfinished, waiting: first.layers.get('osm').waiting },
      dirtyAfterFirst: dirtyAfterFirst,
      unfinishedFrames: frames.filter(frame => frame.unfinished).length,
      last: { unfinished: frames.at(-1).unfinished, waiting: frames.at(-1).layers.get('osm').waiting },
      dirtyAtEnd: features.filter(feature => feature.dirty).length
    };
  });

  expect(zoomed.features).toBeGreaterThan(50);
  // The frame of the zoom put features off, and said that more frames should follow
  expect(zoomed.first.unfinished).toBe(true);
  expect(zoomed.first.waiting).toBeGreaterThan(50);
  expect(zoomed.dirtyAfterFirst).toBeGreaterThan(50);
  // ..they came, a few features at a time, until every feature was drawn at the new zoom
  expect(zoomed.unfinishedFrames).toBeGreaterThan(1);
  expect(zoomed.last).toEqual({ unfinished: false, waiting: 0 });
  expect(zoomed.dirtyAtEnd).toBe(0);
  // What the features are didn't change, so their styles weren't worked out again
  // (a few new features may appear at the new zoom)
  expect(zoomed.styleMatches).toBeLessThan(zoomed.features / 4);

  await waitForIdle(page);
  expect(consoleErrors).toEqual([]);
});


// A line's casing and stroke, and each ring of an area's outline, are drawn from a stroke mesh
// that's built once, for any width (see "The line builder" in `design/graphics-system.md`).
// - The lines are in batches (`LineBatchMesh`), one for the casings and one for the strokes of each
//   level: a line is a run of vertices in its batches' buffers, and the shader works out its
//   width. A zoom changes four numbers, and nothing in a batch. The line's feature isn't in the scene.
// - Areas are in two batches too: every fill (`FillBatchMesh`), then every outline. A zoom changes
//   nothing in the outlines' batch, and in the fills' batch only the areas whose band changed.
test('draws lines, areas and points in batches that a zoom leaves alone', async ({ page, consoleErrors }) => {
  await startRapid(page, TEST_MAP);
  await waitForOsmData(page);
  await waitForIdle(page);

  const result = await page.evaluate(async () => {
    const { gfx, map } = rapidContext.systems;
    const nextFrame = () => new Promise(resolve => { requestAnimationFrame(resolve); });
    const layer = gfx.scene.layers.get('osm');

    // The lines, the areas and the points that are drawn
    const collect = () => {
      const found = { lines: [], polygons: [], points: [] };
      for (const feature of layer.features.values()) {
        if (!feature.visible || feature.dirty) continue;
        if (feature.type === 'LineString') {
          found.lines.push(feature);
        } else if (feature.type === 'Polygon') {
          found.polygons.push(feature);
        } else if (feature.type === 'Point') {
          found.points.push(feature);
        }
      }
      return found;
    };

    // What the points' batch holds: its arrays, and a sum of everything in them except the
    // byte that says whether a point is shown (the sixth of a vertex's eight).
    const pointBatch = () => {
      const batch = layer.batches.points[0];
      let sum = 0;
      for (const n of batch._floats) {
        sum += n;
      }
      batch._bytes.forEach((n, i) => {
        if (i % 8 !== 5) sum += n;
      });
      return { batch: batch, floats: batch._floats, sum: sum, indexCount: batch.geometry.indexCount, renderable: batch.renderable };
    };

    // What a batch holds: its arrays, and a sum of everything in them except the lines' opacity.
    // (A hidden line has an opacity of 0 in its vertices, and that's all that changes when it's hidden.)
    const batches = () => {
      const found = new Map();
      for (const batch of layer.batches.lines) {
        let sum = 0;
        let hiddenVertices = 0;
        for (const n of batch._floats) {
          if (Math.abs(n) < 1e30) sum += n;    // (not the "never" of a vertex with no second place: nothing adds up next to it)
        }
        batch._bytes.forEach((n, i) => {
          if (i % 8 !== 3) {
            sum += n;
          } else if (n === 0 && i < batch.vertexUse[0] * 8) {
            hiddenVertices++;
          }
        });
        found.set(batch, {
          floats: batch._floats, sum: sum, hiddenVertices: hiddenVertices,
          indexCount: batch.geometry.indexCount, renderable: batch.renderable
        });
      }
      return found;
    };

    const before = collect();
    const batchesBefore = batches();
    const pointsBefore = pointBatch();
    const pointItemsBefore = new Map(before.points.map(feature => [feature, [feature.item, feature.item?.first, feature.item?.count]]));
    const meshInstructions = gfx.lastRenderFrame.draw.instructions.mesh ?? 0;
    const uniforms = [...batchesBefore.keys()][0].shader.resources.lineUniforms.uniforms;
    const pixelBefore = uniforms.uPixel;
    const itemsBefore = new Map(before.lines.map(feature => [feature, [feature.casingItem, feature.strokeItem, feature.strokeItem?.first, feature.arrowItem, feature.arrowItem?.first]]));
    // Oneway arrows: a strip in the strokes' batch of the line's level, over every stroke there
    const oneways = before.lines.filter(feature => feature.style.lineMarker.image);
    const arrowsWrong = oneways.filter(feature => {
      const item = feature.arrowItem;
      const strokeOrders = item?.batch?._items.filter(other => other.batch && other.order < 1e5).map(other => other.order) ?? [];
      return !item?.visible || item.batch !== feature.strokeItem?.batch || item.order <= Math.max(...strokeOrders) || item.batch._bytes[item.first * 8 + 4] !== 1;
    }).map(feature => feature.id);
    // Each area's fill: where it is in the fills' batch, and whether it's a band
    const fillsBefore = new Map(before.polygons.map(feature => [feature, [feature.fillItem, feature.fillItem?.first, feature._batchBand]]));
    // ..and its outlines: an area under 20 pixels has none
    const outlinesBefore = new Map(before.polygons.map(feature => [feature, [feature.lod, feature.ringItems.slice(), feature.ringItems.map(item => item.first)]]));
    const wrongOutlines = polygons => polygons.filter(feature => (feature.lod === 2) !== (feature.ringItems.length > 0)).map(feature => feature.id);
    const outlinesWrongBefore = wrongOutlines(before.polygons);

    // Dashed lines: the pattern is in the last four bytes of each vertex
    const dashed = before.lines.filter(feature => {
      const item = feature.strokeItem;
      const bytes = item?.batch?._bytes;
      return bytes && bytes[item.first * 8 + 4] > 0;
    });

    const startID = gfx.lastRenderFrame.id;
    map.zoom(map.zoom() + 0.5);
    while (!gfx.renderFrames.some(frame => frame.id > startID && frame.dirtyScene)) {
      await nextFrame();
    }
    while (gfx.pending) {
      await nextFrame();
    }

    const after = collect();
    const batchesAfter = batches();
    const pointsAfter = pointBatch();
    let pointsChanged = 0;
    for (const feature of after.points) {
      const old = pointItemsBefore.get(feature);
      if (!old) continue;
      if (feature.item !== old[0] || feature.item?.first !== old[1] || feature.item?.count !== old[2]) pointsChanged++;
    }
    // (A zoom in makes the cull box smaller, and a line that's outside it now is hidden: its
    // vertices and its triangles stay where they are, with an opacity of 0.)
    let batchesChanged = 0;
    let moreHidden = 0;
    for (const [batch, old] of batchesBefore) {
      const now = batchesAfter.get(batch);
      if (!now || now.floats !== old.floats || now.sum !== old.sum || now.indexCount !== old.indexCount) batchesChanged++;
      if (now) moreHidden += now.hiddenVertices - old.hiddenVertices;
    }
    let linesChanged = 0;
    for (const feature of after.lines) {
      const old = itemsBefore.get(feature);
      if (!old) continue;
      if (feature.casingItem !== old[0] || feature.strokeItem !== old[1] || feature.strokeItem?.first !== old[2]) linesChanged++;
      if (feature.arrowItem !== old[3] || feature.arrowItem?.first !== old[4]) linesChanged++;
    }

    // A whole fill stays as it is. A band is worked out for the new zoom (its width is in pixels).
    let fillsChanged = 0;
    let bandsChanged = 0;
    for (const feature of after.polygons) {
      const old = fillsBefore.get(feature);
      if (!old) continue;
      const wasBand = !!old[2];
      const isBand = !!feature._batchBand;
      if (wasBand || isBand) {
        if (feature._batchBand !== old[2]) bandsChanged++;
      } else if (feature.fillItem !== old[0] || feature.fillItem.first !== old[1]) {
        fillsChanged++;
      }
    }

    // An area that was large enough for outlines keeps them as they were. One that the zoom
    // made large enough gets them.
    let outlinesChanged = 0;
    let outlinesGained = 0;
    for (const feature of after.polygons) {
      const old = outlinesBefore.get(feature);
      if (!old) continue;
      if (old[0] === 2) {
        const same = feature.ringItems.length === old[1].length && feature.ringItems.every((item, i) => item === old[1][i] && item.first === old[2][i]);
        if (!same) outlinesChanged++;
      } else if (feature.ringItems.length > 0) {
        outlinesGained++;
      }
    }

    return {
      lines: before.lines.length,
      linesWithMeshes: before.lines.filter(feature => feature.stroke || feature.casing).length,
      linesNotInBatch: before.lines.filter(feature => !feature.strokeItem?.batch).length,
      linesWithCasing: before.lines.filter(feature => feature.casingItem).length,
      dashed: dashed.length,
      batches: batchesBefore.size,
      levels: new Set([...batchesBefore.keys()].map(batch => batch.parent)).size,
      polygonBatches: layer.batches.polygons.map(batch => batch.label).sort(),
      // A line that its batches draw isn't in the scene: none is, oneway arrows and all
      oneways: oneways.length,
      arrowsWrong: arrowsWrong,
      markerSprites: before.lines.filter(feature => feature.container.getChildByLabel('lineMarkers')).length,
      spriteBatches: gfx.lastRenderFrame.draw.instructions.batch ?? 0,
      linesInScene: before.lines.filter(feature => feature.container.parent).length,
      linesDrawingThemselves: before.lines.filter(feature => feature.container.children.length > 0).length,
      batchesDrawn: [...batchesBefore.values()].filter(batch => batch.renderable && batch.indexCount > 0).length + 2,    // (and the areas' two)
      batchesChanged: batchesChanged,
      moreHidden: moreHidden,
      linesHidden: before.lines.filter(feature => !feature.visible).length,
      linesChanged: linesChanged,
      pixel: [pixelBefore, uniforms.uPixel],
      meshInstructions: meshInstructions,
      polygons: before.polygons.length,
      polygonsInScene: before.polygons.filter(feature => feature.container.parent).length,
      polygonsNotInBatches: before.polygons.filter(feature => !feature.fillItem?.batch || feature.ringItems.some(item => !item.batch)).length,
      smallPolygons: before.polygons.filter(feature => feature.lod === 1).length,
      outlinesWrongBefore: outlinesWrongBefore,
      outlinesWrongAfter: wrongOutlines(after.polygons),
      outlinesChanged: outlinesChanged,
      outlinesGained: outlinesGained,
      polygonsWithShapes: before.polygons.filter(feature => feature.fill || feature.strokes || feature.lowRes).length,
      bands: before.polygons.filter(feature => feature._batchBand).length,
      // An area with a pattern has the pattern's number in its fill's vertices, if it's large enough to show one
      patterned: before.polygons.filter(feature => feature.style.fill?.pattern).length,
      patternsWrong: before.polygons.filter(feature => {
        const pattern = feature.style.fill?.pattern;
        const item = feature.fillItem;
        if (!pattern || !item?.batch) return false;
        const [width, height] = feature.geometry.local.extent.dimensions();
        const isLarge = Math.min(width, height) / pixelBefore >= 32;
        const number = item.batch._bytes[item.first * 8 + 4];
        return number !== (isLarge ? gfx.textureManager.getPatternNumber(pattern) : 0) || (isLarge && number === 0);
      }).map(feature => feature.id),
      fillsChanged: fillsChanged,
      bandsChanged: bandsChanged,
      points: before.points.length,
      pointsInScene: before.points.filter(feature => feature.container.parent).length,
      pointsNotInBatch: before.points.filter(feature => feature.item?.batch !== pointsBefore.batch).length,
      pointsWithSprites: before.points.filter(feature => feature.marker || feature.icon || feature.viewfields).length,
      pointsWithIcons: before.points.filter(feature => feature.style.icon.image && feature.item?.count >= 8).length,
      pointsWithViewfields: before.points.filter(feature => feature.style.viewfield.angles.length && feature.item?.count >= 8).length,
      pointContainers: layer.pointContainer.children.map(child => child.label),
      pointBatchDrawn: pointsBefore.renderable && pointsBefore.indexCount > 0,
      pointBatchChanged: pointsAfter.batch !== pointsBefore.batch || pointsAfter.floats !== pointsBefore.floats ||
        pointsAfter.sum !== pointsBefore.sum || pointsAfter.indexCount !== pointsBefore.indexCount,
      pointsChanged: pointsChanged,
      graphicsDrawnAlone: gfx.lastRenderFrame.draw.unbatched.filter(graphic => /\/(casing|stroke\d*)$/.test(graphic.label)).length
    };
  });

  // Every line is in a batch, and has no mesh of its own
  expect(result.lines).toBeGreaterThan(20);
  expect(result.linesWithMeshes).toBe(0);
  expect(result.linesNotInBatch).toBe(0);
  expect(result.linesWithCasing).toBeGreaterThan(20);
  expect(result.dashed).toBeGreaterThan(0);
  // ..one for the casings and one for the strokes of each level
  expect(result.batches).toBeGreaterThan(1);
  expect(result.batches).toBe(2 * result.levels);
  expect(result.batchesDrawn).toBe(result.batches + 2);    // and the areas' fills and outlines
  expect(result.pointBatchDrawn).toBe(true);
  expect(result.meshInstructions).toBe(result.batchesDrawn + 1);    // and the points
  expect(result.linesInScene).toBe(0);
  expect(result.linesDrawingThemselves).toBe(0);
  // ..and their oneway arrows too. What's left for Pixi's own batches of sprites is the labels.
  expect(result.oneways).toBeGreaterThan(3);
  expect(result.arrowsWrong).toEqual([]);
  expect(result.markerSprites).toBe(0);
  expect(result.spriteBatches).toBeLessThan(3);
  // The zoom changed what a pixel is, and nothing in any batch
  expect(result.pixel[1]).toBeCloseTo(result.pixel[0] / Math.SQRT2, 6);
  expect(result.batchesChanged).toBe(0);
  expect(result.linesChanged).toBe(0);
  expect(result.moreHidden > 0).toBe(result.linesHidden > 0);

  // Every area is in the two batches of areas, with nothing of its own, and isn't in the scene
  expect(result.polygonBatches).toEqual(['fills', 'outlines']);
  expect(result.polygons).toBeGreaterThan(20);
  expect(result.polygonsInScene).toBe(0);
  expect(result.polygonsNotInBatches).toBe(0);
  expect(result.polygonsWithShapes).toBe(0);
  expect(result.graphicsDrawnAlone).toBe(0);
  expect(result.patternsWrong).toEqual([]);
  // An area under 20 pixels is its fill alone; the others have their outlines. The zoom left
  // those as they were, and gave outlines to the areas that it made large enough.
  expect(result.smallPolygons).toBeGreaterThan(0);
  expect(result.outlinesWrongBefore).toEqual([]);
  expect(result.outlinesWrongAfter).toEqual([]);
  expect(result.outlinesChanged).toBe(0);
  expect(result.outlinesGained).toBeGreaterThan(0);
  // The zoom left the whole fills as they were, and worked the bands out again
  expect(result.fillsChanged).toBe(0);
  expect(result.bands).toBeGreaterThan(0);
  expect(result.bandsChanged).toBeGreaterThan(0);

  // Every point, vertex and virtual pin is in the one batch of points, with no sprites, and
  // isn't in the scene: the batch is all there is under the points' container, with the
  // batch for the glows of hovered points under it
  expect(result.points).toBeGreaterThan(20);
  expect(result.pointsNotInBatch).toBe(0);
  expect(result.pointsWithSprites).toBe(0);
  expect(result.pointsInScene).toBe(0);
  expect(result.pointContainers).toEqual(['glows', 'points']);
  expect(result.pointsWithIcons).toBeGreaterThan(5);
  // The zoom left the batch as it was: the shader keeps the points their size on screen
  expect(result.pointBatchChanged).toBe(false);
  expect(result.pointsChanged).toBe(0);

  await waitForIdle(page);
  expect(consoleErrors).toEqual([]);
});


// A zoom changes how features are drawn, not which ones there are. So the OSM layer follows the
// cull box to its new size without a pass, and runs its features through its `render…()`
// functions again over the next frames (see "A zoom without a pass" in
// `design/graphics-system.md`).
test('follows a zoom without a pass, and ends up with what a full pass shows', async ({ page, consoleErrors }) => {
  await startRapid(page, TEST_MAP);
  await waitForOsmData(page);
  await waitForIdle(page);

  // In, across a whole zoom level (the features move to other tiles' containers), and back out
  for (const dz of [0.25, 1, -1.25]) {
    const frames = await page.evaluate(async (dz) => {
      const { gfx, map } = rapidContext.systems;
      const nextFrame = () => new Promise(resolve => { requestAnimationFrame(resolve); });
      const startID = gfx.lastRenderFrame.id;
      map.zoom(map.zoom() + dz);
      await nextFrame();
      await nextFrame();
      while (gfx.pending) {
        await nextFrame();
      }
      return gfx.renderFrames.filter(frame => frame.id > startID).map(frame => {
        const osm = frame.layers.get('osm');
        return { zoomed: frame.dirtyScene, held: frame.held, kept: osm.kept, box: osm.steps.box !== undefined };
      });
    }, dz);

    const zoomFrames = frames.filter(frame => frame.zoomed);
    expect(zoomFrames.length).toBeGreaterThan(0);
    expect(zoomFrames.filter(frame => !frame.kept || !frame.box)).toEqual([]);   // each followed the box
    expect(frames.filter(frame => !frame.kept && !frame.held)).toEqual([]);      // and no frame was a pass

    const shown = await osmSceneState(page);
    expect(shown.length).toBeGreaterThan(50);
    expect(shown.filter(feature => feature.includes('| dirty |'))).toEqual([]);
    await page.evaluate(() => rapidContext.systems.gfx.immediateRedraw());
    await waitForIdle(page);
    expect(await osmSceneState(page)).toEqual(shown);
  }

  expect(consoleErrors).toEqual([]);
});


// Labels are placed around the points and vertices: each of those marks where it's drawn in the
// scene's avoid grid, and no label goes there (see "Label placement" in `design/graphics-system.md`).
// (For a while the avoids were made for whole map tiles of points, wherever those were at the time.)
test('marks every point in view for labels to avoid, and puts no label over a point', async ({ page, consoleErrors }) => {
  await startRapid(page, TEST_MAP);
  await waitForOsmData(page);
  await waitForIdle(page);

  const check = () => page.evaluate(() => {
    const { gfx, spatial } = rapidContext.systems;
    const scene = gfx.scene;
    const grid = scene.labelSpace.avoidGrid;
    const offset = scene.labelSpace.offset;
    const screen = gfx.pixi.screen;

    const labelBoxes = spatial.getCache('labels').rbush.all().filter(item => item.contents.labelID).length;
    const result = { points: 0, withViewfields: 0, notInBatch: [], notMarked: [], markedElsewhere: [], underALabel: [], labelBoxes: labelBoxes };
    // Where the points' batch draws a point: around the corners of its pictures, each a number
    // of pixels from where the point is on screen, along the screen's axes or (a viewfield) the map's.
    const toScreen = gfx.origin.worldTransform;
    const mapX = [toScreen.a / Math.hypot(toScreen.a, toScreen.b), toScreen.b / Math.hypot(toScreen.a, toScreen.b)];
    const mapY = [toScreen.c / Math.hypot(toScreen.c, toScreen.d), toScreen.d / Math.hypot(toScreen.c, toScreen.d)];
    const drawnRect = feature => {
      const item = feature.item;
      const batch = item?.batch;
      if (!batch || !item.visible) return null;
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (let v = item.first; v < item.first + item.count; v++) {
        const [px, py, dx, dy] = batch._floats.subarray(v * 6, v * 6 + 4);
        const at = gfx.origin.toGlobal({ x: px + batch.position.x, y: py + batch.position.y });
        const turns = batch._bytes[v * 8 + 4] > 0;
        const x = at.x + (turns ? (mapX[0] * dx + mapY[0] * dy) : dx);
        const y = at.y + (turns ? (mapX[1] * dx + mapY[1] * dy) : dy);
        minX = Math.min(minX, x);
        minY = Math.min(minY, y);
        maxX = Math.max(maxX, x);
        maxY = Math.max(maxY, y);
      }
      return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
    };

    for (const feature of scene.layers.get('osm').features.values()) {
      if (feature.type !== 'Point' || !feature.visible || feature.dirty) continue;
      const rect = drawnRect(feature);
      if (!rect) {
        result.notInBatch.push(feature.id);
        continue;
      }
      if (rect.x + rect.width < 0 || rect.y + rect.height < 0 || rect.x > screen.width || rect.y > screen.height) continue;
      result.points++;
      if (feature.style.viewfield.angles.length) result.withViewfields++;

      // where it's drawn, a pixel in from each edge
      const x = rect.x - offset.x;
      const y = rect.y - offset.y;
      const drawn = grid.cellsOf(x + 1, y + 1, x + rect.width - 1, y + rect.height - 1);
      const marked = feature.avoidCells;
      if (!marked) {
        result.notMarked.push(feature.id);
      } else if (marked[0] > drawn[0] || marked[1] > drawn[1] || marked[2] < drawn[2] || marked[3] < drawn[3]) {
        result.markedElsewhere.push(feature.id);
      }
      if (marked && grid.isTaken('label', marked)) {
        // a point's own label may touch it; another feature's may not cover it
        const box = { minX: x + 2, minY: y + 2, maxX: x + rect.width - 2, maxY: y + rect.height - 2 };
        if (spatial.getItemsAtBox('labels', box).some(item => item.contents.labelID && item.contents.featureID !== feature.id)) {
          result.underALabel.push(feature.id);
        }
      }
    }
    return result;
  });

  const loaded = await check();
  expect(loaded.points).toBeGreaterThan(20);
  expect(loaded.notInBatch).toEqual([]);
  expect(loaded.labelBoxes).toBeGreaterThan(0);
  expect(loaded.notMarked).toEqual([]);
  expect(loaded.markedElsewhere).toEqual([]);
  expect(loaded.underALabel).toEqual([]);

  // ..and after a pan, with the points that came into view
  await page.evaluate(async () => {
    const { map } = rapidContext.systems;
    for (let i = 0; i < 10; i++) {
      map.pan([-12, -8]);
      await new Promise(resolve => { requestAnimationFrame(resolve); });
    }
  });
  await waitForIdle(page);
  const panned = await check();
  expect(panned.points).toBeGreaterThan(5);
  expect(panned.notMarked).toEqual([]);
  expect(panned.markedElsewhere).toEqual([]);
  expect(panned.underALabel).toEqual([]);

  // ..and in a view that's zoomed in and turned: label space is another one, and everything is marked again
  await page.evaluate(() => {
    const { gfx } = rapidContext.systems;
    const viewport = rapidContext.viewport;
    const t = viewport.transform.props;
    const c = viewport.center();
    return gfx.setTransformAsync({ x: c[0] + (t.x - c[0]) * 2, y: c[1] + (t.y - c[1]) * 2, z: t.z + 1, r: 0.6 }, 0);
  });
  await waitForIdle(page);
  const turned = await check();
  expect(turned.points).toBeGreaterThan(5);
  expect(turned.notInBatch).toEqual([]);
  expect(turned.notMarked).toEqual([]);
  expect(turned.markedElsewhere).toEqual([]);
  expect(turned.underALabel).toEqual([]);

  expect(consoleErrors).toEqual([]);
});


// ..and when there are many features to make, as after a load, they're made over several frames too.

test('leaves every label where it is while features are hovered', async ({ page, consoleErrors }) => {
  await startRapid(page, TEST_MAP);
  await waitForOsmData(page);
  await waitForIdle(page);

  // Where each label is, in label space
  const placements = () => page.evaluate(() => {
    const labels = rapidContext.systems.gfx.scene.layers.get('labels');
    const result = {};
    for (const [labelID, props] of labels._placeholders) {
      result[labelID] = (props.kind === 'text') ? [props.x, props.y] : props.coords;
    }
    return result;
  });

  // The labeled lines: a hovered line gets its vertices drawn, along where its label runs
  const wayIDs = await page.evaluate(() => {
    const scene = rapidContext.systems.gfx.scene;
    const labels = scene.layers.get('labels');
    const ids = [];
    for (const feature of scene.layers.get('osm').features.values()) {
      if (feature.type === 'LineString' && feature.visible && labels._featureBoxes.has(feature.id)) {
        ids.push(feature.data.id);
      }
    }
    return ids.slice(0, 8);
  });
  expect(wayIDs.length).toBeGreaterThan(0);

  const before = await placements();
  expect(Object.keys(before).length).toBeGreaterThan(0);

  for (const wayID of wayIDs) {
    const vertices = await page.evaluate(id => {
      const { gfx } = rapidContext.systems;
      gfx.scene.setClass('hover', id);
      gfx.requestFrame();
      return rapidContext.systems.editor.staging.graph.entity(id).nodes.length;
    }, wayID);
    expect(vertices).toBeGreaterThan(1);
    await waitForIdle(page);
    expect(await placements()).toEqual(before);

    await page.evaluate(id => {
      const { gfx } = rapidContext.systems;
      gfx.scene.unsetClass('hover', id);
      gfx.requestFrame();
    }, wayID);
    await waitForIdle(page);
    expect(await placements()).toEqual(before);
  }

  expect(consoleErrors).toEqual([]);
});



test('places no labels while the zoom or rotation is changing, and places them once the view holds still', async ({ page, consoleErrors }) => {
  await startRapid(page, TEST_MAP);
  await waitForOsmData(page);
  await waitForIdle(page);

  const numLabels = () => page.evaluate(() => rapidContext.systems.gfx.scene.layers.get('labels')._placeholders.size);
  expect(await numLabels()).toBeGreaterThan(0);

  // A pinch, then a turn: a small step each frame. Every step takes all labels away, so any
  // that were placed between two steps would only flash.
  for (const [dz, dr] of [[0.01, 0], [0, 0.01]]) {
    const shown = await page.evaluate(async ([dz, dr]) => {
      const { gfx } = rapidContext.systems;
      const viewport = rapidContext.viewport;
      const labels = gfx.scene.layers.get('labels');
      let most = 0;
      for (let i = 0; i < 30; i++) {
        const t = viewport.transform.props;
        const c = viewport.center();
        const k = 2 ** dz;
        gfx.setTransformAsync({ x: c[0] + (t.x - c[0]) * k, y: c[1] + (t.y - c[1]) * k, z: t.z + dz, r: t.r + dr }, 0);
        await new Promise(resolve => { requestAnimationFrame(resolve); });
        most = Math.max(most, labels._placeholders.size);
      }
      return most;
    }, [dz, dr]);
    expect(shown).toBe(0);

    await waitForIdle(page);
    expect(await numLabels()).toBeGreaterThan(0);
  }

  expect(consoleErrors).toEqual([]);
});

test('makes features over several frames when there are many to make, and ends up with all of them', async ({ page, consoleErrors }) => {
  await startRapid(page, TEST_MAP);
  await waitForOsmData(page);
  await waitForIdle(page);

  const made = await page.evaluate(async () => {
    const { gfx } = rapidContext.systems;
    const nextFrame = () => new Promise(resolve => { requestAnimationFrame(resolve); });
    const layer = gfx.scene.layers.get('osm');
    const shownIDs = () => [...layer.features.values()].filter(feature => feature.visible).map(feature => feature.id).sort();
    const before = shownIDs();

    // Give the frames no time for work that can wait, and make the layer start from nothing.
    const frameProto = Object.getPrototypeOf(gfx.lastRenderFrame);
    const hasTime = frameProto.hasTime;
    frameProto.hasTime = () => false;

    const startID = gfx.lastRenderFrame.id;
    layer.reset();
    gfx.deferredRedraw();
    while (gfx.pending) {
      await nextFrame();
    }
    frameProto.hasTime = hasTime;

    const frames = gfx.renderFrames.filter(frame => frame.id > startID);
    const pass = frames.find(frame => !frame.layers.get('osm').kept);
    const after = shownIDs();
    return {
      shownBefore: before.length,
      shownAfter: after.length,
      sameFeatures: JSON.stringify(before) === JSON.stringify(after),
      pass: { unfinished: pass.unfinished, waiting: pass.layers.get('osm').waiting },
      mostMadeInAFrame: Math.max(...frames.map(frame => frame.layers.get('osm').created)),
      unfinishedFrames: frames.filter(frame => frame.unfinished).length,
      last: { unfinished: frames.at(-1).unfinished, waiting: frames.at(-1).layers.get('osm').waiting },
      dirtyAtEnd: [...layer.features.values()].filter(feature => feature.visible && feature.dirty).length
    };
  });

  expect(made.shownBefore).toBeGreaterThan(150);
  // The pass made a batch of features, and left the rest waiting
  expect(made.pass.unfinished).toBe(true);
  expect(made.pass.waiting).toBeGreaterThan(50);
  // ..and the frames after it made a couple of batches each, until all of them were there
  expect(made.mostMadeInAFrame).toBeLessThan(made.shownBefore);
  expect(made.unfinishedFrames).toBeGreaterThan(1);
  expect(made.last).toEqual({ unfinished: false, waiting: 0 });
  expect(made.sameFeatures).toBe(true);
  expect(made.dirtyAtEnd).toBe(0);

  await waitForIdle(page);
  expect(consoleErrors).toEqual([]);
});


// Points are split into containers by map tile, each with its own render group, so that a change
// to one feature makes Pixi rebuild a small group; so are the lines that draw something themselves
// (oneway arrows). The other lines are in their level's two batches: every casing, then every
// stroke, each in the order of the road classes. The order they're drawn in stays.
test('keeps lines in the order of their road class, casings under strokes, and points from north to south', async ({ page, consoleErrors }) => {
  await startRapid(page, TEST_MAP);
  await waitForOsmData(page);
  await waitForIdle(page);

  const result = await page.evaluate(() => {
    const { gfx } = rapidContext.systems;
    const layer = gfx.scene.layers.get('osm');
    const visible = [...layer.features.values()].filter(feature => feature.visible);

    // A feature's container is in its tile's container, which is in that container's render group.
    const groupOf = feature => feature.container.parent.parent;
    const lines = visible.filter(feature => feature.type === 'LineString');
    const linesInScene = lines.filter(feature => feature.container.parent);
    const points = visible.filter(feature => feature.type === 'Point' && feature.container.parent?.label !== 'selected');

    // In a level's container: the casings' batch, the strokes' batch, then the road classes' containers.
    let levelsOutOfOrder = 0;
    for (const level of layer.lineContainer.children) {
      const labels = level.children[0].children.map(child => child.label);
      const casings = labels.indexOf('casings');
      const strokes = labels.indexOf('strokes');
      const others = labels.findIndex(label => label !== 'casings' && label !== 'strokes');
      if (strokes === -1 || (casings !== -1 && casings > strokes) || (others !== -1 && others < strokes)) levelsOutOfOrder++;
    }

    // In a batch: by road class, then by the way's ID, which is the feature's `zIndex`.
    let batchesOutOfOrder = 0;
    for (const batch of layer.batches.lines) {
      const orders = batch._items.map(item => item.order);
      if (orders.some((order, i) => i > 0 && order < orders[i - 1])) batchesOutOfOrder++;
    }

    // In draw order, the lines' containers go from the lowest road class to the highest.
    let outOfOrder = 0;
    const lineGroups = new Set();
    for (const level of layer.lineContainer.children) {
      const groups = level.children[0].children;
      for (let i = 0; i < groups.length; i++) {
        lineGroups.add(groups[i]);
        if (i > 0 && groups[i].zIndex < groups[i - 1].zIndex) outOfOrder++;
      }
    }

    // The points are in one batch, from north to south, the ones with viewfields after the others.
    const pointOrders = layer.batches.points[0]._items.map(item => item.order);
    const expectedOrder = feature => feature.geometry.world.origin[1] + (feature.style.viewfield.angles.length ? 2 ** 25 : 0);

    return {
      lines: lines.length,
      linesInScene: linesInScene.length,
      lineGroups: lineGroups.size,
      // every line in the scene is in a container of its own road class (the whole part of its `zIndex`)
      linesInAnotherClass: linesInScene.filter(feature => Math.floor(groupOf(feature).zIndex) !== Math.floor(feature.container.zIndex)).length,
      linesInRenderGroups: linesInScene.filter(feature => groupOf(feature).isRenderGroup).length,
      // ..and every line has its place in its batches by its `zIndex`
      linesOrderedOtherwise: lines.filter(feature => feature.strokeItem?.order !== feature.container.zIndex).length,
      roadClasses: new Set(lines.map(feature => Math.floor(feature.container.zIndex))).size,
      levelsOutOfOrder: levelsOutOfOrder,
      batchesOutOfOrder: batchesOutOfOrder,
      points: points.length,
      pointsOrderedOtherwise: points.filter(feature => feature.item?.order !== expectedOrder(feature)).length,
      pointsWithViewfields: points.filter(feature => feature.style.viewfield.angles.length).length,
      pointBatchOutOfOrder: pointOrders.some((order, i) => i > 0 && order < pointOrders[i - 1]),
      pointBatchFirst: layer.pointContainer.children[0] === layer.batches.points[0].glows && layer.pointContainer.children[1] === layer.batches.points[0],
      outOfOrder: outOfOrder
    };
  });

  expect(result.lines).toBeGreaterThan(10);
  expect(result.lineGroups).toBeGreaterThan(1);
  expect(result.linesInScene).toBeLessThan(result.lines);
  expect(result.linesInRenderGroups).toBe(result.linesInScene);
  expect(result.linesInAnotherClass).toBe(0);
  expect(result.roadClasses).toBeGreaterThan(2);
  expect(result.linesOrderedOtherwise).toBe(0);
  expect(result.levelsOutOfOrder).toBe(0);
  expect(result.batchesOutOfOrder).toBe(0);
  expect(result.points).toBeGreaterThan(10);
  expect(result.pointsOrderedOtherwise).toBe(0);
  expect(result.pointBatchOutOfOrder).toBe(false);
  expect(result.pointBatchFirst).toBe(true);    // under any point that draws itself, and over the points' glows
  expect(result.outOfOrder).toBe(0);

  await waitForIdle(page);
  expect(consoleErrors).toEqual([]);
});


// The markers along a line (oneway arrows) are drawn by the lines' batch: a strip along the line,
// in which the shader draws an arrow every 35 pixels. Nothing in a buffer says what an arrow
// looks like, so this looks at the pixels: the batch's arrows have to be where sprites draw them.
test('draws oneway arrows from the lines\' shader, where sprites would draw them', async ({ page, consoleErrors }) => {
  await startRapid(page, TEST_MAP);
  await waitForOsmData(page);
  await waitForIdle(page);

  // (Labels are placed again when features are made again, not always in the same places.)
  await page.evaluate(() => rapidContext.systems.gfx.scene.disableLayers('labels'));
  await waitForIdle(page);

  // The map's pixels: as it's drawn, and without the markers
  const grab = withSprites => page.evaluate(withSprites => {
    const gfx = rapidContext.systems.gfx;
    const layer = gfx.scene.layers.get('osm');
    const canvas = gfx.pixi.canvas;
    const pixels = () => {
      gfx.pixi.renderer.render({ container: gfx.pixi.stage });
      const copy = document.createElement('canvas');
      copy.width = canvas.width;
      copy.height = canvas.height;
      const context = copy.getContext('2d');
      context.drawImage(canvas, 0, 0);
      return context.getImageData(0, 0, copy.width, copy.height).data;
    };

    const lines = [...layer.features.values()].filter(feature => feature.type === 'LineString' && feature.visible);
    const sprites = lines.map(feature => feature.container.getChildByLabel('lineMarkers')).filter(Boolean);
    const drawn = pixels();

    // Without: the shader leaves the markers out, or the sprites are hidden
    const uniforms = layer.batches.lines[0].shader.resources.lineUniforms.uniforms;
    uniforms.uMarkers = 0;
    sprites.forEach(container => { container.visible = false; });
    const without = pixels();
    uniforms.uMarkers = 1;
    sprites.forEach(container => { container.visible = true; });

    // Where the markers are: the pixels that they change
    const marked = [];
    for (let i = 0; i < drawn.length; i += 4) {
      const change = Math.max(Math.abs(drawn[i] - without[i]), Math.abs(drawn[i + 1] - without[i + 1]), Math.abs(drawn[i + 2] - without[i + 2]));
      if (change > 80) marked.push(i / 4);
    }
    return {
      marked: marked,
      inBatch: lines.filter(feature => feature.arrowItem?.visible).length,
      withSprites: sprites.length,
      asked: withSprites
    };
  }, withSprites);

  const batch = await grab(false);
  expect(batch.inBatch).toBeGreaterThan(3);
  expect(batch.withSprites).toBe(0);
  expect(batch.marked.length).toBeGreaterThan(100);

  // The same lines, with their markers as sprites
  await page.evaluate(() => {
    const gfx = rapidContext.systems.gfx;
    const prototype = Rapid.PixiFeatureLine.prototype;
    globalThis.__markersBatchable = prototype._markersBatchable;
    prototype._markersBatchable = function() {
      return !(this._style.lineMarker?.image || this._style.sidedMarker?.image);
    };
    gfx.scene.layers.get('osm').reset();
    gfx.immediateRedraw();
  });
  await waitForIdle(page);
  const sprites = await grab(true);
  expect(sprites.inBatch).toBe(0);
  expect(sprites.withSprites).toBe(batch.inBatch);

  // Below zoom 16 neither draws them: the layer tells the shader so (and to leave casings out).
  // (The zoom that counts is the map's effective one. Saying it's lower loads no other tiles.)
  const lowZoom = await page.evaluate(async () => {
    const { gfx, map } = rapidContext.systems;
    const uniforms = gfx.scene.layers.get('osm').batches.lines[0].shader.resources.lineUniforms.uniforms;
    const drawn = async () => {
      const startID = gfx.lastRenderFrame.id;
      gfx.immediateRedraw();
      while (gfx.lastRenderFrame.id === startID || gfx.pending) {
        await new Promise(resolve => { requestAnimationFrame(resolve); });
      }
      return [uniforms.uMarkers, uniforms.uCasing];
    };
    const effectiveZoom = map.effectiveZoom;
    map.effectiveZoom = () => 15.5;
    const low = await drawn();
    map.effectiveZoom = effectiveZoom;
    const high = await drawn();
    return { low: low, high: high };
  });
  expect(lowZoom.low).toEqual([0, 0]);
  expect(lowZoom.high).toEqual([1, 1]);

  // Nearly every pixel of a sprite's arrow is in the shader's, and the other way around.
  // (The shader's arrow has sharp edges; the sprite's is a small texture, turned and smoothed.)
  const inSprites = new Set(sprites.marked);
  const both = batch.marked.filter(pixel => inSprites.has(pixel)).length;
  expect(both / sprites.marked.length).toBeGreaterThan(0.9);
  expect(both / batch.marked.length).toBeGreaterThan(0.8);

  await page.evaluate(() => {
    Rapid.PixiFeatureLine.prototype._markersBatchable = globalThis.__markersBatchable;
    const gfx = rapidContext.systems.gfx;
    gfx.scene.layers.get('osm').reset();
    gfx.scene.enableLayers('labels');
    gfx.immediateRedraw();
  });
  await waitForIdle(page);
  expect(consoleErrors).toEqual([]);
});


// An icon's texture is made the first time a feature asks for it, and arrives a little later.
// The features drawn without it are drawn again then, and no layer does its pass for that.
test('draws a point again when its icon arrives, without another pass', async ({ page, consoleErrors }) => {
  await startRapid(page, TEST_MAP);
  await waitForOsmData(page);
  await waitForIdle(page);

  const result = await page.evaluate(async () => {
    const { gfx } = rapidContext.systems;
    const nextFrame = () => new Promise(resolve => { requestAnimationFrame(resolve); });
    const settle = async () => {
      await nextFrame();
      while (gfx.pending) {
        await nextFrame();
      }
    };
    const layer = gfx.scene.layers.get('osm');
    const textures = gfx.textureManager;
    const EMPTY = PIXI.Texture.EMPTY;

    // A point in the batch has four vertices for each of its pictures: its marker, and its icon if that's drawn
    const hasIcon = f => f.item?.count === 8;
    const withIcon = [...layer.features.values()].filter(f => f.visible && f.type === 'Point' && f.style.icon.image && !f.style.viewfield.angles.length);
    const feature = withIcon[0];
    const image = feature.style.icon.image;
    const startup = { withIcons: withIcon.length, missing: withIcon.filter(f => !hasIcon(f) || f.dirty).length };

    // Pretend the icon hasn't loaded, and draw the feature again: it's drawn without, and stays dirty.
    const getTexture = textures.getTexture;
    textures.getTexture = (atlasID, textureID) => (textureID === image) ? EMPTY : getTexture.call(textures, atlasID, textureID);
    feature.dirty = true;
    gfx.immediateRedraw();
    await settle();
    const without = { missing: !hasIcon(feature), dirty: feature.dirty, pending: gfx.pending };

    // The icon arrives.
    const startID = gfx.lastRenderFrame.id;
    delete textures.getTexture;
    gfx.scene.texturesLoaded();
    await settle();
    const frames = gfx.renderFrames.filter(frame => frame.id > startID);
    return {
      startup: startup,
      without: without,
      after: { missing: !hasIcon(feature), dirty: feature.dirty },
      frames: frames.length,
      passes: frames.filter(frame => !frame.layers.get('osm').kept).length
    };
  });

  // Everything that has an icon got it while the page loaded
  expect(result.startup.withIcons).toBeGreaterThan(0);
  expect(result.startup.missing).toBe(0);
  // A feature without its icon waits for it, and asks for no more frames meanwhile
  expect(result.without).toEqual({ missing: true, dirty: true, pending: false });
  // ..and is drawn with it once it's there, in a frame where the layer kept its features
  expect(result.after).toEqual({ missing: false, dirty: false });
  expect(result.frames).toBeGreaterThan(0);
  expect(result.passes).toBe(0);

  await waitForIdle(page);
  expect(consoleErrors).toEqual([]);
});


// A partial fill fills a band along the inside of an area's edge. The band is geometry
// (`geomAreaBand()`): triangles in the layer's batch of fills, like a whole fill's. So there's
// no stencil mask, in any area fill mode. (A mask was a mesh of its own, and where pixijs#12437
// and #12388 bit: Rapid#1636.) An area with no middle 32 pixels from its edge is filled whole.
test('draws partial fills as bands along the edge, with no stencil mask in any area fill mode', async ({ page, consoleErrors }) => {
  await startRapid(page, TEST_MAP);
  await waitForOsmData(page);
  await waitForIdle(page);

  const result = await page.evaluate(async () => {
    const { gfx, map } = rapidContext.systems;
    const nextFrame = () => new Promise(resolve => { requestAnimationFrame(resolve); });
    const layer = gfx.scene.layers.get('osm');
    const bandWidth = 32 * 2 ** (16 - rapidContext.viewport.transform.zoom);

    const state = () => {
      const found = { filled: 0, banded: 0, whole: 0, masked: 0, wrong: [] };
      const fills = layer.batches.polygons.find(batch => batch.label === 'fills');
      const drawsFills = !!fills && fills.shader.resources.fillUniforms.uniforms.uWireframe === 0;

      for (const feature of layer.features.values()) {
        if (feature.type !== 'Polygon' || !feature.visible || !feature.fillItem) continue;    // not a polygon that's drawn
        if (feature.fill?.mask) found.masked++;
        if (!feature.fillItem.visible) found.wrong.push(`${feature.id}: shown, with its fill hidden`);
        if (!drawsFills) {    // wireframe: the shader draws no fill, and a click hits none
          const [px, py] = feature.geometry.local.poi;
          const at = { x: feature.container.position.x + px, y: feature.container.position.y + py };
          if (feature.geometry.local.inradius > 2 * bandWidth && feature.hitTest({ x: 0, y: 0 }, at)) found.wrong.push(`${feature.id}: hit in its middle in wireframe`);
          continue;
        }
        found.filled++;

        // A click in the polygon's middle (the point furthest from its edge) hits a whole fill, and not a band.
        const local = feature.geometry.local;
        const [x, y] = local.poi;
        const world = { x: feature.container.position.x + x, y: feature.container.position.y + y };
        const isBand = !!feature._batchBand;
        const hitsMiddle = feature.hitTest({ x: 0, y: 0 }, world);
        if (isBand) {
          found.banded++;
          // (The polygon's `inradius` may be 1 short of the truth, and the band's inside edge may be
          // an eighth of its width further in than the truth: see `geomAreaBand`.)
          if (hitsMiddle && local.inradius > bandWidth * 9 / 8 + 1) found.wrong.push(`${feature.id}: a band that fills its middle (inradius ${local.inradius.toFixed(1)}, band ${bandWidth.toFixed(1)})`);
          if (local.inradius + 1 < bandWidth) found.wrong.push(`${feature.id}: a band in a polygon with no middle`);
        } else {
          found.whole++;
          if (!hitsMiddle) found.wrong.push(`${feature.id}: filled whole, but not in its middle`);
        }
        if (map.areaFillMode === 'partial' && !isBand && local.inradius > bandWidth + 1 && feature.style.fill?.type !== 'full') {
          const [width, height] = local.extent.dimensions();
          if (Math.min(width, height) >= 70 * bandWidth / 32) found.wrong.push(`${feature.id}: filled whole, with a middle`);
        }
      }
      return found;
    };

    const counts = {};
    for (const mode of ['partial', 'full', 'wireframe', 'partial']) {
      map.areaFillMode = mode;
      await nextFrame();
      while (gfx.pending) {
        await nextFrame();
      }
      gfx.immediateRedraw();
      await nextFrame();
      await nextFrame();
      counts[mode] = state();
      counts[mode].stencilMasks = gfx.lastRenderFrame.draw.instructions.stencilMask ?? 0;
    }
    return counts;
  });

  expect(result.partial.banded).toBeGreaterThan(0);
  expect(result.partial.whole).toBeGreaterThan(0);
  expect(result.full.banded).toBe(0);
  expect(result.full.whole).toBe(result.partial.filled);
  expect(result.wireframe.filled).toBe(0);
  for (const mode of ['partial', 'full', 'wireframe']) {
    expect(result[mode].wrong).toEqual([]);
    expect(result[mode].masked).toBe(0);
    expect(result[mode].stencilMasks).toBe(0);
  }

  await waitForIdle(page);
  expect(consoleErrors).toEqual([]);
});



// Rapid#1636, pixijs#12437: in Pixi's 'auto' batch mode, a mesh of 100 vertices or fewer is
// batched. A mesh that crosses that line in a frame where its tile's render group is rebuilt made
// Pixi throw on every later frame that moved the tile (`MeshPipe.updateRenderable`), until
// something rebuilt it. (It was found with the masks that partial fills had.) A `LineMesh` is
// always batched, so crossing the line changes nothing. (The lasso and the lines of the other
// layers are `LineMesh`es. The OSM layer's lines and outlines are in
// `LineBatchMesh`es, which have a shader of their own and are never batched by Pixi: the test
// turns those off to get an outline's `LineMesh` in a tile.)
test('keeps drawing an outline whose mesh crosses 100 vertices in a frame its tile is rebuilt', async ({ page, consoleErrors }) => {
  await startRapid(page, TEST_MAP);
  await waitForOsmData(page);
  await waitForIdle(page);

  const result = await page.evaluate(async () => {
    const { gfx } = rapidContext.systems;
    const scene = gfx.scene;
    const nextFrame = () => new Promise(resolve => { requestAnimationFrame(resolve); });
    const drawFrame = async () => {
      gfx.requestFrame();
      await nextFrame();
      await nextFrame();
    };
    // The stroke mesh of a zigzag of n points: 4 vertices at each corner
    const zigzag = n => {
      const coords = [];
      for (let i = 0; i < n; i++) coords.push(i * 4, (i & 1) * 4);
      return Rapid.geomStrokeMesh(coords);
    };

    // (With batches off, an area's outline is a `LineMesh` in its feature's container, in its tile.)
    const layer = scene.layers.get('osm');
    layer.useBatches = false;
    layer.reset();
    gfx.immediateRedraw();
    await drawFrame();
    while (gfx.pending) {
      await nextFrame();
    }
    const feature = [...layer.features.values()].find(feature => feature.visible && feature.strokes?.children[0]?.strokeMesh?.vertexCount);
    if (!feature) return { found: false };

    const mesh = feature.strokes.children[0];
    const tile = feature.container.parent;
    const large = zigzag(60);
    const small = zigzag(10);
    const batched = [];

    // A mesh of more vertices than Pixi batches in 'auto' mode, that Pixi has never batched, like
    // one first drawn zoomed in. (A mesh that was batched once keeps its old place in a batch, and
    // Pixi writes it there instead of throwing.)
    mesh.unload();
    mesh.setStroke(large, 1);
    await drawFrame();
    batched.push(mesh.batched);

    // In one frame: the tile's render group is rebuilt (a child added), and the mesh gets fewer
    const child = new PIXI.Container();
    tile.addChild(child);
    mesh.setStroke(small, 1);
    await drawFrame();
    batched.push(mesh.batched);

    // Then frames that move the tile, without a rebuild: the anchor moves its container
    const [x, y] = scene.anchor;
    scene.setAnchor([x + 256, y]);
    await drawFrame();
    scene.setAnchor([x, y]);
    await drawFrame();

    tile.removeChild(child);
    child.destroy();
    feature._meshPart = null;   // draw its real outline again
    feature.dirty = true;
    gfx.immediateRedraw();
    return { found: true, vertices: [large.vertexCount, small.vertexCount], batched: batched };
  });

  expect(result.found).toBe(true);
  expect(result.vertices[0]).toBeGreaterThan(100);
  expect(result.vertices[1]).toBeLessThan(100);
  expect(result.batched).toEqual([true, true]);

  await waitForIdle(page);
  expect(consoleErrors).toEqual([]);
});


test('counts WebGL calls while detailed stats are on', async ({ page, consoleErrors }) => {
  await startRapid(page, TEST_MAP);
  await waitForOsmData(page);
  await waitForIdle(page);

  const frameID = await page.evaluate(() => {
    const gfx = rapidContext.systems.gfx;
    gfx.enableDetailedStats(true);
    gfx.immediateRedraw();
    return gfx.lastRenderFrame?.id ?? -1;
  });
  await page.waitForFunction(frameID => rapidContext.systems.gfx.lastRenderFrame?.id > frameID, frameID);

  const gl = await page.evaluate(() => rapidContext.systems.gfx.lastRenderFrame.draw.gl);
  expect(gl.draws).toBeGreaterThan(0);
  // (A frame can switch shaders zero times: lines are batched meshes now, so on this small map
  // everything is drawn with the batch shader, which the frame before left bound.)
  expect(gl.programs).toBeGreaterThanOrEqual(0);
  expect(gl.textureBinds).toBeGreaterThanOrEqual(0);
  expect(gl.bufferUploads).toBeGreaterThanOrEqual(0);

  // Turning them off removes the counters
  const hasCounters = await page.evaluate(() => {
    const gfx = rapidContext.systems.gfx;
    gfx.enableDetailedStats(false);
    return gfx.detailedStats || Object.hasOwn(gfx.pixi.renderer.gl, 'drawElements');
  });
  expect(hasCounters).toBe(false);

  expect(consoleErrors).toEqual([]);
});


// A weak GPU can lose its WebGL context. Rapid then replaces Pixi, and goes on at lower quality.
// (In Nov 2026 this had stopped working: a batch of glows was destroyed twice, and the scene kept
// containers from the destroyed stage.)
test('recovers from a lost WebGL context, at lower quality, and draws the features again', async ({ page, consoleErrors }) => {
  await startRapid(page, TEST_MAP);
  await waitForOsmData(page);
  await waitForIdle(page);

  const visibleBefore = await page.evaluate(() => {
    let visible = 0;
    for (const feature of rapidContext.systems.gfx.scene.layers.get('osm').features.values()) {
      if (feature.visible) visible++;
    }
    return visible;
  });
  expect(visibleBefore).toBeGreaterThan(50);

  // (It's restored 10 ms after it's lost, so wait for the event, not for `isContextLost()`.)
  const wasLost = await page.evaluate(() => new Promise(resolve => {
    const gfx = rapidContext.systems.gfx;
    gfx.once('statuschange', status => resolve(status === 'contextlost'));
    gfx.testContextLoss();
  }));
  expect(wasLost).toBe(true);
  await page.waitForFunction(() => !rapidContext.systems.gfx.isContextLost());

  // Draw a frame on the new renderer
  const frameID = await page.evaluate(() => {
    const gfx = rapidContext.systems.gfx;
    gfx.immediateRedraw();
    return gfx.lastRenderFrame?.id ?? -1;
  });
  await page.waitForFunction(frameID => rapidContext.systems.gfx.lastRenderFrame?.id > frameID, frameID);
  await waitForIdle(page);

  const after = await page.evaluate(() => {
    const gfx = rapidContext.systems.gfx;
    let visible = 0;
    for (const feature of gfx.scene.layers.get('osm').features.values()) {
      if (feature.visible) visible++;
    }
    return {
      highQuality: gfx.highQuality,
      resolution: gfx.pixi.renderer.resolution,
      visible: visible,
      triangles: gfx.lastRenderFrame.draw.triangles
    };
  });
  expect(after.highQuality).toBe(false);
  expect(after.resolution).toBe(1);
  expect(after.visible).toBe(visibleBefore);
  expect(after.triangles).toBeGreaterThan(100);

  expect(consoleErrors).toEqual([]);
});


test('starts at lower quality with `quality=low` in the url', async ({ page, consoleErrors }) => {
  await startRapid(page, `${TEST_MAP}&quality=low`);
  await waitForOsmData(page);
  await waitForIdle(page);

  const quality = await page.evaluate(() => {
    const gfx = rapidContext.systems.gfx;
    return {
      highQuality: gfx.highQuality,
      resolution: gfx.pixi.renderer.resolution,
      antialias: gfx.pixi.renderer.gl.getContextAttributes().antialias
    };
  });
  expect(quality).toEqual({ highQuality: false, resolution: 1, antialias: false });

  expect(consoleErrors).toEqual([]);
});


// Antialiasing is off at a pixel ratio of 2 or more (`GraphicsSystem._quality()`), and Pixi is made
// again when the ratio changes: the window moved to another display, or the browser zoomed.
test('turns antialiasing off at a pixel ratio of 2, and makes the renderer again when the ratio changes, keeping the selection', async ({ page, consoleErrors }) => {
  await startRapid(page, TEST_MAP);
  await waitForOsmData(page);
  await waitForIdle(page);

  const quality = () => page.evaluate(() => {
    const gfx = rapidContext.systems.gfx;
    return {
      pixelRatio: devicePixelRatio,
      resolution: gfx.pixi.renderer.resolution,
      antialias: gfx.pixi.renderer.gl.getContextAttributes().antialias
    };
  });
  expect(await quality()).toEqual({ pixelRatio: 1, resolution: 1, antialias: true });

  // Select a road
  const road = await page.evaluate(() => {
    const editor = rapidContext.systems.editor;
    const graph = editor.staging.graph;
    const way = editor.intersects().find(entity => entity.type === 'way' && entity.tags.name === 'East Bennett Street');
    const [a, b] = way.nodes.slice(0, 2).map(nodeID => graph.entity(nodeID).loc);
    return { id: way.id, loc: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] };
  });
  const point = await locToPage(page, road.loc);
  await page.mouse.click(point.x, point.y);
  await expect.poll(() => page.evaluate(() => rapidContext.selectedIDs())).toEqual([road.id]);
  await waitForIdle(page);

  // The window moves to a display with twice the density
  await page.evaluate(() => {
    globalThis._statuses = [];
    rapidContext.systems.gfx.on('statuschange', status => globalThis._statuses.push(status));
  });
  const size = page.viewportSize();
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: size.width, height: size.height, deviceScaleFactor: 2, mobile: false });
  await page.waitForFunction(() => globalThis._statuses.includes('replaced'));
  await waitForIdle(page);

  expect(await quality()).toEqual({ pixelRatio: 2, resolution: 2, antialias: false });

  // Still selected, and drawn as selected, in the new renderer
  const after = await page.evaluate(wayID => {
    const gfx = rapidContext.systems.gfx;
    const feature = [...gfx.scene.layers.get('osm').features.values()].find(feature => feature.data?.id === wayID && feature.haloItems?.length);
    return {
      mode: rapidContext.mode.id,
      selected: rapidContext.selectedIDs(),
      selectClass: [...gfx.scene.getDataWithClass('select')],
      halo: feature?.haloItems.length ?? 0,
      triangles: gfx.lastRenderFrame.draw.triangles
    };
  }, road.id);
  expect(after.mode).toBe('select');
  expect(after.selected).toEqual([road.id]);
  expect(after.selectClass).toEqual([road.id]);
  expect(after.halo).toBeGreaterThan(0);
  expect(after.triangles).toBeGreaterThan(100);

  // ..and back
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: size.width, height: size.height, deviceScaleFactor: 1, mobile: false });
  await page.waitForFunction(() => globalThis._statuses.filter(status => status === 'replaced').length === 2);
  expect(await quality()).toEqual({ pixelRatio: 1, resolution: 1, antialias: true });

  expect(consoleErrors).toEqual([]);
});


// Labels along lines and areas are drawn from the characters of the label fonts (`TextRope`), and a label
// gets a texture of its own only when it has to be laid out as a whole. The atlas for those textures
// takes 64 MB on the GPU, so it shouldn't be made for a place that has no such label.
test('draws the labels of lines by character, and only a label that needs it from a texture of its own', async ({ page, consoleErrors }) => {
  await startRapid(page, TEST_MAP);
  await waitForOsmData(page);
  await waitForIdle(page);

  const ropeLabels = () => page.evaluate(() => {
    const gfx = rapidContext.systems.gfx;
    const ropes = [...gfx.scene.layers.get('labels').features.values()].filter(feature => feature.props.kind === 'rope');
    return {
      featureIDs: ropes.map(feature => feature.id),
      byCharacter: [...new Set(ropes.filter(feature => feature.display?.children.length).map(feature => feature.props.str))],
      byTexture: [...new Set(ropes.filter(feature => feature.display instanceof PIXI.MeshRope).map(feature => feature.props.str))],
      textAtlases: gfx.textureManager._atlas.text.slabs.length
    };
  });

  const before = await ropeLabels();
  expect(before.byCharacter.length).toBeGreaterThan(0);
  expect(before.byTexture).toEqual([]);
  expect(before.textAtlases).toBe(0);

  // Give one of those lines a name in letters that join.
  const name = 'شارع الملك';
  const wayID = before.featureIDs.map(id => id.match(/^osm-(w\d+)-/)?.[1]).find(Boolean);
  await page.evaluate(({ wayID, name }) => {
    const editor = rapidContext.systems.editor;
    const way = editor.staging.graph.entity(wayID);
    editor.perform(Rapid.actionChangeTags(wayID, { ...way.tags, name: name }));
    editor.commit({ annotation: 'test', selectedIDs: [] });
  }, { wayID, name });
  await expect.poll(async () => (await ropeLabels()).byTexture).toEqual([name]);
  expect((await ropeLabels()).textAtlases).toBe(1);

  expect(consoleErrors).toEqual([]);
});
