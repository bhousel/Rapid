describe('UiSectionMapFilters', () => {
  const context = new Rapid.MockContext();
  let $container, filters, entities, section;

  context.systems = {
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
    section = new Rapid.UiSectionMapFilters(context);
    section.render($container);
  });

  afterEach(() => {
    section.FilterEditor.close();
    $container.remove();
    context.$container = d3.select(null);
  });

  const click = $selection => $selection.node().dispatchEvent(new Event('click'));
  const editor = () => section.FilterEditor.Modal?.$content;
  const customIDs = () => filters.keys.filter(filterID => filters.getCustomFilter(filterID));

  function type(selector, value) {
    const node = editor().select(selector).node();
    node.value = value;
    node.dispatchEvent(new Event('input'));
  }


  it('has an f(x) button for the user\'s own filters only', async () => {
    assert.strictEqual($container.selectAll('.layer-feature-list li').size(), 16);
    assert.isTrue($container.select('.filter-fx').empty());

    await filters.saveCustomFilterAsync({ name: 'Trees', formula: 'tags.natural == "tree"' });
    assert.strictEqual($container.selectAll('.layer-feature-list li').size(), 17);
    assert.strictEqual($container.selectAll('.filter-fx').size(), 1);
    assert.strictEqual($container.select('li:last-child .feature-list-name').text(), 'Trees');
  });

  it('adds a filter, once it has a formula that can be read', () => {
    click($container.select('.add-filter'));
    assert.isTrue(section.FilterEditor.isShown);
    assert.isTrue(editor().select('.ok-button').property('disabled'), 'no formula');
    assert.isTrue(editor().select('.delete-button').empty(), 'nothing to delete');

    type('.rule-expression', 'tags.natural ==');
    assert.isTrue(editor().select('.ok-button').property('disabled'), 'not a formula yet');
    type('.rule-expression', ' tags.natural == "tree" ');
    assert.isFalse(editor().select('.ok-button').property('disabled'));
    type('.filter-name-input', ' Trees ');
    type('.filter-description-input', ' Every tree ');
    click(editor().select('.ok-button'));

    assert.isFalse(section.FilterEditor.isShown);
    assert.lengthOf(customIDs(), 1);
    assert.deepInclude(filters.getCustomFilter(customIDs()[0]), {
      name: 'Trees', description: 'Every tree', formula: 'tags.natural == "tree"', enabled: true
    });
  });

  it('calls a filter with no name by its formula', () => {
    click($container.select('.add-filter'));
    type('.rule-expression', 'geometry == "point"');
    click(editor().select('.ok-button'));
    assert.strictEqual($container.select('li:last-child .feature-list-name').text(), 'geometry == "point"');
  });

  it('has the description as its tooltip, or the formula with no description', async () => {
    const filterID = await filters.saveCustomFilterAsync({ name: 'Trees', description: 'My <b>big</b> trees', formula: 'tags.height > "3" && true' });
    const tooltip = () => {
      const item = $container.select('li:last-child').node();
      item.dispatchEvent(new MouseEvent('pointerenter'));
      const text = $container.select('li:last-child .tooltip-text').text();
      item.dispatchEvent(new Event('pointerleave'));
      return text;
    };
    assert.strictEqual(tooltip(), 'My <b>big</b> trees');
    await filters.saveCustomFilterAsync({ id: filterID, description: '' });
    assert.strictEqual(tooltip(), 'tags.height > "3" && true');
  });

  it('leaves the filters as they are on Cancel', () => {
    click($container.select('.add-filter'));
    type('.rule-expression', 'geometry == "point"');
    click(editor().select('.cancel-button'));
    assert.deepEqual(customIDs(), []);
  });

  it('changes a filter, which stays on or off as it was', async () => {
    const filterID = await filters.saveCustomFilterAsync({ name: 'Trees', formula: 'tags.natural == "tree"', enabled: false });
    click($container.select('.filter-fx'));
    assert.strictEqual(editor().select('.rule-expression').property('value'), 'tags.natural == "tree"');
    assert.strictEqual(editor().select('.filter-name-input').property('value'), 'Trees');

    type('.rule-expression', 'tags.amenity == "bench"');
    click(editor().select('.ok-button'));
    assert.deepEqual(customIDs(), [filterID]);
    assert.deepInclude(filters.getCustomFilter(filterID), { name: 'Trees', formula: 'tags.amenity == "bench"', enabled: false });
  });

  it('deletes a filter, after asking', async () => {
    const filterID = await filters.saveCustomFilterAsync({ name: 'Trees', formula: 'tags.natural == "tree"' });
    const areYouSure = () => section.FilterEditor.AreYouSureModal;

    click($container.select('.filter-fx'));
    click(editor().select('.delete-button'));
    click(areYouSure().$content.select('.cancel-button'));
    assert.isNull(areYouSure());
    assert.isTrue(section.FilterEditor.isShown, 'back to the editor');
    assert.deepEqual(customIDs(), [filterID]);

    click(editor().select('.delete-button'));
    click(areYouSure().$content.select('.ok-button'));
    assert.isNull(areYouSure());
    assert.isFalse(section.FilterEditor.isShown);
    assert.deepEqual(customIDs(), []);
    assert.isTrue($container.select('.filter-fx').empty());
  });


  describe('testing a filter on the features in the view', () => {
    const names = () => editor().selectAll('.rule-names > .rule-name > .rule-name-head > .rule-name-key').nodes().map(node => node.textContent);
    const tagKeys = () => editor().selectAll('.rule-name-body .tree-row.leaf .tree-key').nodes().map(node => node.textContent);
    const status = () => ['holds', 'fails', 'error'].filter(name => editor().select('.rule-result').classed(name));

    it('starts on the first that has tags, and steps through them', () => {
      click($container.select('.add-filter'));
      assert.deepEqual(names(), ['tags', 'geometry', 'lists'], 'no lookup tables');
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
      await filters.saveCustomFilterAsync({ name: 'Trees', formula: 'tags.natural == "tree"' });
      click($container.select('.filter-fx'));
      assert.deepEqual(tagKeys(), ['natural', 'ref:id']);
      assert.deepEqual(status(), ['holds']);
      click(editor().select('.cancel-button'));

      context.selectedIDs = () => ['w1'];
      click($container.select('.filter-fx'));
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

    it('can write a filter with nothing in the view', () => {
      entities = [];
      click($container.select('.add-filter'));
      type('.rule-expression', 'tags.natural == "tree"');
      assert.deepEqual(status(), []);
      assert.isFalse(editor().select('.ok-button').property('disabled'));
    });
  });
});
