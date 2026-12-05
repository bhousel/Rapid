describe('UiMeasurementCard', () => {
  let $container;

  beforeEach(() => {
    $container = d3.select('body').append('div');
  });

  afterEach(() => {
    $container.remove();
  });


  function makeContext(graph, selectedIDs) {
    const context = new Rapid.MockContext();
    context.systems.editor = { staging: { graph: graph } };
    context.systems.gfx = { on: () => {} };
    context.systems.keyboard = { global: { on: () => {}, off: () => {} } };
    context.systems.l10n = {
      isMetric: true,
      localeCode: 'en',
      on: () => {},
      t: key => key,
      displayArea: val => String(val),
      displayLength: val => String(val),
      dmsCoordinatePair: loc => String(loc),
      decimalCoordinatePair: loc => String(loc)
    };
    context.selectedIDs = () => selectedIDs;
    context.selectedData = () => new Map();
    return context;
  }


  it('does not rewind the memoized GeoJSON of the selected way', () => {
    const context = new Rapid.MockContext();
    // Counterclockwise ring, so rewinding it (outer ring clockwise) would reverse it
    const graph = new Rapid.Graph(context, [
      new Rapid.OsmNode(context, { id: 'n1', loc: [0, 0] }),
      new Rapid.OsmNode(context, { id: 'n2', loc: [0.001, 0] }),
      new Rapid.OsmNode(context, { id: 'n3', loc: [0.001, 0.001] }),
      new Rapid.OsmNode(context, { id: 'n4', loc: [0, 0.001] }),
      new Rapid.OsmWay(context, { id: 'w1', nodes: ['n1', 'n2', 'n3', 'n4', 'n1'], tags: { area: 'yes' } })
    ]);
    const way = graph.entity('w1');
    const before = structuredClone(way.asGeoJSON(graph));

    const card = new Rapid.UiMeasurementCard(makeContext(graph, ['w1']));
    card._isVisible = true;
    card.render($container);

    assert.deepEqual(way.asGeoJSON(graph), before);
    assert.isNotEmpty($container.selectAll('.card-content li').nodes());
  });


  function itemText($container, key) {
    const li = $container.selectAll('.card-content li').nodes()
      .find(node => node.firstChild.textContent === `info_panels.measurement.${key}:`);
    return li ? Array.from(li.querySelectorAll('span'), span => span.textContent) : null;
  }

  function makeData(context, id, geometry) {
    return new Rapid.GeoJSONData(context, {
      id: id,
      datasetID: 'test',
      geojson: { type: 'Feature', properties: {}, geometry: geometry }
    });
  }


  it('measures a line of a dataset', () => {
    const graph = new Rapid.Graph(new Rapid.MockContext());
    const context = makeContext(graph, ['test:1']);
    // 0.001° of latitude is about 111 m
    const line = makeData(context, 'test:1', { type: 'LineString', coordinates: [[0, 0], [0, 0.0005], [0, 0.001]] });
    context.selectedData = () => new Map([['test:1', line]]);

    const card = new Rapid.UiMeasurementCard(context);
    card._isVisible = true;
    card.render($container);

    assert.equal($container.select('.measurement-heading').text(), 'test:1');
    assert.deepEqual(itemText($container, 'geometry'), ['geometry.line']);
    assert.deepEqual(itemText($container, 'points'), ['3']);
    assert.closeTo(Number(itemText($container, 'length')[0]), 111.2, 0.5);
    assert.isNull(itemText($container, 'area'));
  });


  it('measures an area of a dataset, wound either way', () => {
    const graph = new Rapid.Graph(new Rapid.MockContext());
    const context = makeContext(graph, ['test:1']);
    // Counterclockwise: D3 would measure the rest of the globe, unless it's rewound
    const ring = [[0, 0], [0.0001, 0], [0.0001, 0.0001], [0, 0.0001], [0, 0]];
    const polygon = makeData(context, 'test:1', { type: 'Polygon', coordinates: [ring] });
    context.selectedData = () => new Map([['test:1', polygon]]);

    const card = new Rapid.UiMeasurementCard(context);
    card._isVisible = true;
    card.render($container);

    assert.deepEqual(itemText($container, 'geometry'), ['info_panels.measurement.closed_area']);
    assert.deepEqual(itemText($container, 'points'), ['4']);
    assert.closeTo(Number(itemText($container, 'area')[0]), 123.6, 1);    // 11.1 m by 11.1 m
    assert.closeTo(Number(itemText($container, 'perimeter')[0]), 44.5, 0.5);
    assert.deepEqual(polygon.props.geojson.geometry.coordinates[0], ring);   // not rewound in place
  });


  it('measures the distance between a point of a dataset and an OSM node', () => {
    const graph = new Rapid.Graph(new Rapid.MockContext(), [
      new Rapid.OsmNode(new Rapid.MockContext(), { id: 'n1', loc: [0, 0] })
    ]);
    const context = makeContext(graph, ['n1', 'test:1']);
    const point = makeData(context, 'test:1', { type: 'Point', coordinates: [0, 0.001] });
    context.selectedData = () => new Map([['test:1', point]]);

    const card = new Rapid.UiMeasurementCard(context);
    card._isVisible = true;
    card.render($container);

    assert.equal($container.select('.measurement-heading').text(), 'info_panels.selected');
    assert.closeTo(Number(itemText($container, 'distance')[0]), 111.2, 0.5);
  });

});
