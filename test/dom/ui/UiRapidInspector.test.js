describe('UiRapidInspector', () => {
  const context = new Rapid.MockContext();
  let catalog, inspector, $container;

  context.systems = {
    formulas: new Rapid.FormulaSystem(context),
    l10n: new Rapid.LocalizationSystem(context),
    rapid: { acceptIDs: new Set(), isPoweruser: () => false }
  };

  before(() => context.systems.l10n.initAsync());

  beforeEach(() => {
    catalog = context.systems.rapid.catalog = new Map();
    $container = d3.select(document.createElement('div'));
    inspector = new Rapid.UiRapidInspector(context);
    inspector.isFeatureComplete = () => true;
  });

  afterEach(() => {
    $container.remove();
    delete context.systems.rapid.catalog;
  });

  // Adds a dataset, with a Transform of these formulas if there are any
  function addDataset(formulas) {
    const ds = new Rapid.RapidDataset(context, { id: 'roads', label: 'Roads', custom: true });
    if (formulas) {
      ds.dictionary = new Rapid.RapidDataDictionary(context);
      ds.dictionary.transforms = formulas.map((value, i) => ({ order: i, formula: value }));
    }
    catalog.set('roads', ds);
  }

  function inspect(properties) {
    inspector.datum = new Rapid.GeoJSONData(context, {
      id: '1', datasetID: 'roads', geojson: { type: 'Feature', properties: properties, geometry: { type: 'Point', coordinates: [0, 0] } }
    });
    inspector.render($container);
  }

  // The names, whether each is open, and the rows that show under it
  function shown() {
    const result = {};
    for (const node of $container.selectAll('.rule-name').nodes()) {
      const $name = d3.select(node);
      const isOpen = !$name.select('.rule-name-body').classed('hide');
      const rows = $name.selectAll('.rule-name-body .tree-row').nodes();
      result[$name.select('.rule-name-key').text()] = isOpen ? rows.map(row => {
        return `${d3.select(row).select('.tree-key').text()}: ${d3.select(row).select('.tree-value').text()}`;
      }) : null;
    }
    return result;
  }

  function click($selection) {
    $selection.node().dispatchEvent(new Event('click'));
  }

  const nameOf = name => $container.selectAll('.rule-name-key').filter(d => d.name === name);


  it('shows the source fields, numbers too, but not the empty ones', () => {
    addDataset(null);
    inspect({ NAME: 'Main St', LANES: 2, SPEED: 0, PAVED: false, PREDIR: null, SUFDIR: '' });
    assert.deepEqual(shown(), { source: ['NAME: "Main St"', 'LANES: 2', 'SPEED: 0', 'PAVED: false'] });
    assert.isTrue($container.select('.rapid-inspector-choices').empty(), 'there is nothing to accept without a Transform');
  });

  it('shows the tags that the Transform gives, above the buttons, with the source fields closed', () => {
    addDataset(['{"highway": "residential", "lanes": source.LANES}']);
    inspect({ NAME: 'Main St', LANES: 2 });
    assert.deepEqual(shown(), { source: null, tags: ['highway: "residential"', 'lanes: "2"'] });

    const sections = $container.select('.body').node().children;
    assert.deepEqual([...sections].map(node => node.className), ['feature-info', 'feature-data', 'rapid-inspector-choices']);
  });

  it('says so if the Transform gives no tags', () => {
    addDataset(['{"lanes": source.LANES}']);
    inspect({ NAME: 'Main St' });
    assert.isFalse($container.select('.no-tags').empty());

    inspect({ LANES: 2 });
    assert.isTrue($container.select('.no-tags').empty());
    assert.deepEqual(shown().tags, ['lanes: "2"']);
  });

  it('opens and closes each, and keeps them so for the next feature', () => {
    addDataset(['source']);
    inspect({ NAME: 'Main St' });
    click(nameOf('source'));
    click(nameOf('tags'));
    assert.deepEqual(shown(), { source: ['NAME: "Main St"'], tags: null });

    inspect({ NAME: 'Oak St' });
    assert.deepEqual(shown(), { source: ['NAME: "Oak St"'], tags: null });
  });

  it('opens a field that holds JSON, with every item of a list', () => {
    addDataset(null);
    inspect({ sources: '[{"dataset":"OSM"},{"dataset":"TomTom"}]' });
    assert.lengthOf(shown().source, 1);

    click($container.select('.rule-name-body .tree-name'));
    assert.deepEqual(shown().source.map(row => row.split(':')[0]), ['sources', '[0]', '[1]']);

    click($container.selectAll('.rule-name-body .tree-name').filter((d, i) => i === 2));
    assert.include(shown().source, 'dataset: "TomTom"');
  });

  it('shows the tags of OSM-like data', () => {
    addDataset(['source']);
    inspector.datum = new Rapid.OsmNode(context, { id: 'n1', tags: { highway: 'crossing' }, datasetID: 'roads' });
    inspector.render($container);
    assert.deepEqual(shown().tags, ['highway: "crossing"']);
  });
});
