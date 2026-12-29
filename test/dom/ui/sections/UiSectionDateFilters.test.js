describe('UiSectionDateFilters', () => {
  const context = new Rapid.MockContext();
  let $container, filters, section;

  context.systems = {
    formulas: new Rapid.FormulaSystem(context),
    l10n: new Rapid.LocalizationSystem(context)
  };

  before(() => context.systems.l10n.initAsync());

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

    context.$container = $container = d3.select('body').append('div');
    section = new Rapid.UiSectionDateFilters(context);
    section.render($container);
  });

  afterEach(() => {
    $container.remove();
    context.$container = d3.select(null);
  });

  const value = selector => $container.select(selector).property('value');

  function type(selector, value) {
    const node = $container.select(selector).node();
    node.value = value;
    node.dispatchEvent(new Event('change'));
  }


  it('has a heading, and a range that is open', () => {
    assert.strictEqual($container.selectAll('.hide-toggle').size(), 1);
    assert.deepEqual([value('.range-filter-min'), value('.range-filter-max')], ['', '']);
    assert.isTrue($container.select('.range-filter-clear').classed('disabled'));
  });

  it('typing a date sets that end, and the link opens both', () => {
    type('.range-filter-min', '1939');
    assert.deepEqual(filters.dateRange, { min: '1939', max: null });
    type('.range-filter-max', '1945-05-08');
    assert.deepEqual(filters.dateRange, { min: '1939', max: '1945-05-08' });
    assert.isFalse($container.select('.range-filter-clear').classed('disabled'));

    $container.select('.range-filter-clear').node().dispatchEvent(new Event('click'));
    assert.deepEqual(filters.dateRange, { min: null, max: null });
    assert.deepEqual([value('.range-filter-min'), value('.range-filter-max')], ['', '']);
  });

  it('puts back what was there if it is not a date', () => {
    type('.range-filter-min', '1939');
    type('.range-filter-min', 'long ago');
    assert.strictEqual(value('.range-filter-min'), '1939');
    assert.deepEqual(filters.dateRange, { min: '1939', max: null });
  });
});
