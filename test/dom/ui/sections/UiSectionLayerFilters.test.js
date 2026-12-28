describe('UiSectionLayerFilters', () => {
  const context = new Rapid.MockContext();
  let $container, filters, section;

  context.systems = {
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
    assert.strictEqual($container.selectAll('.level-filter-row').size(), 1);
    assert.strictEqual(value('.level-filter-min'), '');
    assert.strictEqual(value('.level-filter-max'), '');
    assert.isTrue($container.select('.level-filter-clear').classed('disabled'));
  });

  it('the buttons start at 0, then move the range up and down', () => {
    click('.level-filter-step.up');
    assert.deepEqual([value('.level-filter-min'), value('.level-filter-max')], ['0', '0']);
    click('.level-filter-step.up');
    assert.deepEqual([value('.level-filter-min'), value('.level-filter-max')], ['1', '1']);
    click('.level-filter-step.down');
    click('.level-filter-step.down');
    assert.deepEqual(filters.getRange('height'), { min: -1, max: -1 });
  });

  it('typing in a field sets that end, emptying it opens it, and the link opens both', () => {
    type('.level-filter-max', '3');
    assert.deepEqual(filters.getRange('height'), { min: null, max: 3 });
    type('.level-filter-min', '5');
    assert.deepEqual([value('.level-filter-min'), value('.level-filter-max')], ['5', '5']);
    type('.level-filter-max', '');
    assert.deepEqual(filters.getRange('height'), { min: 5, max: null });

    click('.level-filter-clear');
    assert.deepEqual(filters.activeRangeIDs, []);
    assert.strictEqual(value('.level-filter-min'), '');
  });

  it('has a row for each when level and layer are separate', () => {
    click('.level-filter-step.up');
    $container.selectAll('.level-filter-modes input').filter(d => d === 'separate').node().dispatchEvent(new Event('change'));

    assert.strictEqual($container.selectAll('.level-filter-row').size(), 2);
    assert.strictEqual(value('.level-filter-row-level .level-filter-min'), '0', 'what was set stays, for levels');
    assert.strictEqual(value('.level-filter-row-layer .level-filter-min'), '');
    click('.level-filter-row-layer .down');
    assert.deepEqual(filters.getRange('layer'), { min: 0, max: 0 });
  });
});
