describe('UiDebuggingCard', () => {
  let $container;

  beforeEach(() => {
    $container = d3.select('body').append('div');
  });

  afterEach(() => {
    $container.remove();
  });


  function makeContext() {
    const context = new Rapid.MockContext();
    const flags = new Set();
    context.getDebug = flag => flags.has(flag);
    context.setDebug = (flag, val) => { if (val) flags.add(flag); else flags.delete(flag); };
    context.systems.keyboard = { global: { on: () => {}, off: () => {} } };
    context.systems.l10n = { on: () => {}, t: key => key };
    return context;
  }

  function headings($container) {
    return $container.selectAll('.debugging-legend h4').nodes().map(node => node.textContent);
  }

  function labels($container) {
    return $container.selectAll('.debugging-legend-label').nodes().map(node => node.textContent);
  }


  it('explains the conflation view in three parts: the tests, their results, and other details', () => {
    const context = makeContext();
    context.setDebug('conflation', true);

    const card = new Rapid.UiDebuggingCard(context);
    card._isVisible = true;
    card.render($container);

    const prefix = 'info_panels.debugging.legend.conflation';
    assert.deepEqual(headings($container), [`${prefix}.tests.title`, `${prefix}.results.title`, `${prefix}.details.title`]);
    const items = labels($container);
    assert.includeMembers(items, [`${prefix}.tests.point`, `${prefix}.tests.line`, `${prefix}.tests.area`]);
    assert.includeMembers(items, [`${prefix}.results.matched`, `${prefix}.results.unmatched`, `${prefix}.results.absorbed`, `${prefix}.results.unknown`]);
    assert.include(items, `${prefix}.details.join`);
  });


  it('shows the label view in one part, without a heading, and switches back', () => {
    const context = makeContext();
    context.setDebug('label', true);

    const card = new Rapid.UiDebuggingCard(context);
    card._isVisible = true;
    card.render($container);

    assert.deepEqual(headings($container), []);
    assert.deepEqual(labels($container), ['ok', 'collision', 'short', 'bendy'].map(id => `info_panels.debugging.legend.label.${id}`));

    // Choosing the conflation view turns the label view off, and the legend follows
    $container.select('input[value="conflation"]').dispatch('change');
    assert.isFalse(context.getDebug('label'));
    assert.isTrue(context.getDebug('conflation'));
    assert.lengthOf(headings($container), 3);
  });

});
