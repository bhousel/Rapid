describe('UiFilterStatus', () => {
  const context = new Rapid.MockContext();
  let $container, filters, status;

  context.systems = {
    formulas: new Rapid.FormulaSystem(context),
    gfx:  { on: () => {}, immediateRedraw: () => {} },
    l10n: new Rapid.LocalizationSystem(context)
  };

  before(() => context.systems.l10n.initAsync());

  const node = (id, tags) => new Rapid.OsmNode(context, { id: id, loc: [0, 0], tags: tags, version: 1 });

  beforeEach(async () => {
    context.systems.editor = {
      initAsync: () => Promise.resolve(),
      on: () => {},
      off: () => {},
      staging: { graph: new Rapid.Graph(context) },
      intersects: () => []
    };
    filters = context.systems.filters = new Rapid.FilterSystem(context);
    await filters.initAsync();
    filters.enableAll();

    context.$container = $container = d3.select('body').append('div');
    status = new Rapid.UiFilterStatus(context);
    status.render($container);
  });

  afterEach(() => {
    $container.remove();
    context.$container = d3.select(null);
  });

  // Filters these features, and gives the chips that are shown, as [id, text]
  function chips(entities = []) {
    filters.filterScene(entities, new Rapid.Graph(context, entities));
    status.render();
    return $container.selectAll('.chip').nodes()
      .map(chip => [d3.select(chip).datum().id, chip.querySelector('.count').textContent]);
  }


  it('shows nothing while nothing is filtered', () => {
    assert.deepEqual(chips([node('a', { shop: 'yes' })]), []);
    assert.isTrue($container.select('.filter-info').classed('hide'));
  });

  it('has a chip for the features, the levels and the dates, in that order', () => {
    const entities = [node('a', { shop: 'yes' }), node('b', { shop: 'yes', level: '1', end_date: '1900' }), node('c', { shop: 'yes', level: '1' })];
    filters.setDateRange({ min: '1939', max: '1945' });
    assert.deepEqual(chips(entities), [['features', '1'], ['dates', '1939 – 1945']]);
    filters.setLevelRange('height', { min: 1, max: 1 });
    assert.deepEqual(chips(entities), [['features', '2'], ['levels', '1'], ['dates', '1939 – 1945']]);
    assert.isTrue($container.select('.chip-levels').selectAll('.icon-pinhead-triangles_up_down').size() === 1);
    assert.isTrue($container.select('.chip-dates').selectAll('.icon-pinhead-calendar').size() === 1);

    filters.setDateRange({ min: null, max: null });
    filters.clearLevels();
    filters.disable('others');   // (no schema is loaded, so that's all of them)
    assert.deepEqual(chips(entities), [['features', '3']]);
  });

  it('shows the ranges even if they hide nothing', () => {
    filters.setLevelRange('height', { min: -1, max: 2 });
    assert.deepEqual(chips(), [['levels', '−1 – 2']]);
    assert.isFalse($container.select('.filter-info').classed('hide'));
  });

  it('names the ranges when there is one for layers', () => {
    const t = (...args) => context.systems.l10n.t(...args);   // (no strings are loaded: it gives the key)
    filters.levelMode = 'separate';
    filters.setLevelRange('level', { min: 1, max: 1 });
    assert.deepEqual(chips(), [['levels', '1']]);
    filters.setLevelRange('layer', { min: 0, max: 0 });
    const text = ['level', 'layer'].map(id => t(`filters.levels.status.${id}`, { range: filters.displayLevelRange(id) })).join(', ');
    assert.deepEqual(chips(), [['levels', text]]);
  });
});
