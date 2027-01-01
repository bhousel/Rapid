describe('UiSectionFilters', () => {
  const context = new Rapid.MockContext();
  let $container, filters, entities, section;

  context.systems = {
    formulas: new Rapid.FormulaSystem(context),
    l10n: new Rapid.LocalizationSystem(context)
  };

  before(() => context.systems.l10n.initAsync());

  beforeEach(async () => {
    entities = [
      new Rapid.OsmNode(context, { id: 'n1', loc: [0, 0], tags: {} }),
      new Rapid.OsmNode(context, { id: 'n2', loc: [0, 0], tags: { amenity: 'bench' } }),
      new Rapid.OsmNode(context, { id: 'n3', loc: [0, 0], tags: { natural: 'tree', 'ref:id': '3 m' } }),
      new Rapid.OsmNode(context, { id: 'n4', loc: [0, 0], tags: { highway: 'crossing' } }),
      new Rapid.OsmWay(context, { id: 'w1', nodes: ['n4', 'n5'], tags: { highway: 'footway' } }),
      new Rapid.OsmNode(context, { id: 'n5', loc: [0, 0], tags: {} })
    ];
    const graph = new Rapid.Graph(new Rapid.Graph(context, entities));
    context.systems.editor = {
      initAsync: () => Promise.resolve(),
      on: () => {},
      off: () => {},
      staging: { graph: graph },
      intersects: () => entities
    };
    context.selectedIDs = () => [];
    filters = context.systems.filters = new Rapid.FilterSystem(context);
    await filters.initAsync();

    context.$container = $container = d3.select('body').append('div');
    section = new Rapid.UiSectionFilters(context);
    section.render($container);
  });

  afterEach(() => {
    section.AreYouSure.close();
    section.FilterEditor.close();
    $container.remove();
    context.$container = d3.select(null);
  });

  const click = $selection => $selection.node().dispatchEvent(new Event('click'));
  const editor = () => section.FilterEditor.Modal?.$content;
  const customIDs = () => filters.keys.filter(filterID => !filters.getFilter(filterID).isBuiltin);
  const t = (...args) => context.systems.l10n.t(...args);   // (no strings are loaded: it gives the key)
  const item = filterID => $container.selectAll('.filter-list li').filter(d => d === filterID);

  function type(selector, value) {
    const node = editor().select(selector).node();
    node.value = value;
    node.dispatchEvent(new Event('input'));
  }


  it('has an f(x) button and a delete button for each filter, and "Everything Else" is last', async () => {
    assert.strictEqual($container.selectAll('.filter-list li').size(), 16);
    assert.strictEqual($container.selectAll('.filter-fx').size(), 15);
    assert.strictEqual($container.selectAll('.filter-delete').size(), 16);

    await filters.saveFilterAsync({ name: 'Trees', formula: 'tags.natural == "tree"' });
    assert.strictEqual($container.selectAll('.filter-list li').size(), 17);
    assert.strictEqual($container.selectAll('.filter-fx').size(), 16);
    assert.strictEqual(item('trees').select('.filter-list-name').text(), 'Trees');
    assert.strictEqual($container.select('li:last-child .filter-list-name').text(), t('filters.others.description'));
    assert.isTrue($container.select('li:last-child .filter-fx').empty(), 'it has no formula');
    const names = $container.selectAll('li').nodes().map(node => d3.select(node).datum());
    assert.deepEqual(names, filters.keys, 'in the order of the filters');
  });

  it('adds a filter, once it has a name and a formula that can be read', () => {
    click($container.select('.add-filter'));
    assert.isTrue(section.FilterEditor.isShown);
    assert.isTrue(editor().select('.ok-button').property('disabled'), 'no formula');
    assert.isTrue(editor().select('.delete-button').empty(), 'nothing to delete');

    type('.rule-expression', 'tags.natural ==');
    assert.isTrue(editor().select('.ok-button').property('disabled'), 'not a formula yet');
    type('.rule-expression', ' tags.natural == "tree" ');
    assert.isTrue(editor().select('.ok-button').property('disabled'), 'no name');
    type('.filter-name-input', '  ');
    assert.isTrue(editor().select('.ok-button').property('disabled'), 'not a name');
    type('.filter-name-input', ' Trees ');
    assert.isFalse(editor().select('.ok-button').property('disabled'));
    type('.filter-description-input', ' Every tree ');
    click(editor().select('.ok-button'));

    assert.isFalse(section.FilterEditor.isShown);
    assert.deepEqual(customIDs(), ['trees']);
    assert.deepInclude(filters.getFilter('trees'), {
      name: 'Trees', description: 'Every tree', formula: 'tags.natural == "tree"', enabled: true
    });
  });

  it('has the description as its tooltip, or the formula with no description', async () => {
    await filters.saveFilterAsync({ name: 'Trees', description: 'My <b>big</b> trees', formula: 'tags.height > "3" && true' });
    const tooltip = filterID => {
      const node = item(filterID).node();
      node.dispatchEvent(new MouseEvent('pointerenter'));
      const text = item(filterID).select('.tooltip-text').text();
      node.dispatchEvent(new Event('pointerleave'));
      return text;
    };
    assert.strictEqual(tooltip('trees'), 'My <b>big</b> trees');
    await filters.saveFilterAsync({ id: 'trees', description: '' });
    assert.strictEqual(tooltip('trees'), 'tags.height > "3" && true');
    assert.strictEqual(tooltip('others'), t('filters.others.tooltip'));
  });

  it('leaves the filters as they are on Cancel', () => {
    click($container.select('.add-filter'));
    type('.rule-expression', 'geometry == "point"');
    click(editor().select('.cancel-button'));
    assert.deepEqual(customIDs(), []);
  });

  it('changes a filter, which stays on or off as it was', async () => {
    const filterID = await filters.saveFilterAsync({ name: 'Trees', formula: 'tags.natural == "tree"', enabled: false });
    click(item(filterID).select('.filter-fx'));
    assert.strictEqual(editor().select('.rule-expression').property('value'), 'tags.natural == "tree"');
    assert.strictEqual(editor().select('.filter-name-input').property('value'), 'Trees');

    type('.rule-expression', 'tags.amenity == "bench"');
    click(editor().select('.ok-button'));
    assert.deepEqual(customIDs(), [filterID]);
    assert.deepInclude(filters.getFilter(filterID), { name: 'Trees', formula: 'tags.amenity == "bench"', enabled: false });
  });

  it('changes a filter that comes with Rapid', () => {
    click(item('paths').select('.filter-fx'));
    assert.strictEqual(editor().select('.filter-name-input').property('value'), t('filters.paths.description'));
    assert.strictEqual(editor().select('.rule-expression').property('value'), filters.getFilter('paths').formula);

    type('.filter-name-input', '');
    assert.isTrue(editor().select('.ok-button').property('disabled'), 'it needs a name too');
    type('.filter-name-input', 'Sidewalks');
    type('.rule-expression', 'tags.footway == "sidewalk"');
    click(editor().select('.ok-button'));
    assert.strictEqual(item('paths').select('.filter-list-name').text(), 'Sidewalks');
    assert.deepInclude(filters.getFilter('paths'), { name: 'Sidewalks', formula: 'tags.footway == "sidewalk"', isBuiltin: true });
    assert.deepEqual(customIDs(), []);
  });

  it('deletes a filter from the editor, after asking', async () => {
    const filterID = await filters.saveFilterAsync({ name: 'Trees', formula: 'tags.natural == "tree"' });
    const areYouSure = () => section.AreYouSure.Modal?.$content;

    click(item(filterID).select('.filter-fx'));
    click(editor().select('.delete-button'));
    click(areYouSure().select('.cancel-button'));
    assert.isFalse(section.AreYouSure.isShown);
    assert.isTrue(section.FilterEditor.isShown, 'back to the editor');
    assert.deepEqual(customIDs(), [filterID]);

    click(editor().select('.delete-button'));
    click(areYouSure().select('.ok-button'));
    assert.isFalse(section.AreYouSure.isShown);
    assert.isFalse(section.FilterEditor.isShown);
    assert.deepEqual(customIDs(), []);
    assert.isTrue(item(filterID).empty());
  });

  it('deletes any filter from the list, and restores the defaults, after asking', async () => {
    await filters.saveFilterAsync({ name: 'Trees', formula: 'tags.natural == "tree"' });
    const ask = () => section.AreYouSure.Modal.$content;

    click(item('trees').select('.filter-delete'));
    assert.strictEqual(ask().select('.modal-text').text(), t('filters.delete.instructions', { name: 'Trees' }));
    click(ask().select('.cancel-button'));
    assert.include(filters.keys, 'trees');

    for (const filterID of ['water', 'others']) {
      click(item(filterID).select('.filter-delete'));
      assert.include(ask().select('.modal-text').text(), 'filters.delete.instructions_builtin');
      click(ask().select('.ok-button'));
      assert.notInclude(filters.keys, filterID);
      assert.isTrue(item(filterID).empty());
    }

    click($container.select('.restore-defaults'));
    click(ask().select('.cancel-button'));
    assert.lengthOf(filters.keys, 15);
    click($container.select('.restore-defaults'));
    click(ask().select('.ok-button'));
    assert.lengthOf(filters.keys, 17);
    const names = $container.selectAll('li').nodes().map(node => d3.select(node).datum());
    assert.deepEqual(names, filters.keys, 'each is back in its place');
    assert.deepEqual(names.slice(-2), ['trees', 'others']);
  });


  describe('testing a filter on the features in the view', () => {
    const names = () => editor().selectAll('.rule-names > .rule-name > .rule-name-head > .rule-name-key').nodes().map(node => node.textContent);
    const tagKeys = () => editor().selectAll('.rule-name-body .tree-row.leaf .tree-key').nodes().map(node => node.textContent);
    const status = () => ['holds', 'fails', 'error'].filter(name => editor().select('.rule-result').classed(name));

    it('starts on the first that has tags, and steps through them', () => {
      click($container.select('.add-filter'));
      assert.deepEqual(names(), ['tags', 'geometry', 'vars'], 'no lookup tables');
      assert.deepEqual(tagKeys(), ['amenity']);
      assert.strictEqual(editor().select('.rule-name-head.plain .rule-name-summary').text(), '"point"');

      click(editor().select('.transform-sample-next'));
      assert.deepEqual(tagKeys(), ['natural', 'ref:id']);
      click(editor().select('.transform-sample-next'));
      assert.deepEqual(tagKeys(), ['highway']);
      assert.strictEqual(editor().select('.rule-name-head.plain .rule-name-summary').text(), '"vertex"', 'the crossing');
      click(editor().select('.transform-sample-next'));
      assert.deepEqual(tagKeys(), ['highway']);
      assert.strictEqual(editor().select('.rule-name-head.plain .rule-name-summary').text(), '"line"');
      click(editor().select('.transform-sample-next'));
      assert.deepEqual(tagKeys(), ['amenity'], 'round to the first');
    });

    it('starts on the first that the filter matches, or the one that\'s selected', async () => {
      await filters.saveFilterAsync({ name: 'Trees', formula: 'tags.natural == "tree"' });
      click(item('trees').select('.filter-fx'));
      assert.deepEqual(tagKeys(), ['natural', 'ref:id']);
      assert.deepEqual(status(), ['holds']);
      click(editor().select('.cancel-button'));

      context.selectedIDs = () => ['w1'];
      click(item('trees').select('.filter-fx'));
      assert.deepEqual(tagKeys(), ['highway']);
      assert.deepEqual(status(), ['fails']);
    });

    it('puts a tag in the formula, and marks the tags that it reads', async () => {
      context.selectedIDs = () => ['n3'];
      click($container.select('.add-filter'));
      const $keys = editor().selectAll('.rule-name-body .tree-row.leaf .tree-key').nodes();
      $keys[1].dispatchEvent(new Event('click'));
      assert.strictEqual(editor().select('.rule-expression').property('value'), 'tags["ref:id"]');
      const related = editor().selectAll('.tree-row.related .tree-key').nodes().map(node => node.textContent);
      assert.deepEqual(related, ['ref:id']);
    });

    it('says whether each part holds, and how many features it matches', () => {
      context.selectedIDs = () => ['n3'];
      click($container.select('.add-filter'));
      type('.rule-expression', 'geometry == "point" && tags.amenity != null');
      assert.deepEqual(status(), ['fails']);
      assert.deepEqual(editor().selectAll('.rule-part').nodes().map(node => node.textContent[0]), ['✓', '✗']);

      const counter = section.FilterEditor._counter(section.FilterEditor._parse('geometry == "point" && tags.amenity != null'));
      assert.strictEqual(counter.kind, 'filter');
      const results = Array.from({ length: counter.total }, (_, i) => counter.test(i));
      assert.deepEqual(results, ['miss', 'hit', 'miss', 'miss', 'miss'], 'untagged points count too, untagged vertices don\'t');
    });

    it('says when the formula fails, or gives something other than true or false', () => {
      context.selectedIDs = () => ['n3'];
      click($container.select('.add-filter'));
      type('.rule-expression', 'double(tags["ref:id"]) > 2.0');
      assert.deepEqual(status(), ['error']);
      type('.rule-expression', 'tags.natural');
      assert.deepEqual(status(), ['error']);
    });

    it('says that a feature doesn\'t match when the formula gives null', () => {
      context.selectedIDs = () => ['n3'];
      click($container.select('.add-filter'));
      type('.rule-expression', 'tags.building');
      assert.deepEqual(status(), ['fails']);
    });

    it('can write a filter with nothing in the view', () => {
      entities = [];
      click($container.select('.add-filter'));
      type('.rule-expression', 'tags.natural == "tree"');
      type('.filter-name-input', 'Trees');
      assert.deepEqual(status(), []);
      assert.isFalse(editor().select('.ok-button').property('disabled'));
    });
  });
});
