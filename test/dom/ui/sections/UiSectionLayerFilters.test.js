describe('UiSectionLayerFilters', () => {
  const context = new Rapid.MockContext();
  let $container, filters, section;

  context.systems = {
    formulas: new Rapid.FormulaSystem(context),
    l10n: new Rapid.LocalizationSystem(context)
  };

  before(() => context.systems.l10n.initAsync());

  beforeEach(async () => {
    const graph = new Rapid.Graph(context);
    context.systems.editor = {
      initAsync: () => Promise.resolve(),
      on: () => {},
      off: () => {},
      staging: { graph: graph },
      intersects: () => []
    };
    filters = context.systems.filters = new Rapid.FilterSystem(context);
    await filters.initAsync();

    context.$container = $container = d3.select('body').append('div');
    section = new Rapid.UiSectionLayerFilters(context);
    section.render($container);
  });

  afterEach(() => {
    $container.remove();
    context.$container = d3.select(null);
  });

  const click = selector => $container.select(selector).node().dispatchEvent(new Event('click'));
  const value = selector => $container.select(selector).property('value');

  function type(selector, value) {
    const node = $container.select(selector).node();
    node.value = value;
    node.dispatchEvent(new Event('change'));
  }


  it('has a heading, and one range that is open', () => {
    assert.strictEqual($container.selectAll('.hide-toggle').size(), 1);
    assert.strictEqual($container.selectAll('.range-filter-row').size(), 1);
    assert.strictEqual(value('.range-filter-min'), '');
    assert.strictEqual(value('.range-filter-max'), '');
    assert.isTrue($container.select('.range-filter-clear').classed('disabled'));
  });

  it('the buttons start at 0, then move the range up and down', () => {
    click('.range-filter-step.up');
    assert.deepEqual([value('.range-filter-min'), value('.range-filter-max')], ['0', '0']);
    click('.range-filter-step.up');
    assert.deepEqual([value('.range-filter-min'), value('.range-filter-max')], ['1', '1']);
    click('.range-filter-step.down');
    click('.range-filter-step.down');
    assert.deepEqual(filters.getLevelRange('height'), { min: -1, max: -1 });
  });

  it('typing in a field sets that end, emptying it opens it, and the link opens both', () => {
    type('.range-filter-max', '3');
    assert.deepEqual(filters.getLevelRange('height'), { min: null, max: 3 });
    type('.range-filter-min', '5');
    assert.deepEqual([value('.range-filter-min'), value('.range-filter-max')], ['5', '5']);
    type('.range-filter-max', '');
    assert.deepEqual(filters.getLevelRange('height'), { min: 5, max: null });

    click('.range-filter-clear');
    assert.deepEqual(filters.activeLevelIDs, []);
    assert.strictEqual(value('.range-filter-min'), '');
  });

  it('has a row for each when level and layer are separate', () => {
    click('.range-filter-step.up');
    $container.selectAll('.level-filter-modes input').filter(d => d === 'separate').node().dispatchEvent(new Event('change'));

    assert.strictEqual($container.selectAll('.range-filter-row').size(), 2);
    assert.strictEqual(value('.range-filter-row-level .range-filter-min'), '0', 'what was set stays, for levels');
    assert.strictEqual(value('.range-filter-row-layer .range-filter-min'), '');
    click('.range-filter-row-layer .down');
    assert.deepEqual(filters.getLevelRange('layer'), { min: 0, max: 0 });
  });
});
