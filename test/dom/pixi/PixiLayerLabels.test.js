import * as PIXI from 'pixi.js';
import { AvoidGrid } from '../../../modules/pixi/lib/AvoidGrid.ts';
import { PixiLayerLabels } from '../../../modules/pixi/PixiLayerLabels.ts';


// Labels are placed around the points and vertices. Those mark themselves in the scene's avoid
// grid as they're drawn (see `AbstractPixiFeature.updateAvoid`), and the labels layer places
// against the grid.
describe('PixiLayerLabels', () => {
  let layer, spatial, grid, hits, frees, changed;

  // A stand-in for a point feature drawn 10 px wide at [x, y] of label space.
  // (It says where it's drawn itself: a point that a batch draws has nothing in its container.)
  function pointAt(id, x, y, avoided = true) {
    const cells = avoided ? grid.cellsOf(x, y, x + 10, y + 10) : null;
    if (cells) grid.mark('avoid', cells);
    return {
      id: id, type: 'Point', style: {}, avoidCells: cells,
      container: { visible: true, renderable: true },
      labelBox: out => {
        out[0] = x;
        out[1] = y;
        out[2] = x + 10;
        out[3] = y + 10;
        return out;
      }
    };
  }

  const labelBoxes = () => spatial.getCache('labels').rbush.all().filter(item => item.contents.labelID);
  const MEASURE = { str: 'Cafe', style: 'normal', width: 40, height: 14 };

  beforeEach(() => {
    const context = new Rapid.MockContext();
    spatial = new Rapid.SpatialSystem(context);
    context.systems.spatial = spatial;
    context.getDebug = () => false;

    grid = new AvoidGrid(2);
    hits = [];
    const scene = {
      context: context,
      gfx: {},
      labelSpace: {
        avoidGrid: grid,
        offset: new PIXI.Point(0, 0),
        takeAvoidHits: () => hits.splice(0),
        numAvoidHits: 0,
        takeAvoidFrees: () => frees.splice(0),
        get numAvoidFrees() { return frees.length; },
        takeChangedFeatures: () => new Set(changed.splice(0)),
        get numChangedFeatures() { return changed.length; }
      },
      features: new Map()
    };
    frees = [];
    changed = [];

    // (The constructor installs a bitmap font, which needs a canvas that draws text.)
    const install = PIXI.BitmapFontManager.install;
    PIXI.BitmapFontManager.install = () => {};
    try {
      layer = new PixiLayerLabels(scene);
    } finally {
      PIXI.BitmapFontManager.install = install;
    }
  });

  describe('getLabelFont', () => {
    let installed;
    const install = PIXI.BitmapFontManager.install;

    beforeEach(() => {
      installed = [];
      PIXI.BitmapFontManager.install = options => { installed.push(options.name); };
    });
    afterEach(() => {
      PIXI.BitmapFontManager.install = install;
    });

    it('gives the font for a label, and makes the italic one when it\'s first needed', () => {
      const normal = layer.getLabelFont('Main Street', 'normal');
      assert.strictEqual(normal.textStyle.fontFamily, 'label-normal');
      assert.deepEqual(installed, []);

      const italic = layer.getLabelFont('Main Park', 'italic');
      assert.strictEqual(italic.textStyle.fontFamily, 'label-italic');
      assert.strictEqual(layer.getLabelFont('Other Park', 'italic'), italic);
      assert.deepEqual(installed, ['label-italic']);
    });

    it('gives none for a label that needs a texture of its own', () => {
      assert.isNull(layer.getLabelFont('شارع الملك', 'normal'));
      assert.isNull(layer.getLabelFont('حديقة الملك', 'italic'));
      assert.deepEqual(installed, []);
    });
  });


  describe('placeTextLabel', () => {
    it('places a point\'s label next to the point, though the point itself is something to avoid', () => {
      const point = pointAt('osm-n1', 100, 100);
      layer.placeTextLabel(point, MEASURE);

      const [box] = labelBoxes();
      assert.isOk(box);
      assert.closeTo(box.minX, 111, 1.5);                 // to the right of it
      assert.isTrue(grid.isTaken('label', box.contents.cells));
      assert.isTrue(grid.isTaken('avoid', point.avoidCells));    // and the point is marked again
    });

    it('keeps the label off the other points around it', () => {
      const point = pointAt('osm-n1', 100, 100);
      pointAt('osm-n2', 120, 95);                         // where the label would go: to the right
      layer.placeTextLabel(point, MEASURE);

      const [box] = labelBoxes();
      assert.isOk(box);
      assert.isFalse(grid.isTaken('avoid', box.contents.cells));
      assert.isFalse(box.minX > 110 && box.minY < 106 && box.maxY > 94 && box.minX < 131);   // not over n2
    });

    it('places no label where every place around the point is taken', () => {
      const point = pointAt('osm-n1', 100, 100);
      grid.mark('avoid', grid.cellsOf(0, 0, 300, 98));
      grid.mark('avoid', grid.cellsOf(0, 112, 300, 300));
      grid.mark('avoid', grid.cellsOf(0, 0, 98, 300));
      grid.mark('avoid', grid.cellsOf(112, 0, 300, 300));
      layer.placeTextLabel(point, MEASURE);
      assert.lengthOf(labelBoxes(), 0);
    });

    it('places no label for a point that draws nothing', () => {
      const point = pointAt('osm-n1', 100, 100, false);
      point.labelBox = () => null;
      layer.placeTextLabel(point, MEASURE);
      assert.lengthOf(labelBoxes(), 0);
    });

    it('keeps two labels off each other', () => {
      layer.placeTextLabel(pointAt('osm-n1', 100, 100, false), MEASURE);
      layer.placeTextLabel(pointAt('osm-n2', 100, 104, false), MEASURE);
      const [a, b] = labelBoxes();
      assert.isOk(b);
      const overlap = a.minX < b.maxX && a.maxX > b.minX && a.minY < b.maxY && a.maxY > b.minY;
      assert.isFalse(overlap);
    });
  });

  // Labels go along the part of a line that's in the placement area. The rest is looked at when
  // the view gets there.
  describe('placeRopeLabel', () => {
    const line = { id: 'osm-w1', type: 'LineString', style: {}, container: { visible: true, renderable: true } };
    const labelXs = () => [...layer._placeholders.values()].map(props => props.coords[0][0]).sort((a, b) => a - b);

    // Makes the cull box, and so the placement area, go from `minX` to `maxX`
    function moveTo(minX, maxX) {
      layer.scene.labelSpace.worldToLabel = (x, y, out) => { out[0] = x; out[1] = y; return out; };
      layer._followCullBox({ min: [minX, -500], max: [maxX, 500] });
    }

    it('looks only at the part of a long line that\'s in the area', () => {
      let asked = 0;
      const isTaken = grid.isTaken;
      grid.isTaken = (...args) => { asked++; return isTaken.apply(grid, args); };
      moveTo(5e6, 5e6 + 2000);
      layer.placeRopeLabel(line, MEASURE, [[0, 0], [1e7, 0]]);

      assert.isBelow(asked, 200);      // (the whole line has 555,555 places to look at)
      const xs = labelXs();
      assert.isNotEmpty(xs);
      assert.isAbove(xs[0], 5e6 - 400);
      assert.isBelow(xs.at(-1), 5e6 + 2400);
      assert.isTrue(layer._partlyPlaced.has('osm-w1'));
    });

    it('goes on with the line when the area moves, and puts labels where one pass would', () => {
      const coords = [[0, 0], [6000, 0]];
      layer.placeRopeLabel(line, MEASURE, coords);      // (no area: the whole line)
      const expected = labelXs();
      assert.isAbove(expected.length, 10);
      assert.isFalse(layer._partlyPlaced.has('osm-w1'));
      layer.resetFeature('osm-w1');
      assert.isEmpty(labelXs());

      moveTo(2000, 3000);
      layer.placeRopeLabel(line, MEASURE, coords);
      const first = labelXs();
      assert.isBelow(first.length, expected.length);

      for (const [minX, maxX] of [[2500, 3500], [4500, 6500], [-500, 1500], [1000, 5000]]) {
        layer._queue.clear();
        moveTo(minX, maxX);
        assert.isTrue(layer._queue.has('osm-w1'));
        layer._placeMore(line);
      }
      const all = labelXs();
      assert.deepEqual(all, expected);
      assert.includeMembers(all, first);                // the labels it had stayed
      assert.isFalse(layer._partlyPlaced.has('osm-w1'));
    });

    it('has nothing more to do where the area has been', () => {
      moveTo(2000, 3000);
      layer.placeRopeLabel(line, MEASURE, [[0, 0], [1e7, 0]]);
      moveTo(4000, 5000);
      layer._placeMore(line);
      layer._queue.clear();
      moveTo(2100, 2900);
      assert.isFalse(layer._queue.has('osm-w1'));
    });

    it('keeps its labels off each other when something is in the way, whatever the order', () => {
      for (let x = 130; x < 6000; x += 370) {
        grid.mark('avoid', grid.cellsOf(x, -5, x + 10, 5));
      }
      moveTo(2000, 3000);
      layer.placeRopeLabel(line, MEASURE, [[0, 0], [6000, 0]]);
      for (const minX of [2400, 1700, 3100, 900, 0, 4000, 5000]) {
        moveTo(minX, minX + 1000);
        layer._placeMore(line);
      }
      assert.isFalse(layer._partlyPlaced.has('osm-w1'));

      const boxes = labelBoxes().sort((a, b) => a.minX - b.minX);
      assert.isAbove(layer._placeholders.size, 10);
      for (let i = 1; i < boxes.length; i++) {
        assert.isAtLeast(boxes[i].minX, boxes[i - 1].maxX);
      }
    });

    it('waits for room only in the part that it looked at', () => {
      grid.mark('avoid', grid.cellsOf(2000, -20, 3000, 20));
      moveTo(2200, 2400);
      const coords = [[0, 0], [6000, 0]];
      layer._didPlace = false;
      layer.placeRopeLabel(line, MEASURE, coords);
      assert.isFalse(layer._didPlace);
      layer._noteUnplaced('osm-w1', coords);
      assert.deepEqual(layer._unplaced.get('osm-w1'), [2200, 0, 2400, 0]);

      moveTo(4000, 5000);                               // there's room here
      layer._placeMore(line);
      assert.isFalse(layer._unplaced.has('osm-w1'));
    });
  });


  describe('resetFeature', () => {
    it('frees the cells that the feature\'s label had marked', () => {
      const point = pointAt('osm-n1', 100, 100, false);
      layer._labeled.add('osm-n1');
      layer.placeTextLabel(point, MEASURE);
      const cells = labelBoxes()[0].contents.cells;

      layer.resetFeature('osm-n1');
      assert.lengthOf(labelBoxes(), 0);
      assert.isFalse(grid.isTaken('label', cells));
      assert.isFalse(layer._labeled.has('osm-n1'));       // to be labeled again
    });
  });

  // A tile arrives, or a way is selected and gets vertices: something is drawn where a label is.
  describe('resolveAvoidHits', () => {
    it('takes back the label that something was drawn over, and no other', () => {
      layer.placeTextLabel(pointAt('osm-n1', 100, 100, false), MEASURE);
      layer.placeTextLabel(pointAt('osm-n2', 100, 300, false), MEASURE);
      layer._labeled.add('osm-n1').add('osm-n2');
      const [first] = labelBoxes().filter(item => item.contents.featureID === 'osm-n1');

      hits.push(grid.cellsOf(first.minX + 4, first.minY + 2, first.minX + 12, first.maxY - 2));   // a pin lands on it
      layer.resolveAvoidHits();
      assert.deepEqual(labelBoxes().map(item => item.contents.featureID), ['osm-n2']);
      assert.isFalse(layer._labeled.has('osm-n1'));
      assert.isTrue(layer._labeled.has('osm-n2'));
    });
  });

  // A feature is only looked at again when it changes, so one that found no room has to be told
  // when room is made.
  describe('_retryUnplaced', () => {
    it('tries a feature again when what was in its way is gone, and leaves the others', () => {
      layer._labeled.add('osm-w1').add('osm-w2');
      layer._unplaced.set('osm-w1', [100, 100, 300, 120]);
      layer._unplaced.set('osm-w2', [100, 500, 300, 520]);

      frees.push(grid.cellsOf(200, 104, 210, 114));        // a vertex along w1 is hidden
      layer._retryUnplaced();
      assert.isTrue(layer._pending.has('osm-w1'));
      assert.isFalse(layer._labeled.has('osm-w1'));
      assert.isFalse(layer._unplaced.has('osm-w1'));
      assert.isFalse(layer._pending.has('osm-w2'));
      assert.isTrue(layer._unplaced.has('osm-w2'));
    });

    it('takes away the debug boxes of the last try, so that they don\'t pile up', () => {
      layer.context.getDebug = () => true;
      const line = { id: 'osm-w1', type: 'LineString', style: {}, container: { visible: true, renderable: true } };
      const coords = [[0, 100], [300, 100]];
      const inTheWay = grid.cellsOf(0, 90, 300, 110);
      grid.mark('avoid', inTheWay);
      layer.placeRopeLabel(line, MEASURE, coords);
      layer._noteUnplaced('osm-w1', coords);
      const debugBoxes = () => spatial.getCache('labels-debug').rbush.all();
      assert.isNotEmpty(debugBoxes());

      grid.unmark('avoid', inTheWay);
      frees.push(inTheWay);
      layer._retryUnplaced();
      assert.isEmpty(debugBoxes());
      assert.isTrue(layer._pending.has('osm-w1'));
    });

    it('tries a feature again where a label was taken away', () => {
      layer.placeTextLabel(pointAt('osm-n1', 100, 100, false), MEASURE);
      layer._labeled.add('osm-n1').add('osm-w1');
      layer._unplaced.set('osm-w1', [0, 90, 400, 130]);

      layer.resetFeature('osm-n1');
      layer._pending.clear();
      layer._retryUnplaced();
      assert.isTrue(layer._pending.has('osm-w1'));
    });

    // A feature can change after the layer placed this frame's labels (drawn in the scene's catch-up
    // after every layer, or hidden by a deferred cull): another frame has to come to look at it.
    it('asks for a frame while a feature changed since it last looked', () => {
      assert.strictEqual(layer.numWaiting, 0);
      changed.push('osm-n1');
      assert.strictEqual(layer.numWaiting, 1);
    });

    it('asks for a frame while room was made and something waits for it', () => {
      assert.strictEqual(layer.numWaiting, 0);
      frees.push(grid.cellsOf(200, 104, 210, 114));
      assert.strictEqual(layer.numWaiting, 0);             // nothing is waiting for room
      layer._unplaced.set('osm-w1', [100, 100, 300, 120]);
      assert.strictEqual(layer.numWaiting, 1);
    });
  });

  // With the layer off, or the view zoomed out too far, no label is placed. What the scene
  // notes about labels meanwhile must not count as placement that's waiting: the layer would
  // ask for a frame after every frame, forever (a pan with labels off did that).
  describe('while no labels are shown', () => {
    const FRAME = { time: 0 };
    let resets;

    beforeEach(() => {
      resets = 0;
      layer.reset = () => {
        resets++;
        layer._unplaced.clear();
      };
      layer.labelContainer = { visible: true };
      layer.debugContainer = { visible: true };
      layer._enabled = false;
    });

    it('forgets what was placed, once, and hides the labels', () => {
      layer._unplaced.set('osm-w1', [100, 100, 300, 120]);
      layer.render(FRAME, { transform: { zoom: 17 } });
      layer.render(FRAME, { transform: { zoom: 17 } });
      assert.strictEqual(resets, 1);
      assert.isFalse(layer.labelContainer.visible);
      assert.strictEqual(layer._unplaced.size, 0);
    });

    it('waits for nothing, whatever is drawn over a label or makes room for one meanwhile', () => {
      layer.render(FRAME, { transform: { zoom: 17 } });
      changed.push('osm-n1');                                     // a feature changed meanwhile
      layer._unplaced.set('osm-w1', [100, 100, 300, 120]);       // (if anything were still remembered)
      frees.push(grid.cellsOf(200, 104, 210, 114));
      hits.push(grid.cellsOf(200, 104, 210, 114));
      layer.scene.labelSpace.numAvoidHits = 1;
      assert.strictEqual(layer.numWaiting, 1);

      layer.scene.labelSpace.numAvoidHits = 0;      // (the stand-in label space's count doesn't follow its list)
      layer.render(FRAME, { transform: { zoom: 17 } });
      assert.lengthOf(frees, 0);
      assert.lengthOf(hits, 0);
      assert.lengthOf(changed, 0);
      assert.strictEqual(layer.numWaiting, 0);
    });

    it('does the same when the view is zoomed out too far for labels', () => {
      layer._enabled = true;
      frees.push(grid.cellsOf(200, 104, 210, 114));
      layer.render(FRAME, { transform: { zoom: 11 } });
      assert.strictEqual(resets, 1);
      assert.lengthOf(frees, 0);
    });
  });

  describe('labelPoints', () => {
    it('remembers a point that got no room for its label', () => {
      layer.measureLabel = () => MEASURE;
      layer.scene.labelSpace.worldToLabel = (x, y, out) => { out[0] = 105; out[1] = 105; return out; };
      grid.mark('avoid', grid.cellsOf(0, 0, 400, 400));    // everything around it is taken
      const point = pointAt('osm-n1', 100, 100);
      point.label = 'Cafe';
      point.geometry = { world: { origin: [0, 0] } };
      point.container.position = { y: 0 };

      layer.labelPoints([point]);
      assert.lengthOf(labelBoxes(), 0);
      assert.isTrue(layer._unplaced.has('osm-n1'));
    });
  });

  // A line's label runs along it, if the line takes enough room on screen. That's worked out
  // from the line's points and width, and from where `origin` puts the world on screen: a line
  // that's drawn in a batch has nothing in its container, and the container isn't in the scene.
  describe('labelLines', () => {
    // A stand-in for a line feature along x, `length` world units long, starting at [1100, 2100]
    // in the world, hit `hitReach` pixels from its geometry, of the given road class
    function lineOf(id, length, hitReach, roadClass = 0) {
      const container = new PIXI.Container();    // nothing in it, and it has no parent
      container.position.set(1000, 2000);
      container.zIndex = roadClass + 0.5;
      return {
        id: id, type: 'LineString', label: 'Main Street', hitReach: hitReach,
        geometry: { local: { flat: [[100, 100, 100 + length, 100]] } },
        container: container
      };
    }

    let placed, coords;
    beforeEach(() => {
      placed = [];
      coords = new Map();
      layer.gfx.origin = new PIXI.Container();    // world units are pixels
      layer.measureLabel = () => MEASURE;
      layer.placeRopeLabel = (feature, measurement, labelCoords) => {
        placed.push(feature.id);
        coords.set(feature.id, labelCoords);
      };
    });

    it('puts the label along where the line is on screen, wherever its container is', () => {
      layer.gfx.origin.position.set(-1000, -2000);
      layer.gfx.origin.scale.set(2);
      layer.labelLines([lineOf('line', 50, 0)]);
      assert.deepEqual(coords.get('line'), [[1200, 2200], [1300, 2200]]);    // (world - 500, -1000) × 2
    });

    it('labels the lines of the more important roads first', () => {
      layer.labelLines([lineOf('footway', 50, 0, -20), lineOf('motorway', 50, 0, 0), lineOf('residential', 50, 0, -9)]);
      assert.deepEqual(placed, ['motorway', 'residential', 'footway']);
    });

    it('labels a line that\'s 40 pixels long or more, and not a shorter one', () => {
      layer.labelLines([lineOf('long', 40, 0), lineOf('short', 39, 0)]);
      assert.deepEqual(placed, ['long']);
    });

    it('counts the line\'s width: a line is hit 5 pixels beyond its casing', () => {
      layer.labelLines([lineOf('wide', 34, 8), lineOf('narrow', 34, 6)]);    // casings of 6 and 2 pixels
      assert.deepEqual(placed, ['wide']);
    });

    it('doesn\'t label a hidden line, or one without a label', () => {
      const hidden = lineOf('hidden', 100, 0);
      hidden.container.visible = false;
      const unnamed = lineOf('unnamed', 100, 0);
      unnamed.label = null;
      layer.labelLines([hidden, unnamed]);
      assert.deepEqual(placed, []);
    });
  });


  describe('labelPolygons', () => {
    // A stand-in for a polygon feature: a rectangle `width` by `height`, with its corner at
    // [100, 100] of the world, which is also where it is in label space here. Its container
    // has nothing in it and isn't in the scene, as when batches draw the polygon.
    function polygonOf(id, width, height) {
      const container = new PIXI.Container();
      container.position.set(100, 100);
      return {
        id: id, type: 'Polygon', label: 'Park', style: {},
        geometry: { local: { flat: [[0, 0, width, 0, width, height, 0, height, 0, 0]] } },
        container: container
      };
    }

    let paths;
    beforeEach(() => {
      paths = [];
      layer.gfx.origin = new PIXI.Container();    // world units are pixels
      layer.measureLabel = () => MEASURE;
      layer.placeRopeLabel = (feature, measurement, coords) => { paths.push(coords); layer._didPlace = true; };
    });

    it('runs a large polygon\'s label along the inside of its outer ring, 12 pixels in', () => {
      layer.labelPolygons([polygonOf('osm-w1', 800, 700)]);
      assert.lengthOf(paths, 1);
      const path = paths[0];
      const xs = path.map(coord => coord[0]);
      const ys = path.map(coord => coord[1]);
      assert.closeTo(Math.min(...xs), 112, 1e-6);
      assert.closeTo(Math.max(...xs), 888, 1e-6);
      assert.closeTo(Math.min(...ys), 112, 1e-6);
      assert.closeTo(Math.max(...ys), 788, 1e-6);
      assert.deepEqual(path.at(-1), path[0]);    // it's a ring
      assert.lengthOf(path, 5);
    });

    it('does the same whichever way the ring goes around', () => {
      const polygon = polygonOf('osm-w1', 800, 700);
      polygon.geometry.local.flat[0] = [0, 0, 0, 700, 800, 700, 800, 0, 0, 0];   // the other way around
      layer.labelPolygons([polygon]);
      const xs = paths[0].map(coord => coord[0]);
      assert.closeTo(Math.min(...xs), 112, 1e-6);
      assert.closeTo(Math.max(...xs), 888, 1e-6);
    });

    it('gives no label to a polygon under 600 pixels both ways', () => {
      layer.labelPolygons([polygonOf('osm-w1', 500, 400)]);
      assert.lengthOf(paths, 0);
    });
  });

  // Labels are placed over several frames: each frame takes what it has time for from the queue.
  describe('_placeQueued', () => {
    const viewBox = new Rapid.Extent([0, 0], [100, 100]);

    // 30 points in view and 30 outside it, all ready for a label, queued with the outside ones first
    function queuePoints() {
      layer.measureLabel = () => MEASURE;
      for (const where of ['out', 'in']) {
        for (let i = 0; i < 30; i++) {
          const point = pointAt(`osm-${where}${i}`, i * 200, (where === 'in') ? 0 : 5000, false);
          const at = (where === 'in') ? [50, 50] : [500, 500];
          point.label = 'Cafe';
          point.visible = true;
          point.dirty = false;
          point.geometry = { world: { extent: new Rapid.Extent(at, at) } };
          point.container.position = { y: i };
          layer.scene.features.set(point.id, point);
          layer._queue.add(point.id);
        }
      }
    }
    const tried = where => [...layer._labeled].filter(id => id.startsWith(`osm-${where}`)).length;

    it('places the features in view first, and stops after a minimum when the frame is out of time', () => {
      queuePoints();
      let n = 0;     // (out of time, a frame lets work go on for a moment: here, for 25 features)
      const done = layer._placeQueued(layer._queue, { viewBox: viewBox, hasTime: () => false, mayGoOn: () => n++ < 25 }, false);
      assert.isFalse(done);
      assert.strictEqual(tried('in'), 25);
      assert.strictEqual(tried('out'), 0);
      assert.strictEqual(layer._queue.size, 35);           // the rest waits for the next frame
    });

    it('goes on to the features outside the view while there is time', () => {
      queuePoints();
      const done = layer._placeQueued(layer._queue, { viewBox: viewBox, hasTime: () => true, mayGoOn: () => true }, false);
      assert.isTrue(done);
      assert.strictEqual(tried('in'), 30);
      assert.strictEqual(tried('out'), 30);
      assert.strictEqual(layer._queue.size, 0);
    });

    it('places all it was given when forced, whatever the time', () => {
      queuePoints();
      const done = layer._placeQueued(['osm-in0', 'osm-out0'], { viewBox: viewBox, hasTime: () => false }, true);
      assert.isTrue(done);
      assert.strictEqual(layer._labeled.size, 2);
      assert.strictEqual(layer._queue.size, 58);
    });

    it('drops a feature that is gone or waiting to be drawn again, without trying it', () => {
      queuePoints();
      layer.scene.features.get('osm-in0').dirty = true;
      layer.scene.features.delete('osm-in1');
      layer._placeQueued(layer._queue, { viewBox: viewBox, hasTime: () => true, mayGoOn: () => true }, false);
      assert.isFalse(layer._labeled.has('osm-in0'));
      assert.isFalse(layer._labeled.has('osm-in1'));
      assert.strictEqual(layer._queue.size, 0);
    });
  });
});
