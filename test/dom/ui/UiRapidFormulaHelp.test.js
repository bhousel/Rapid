describe('UiRapidFormulaHelp', () => {
  const context = new Rapid.MockContext();
  const assets = new Rapid.AssetSystem(context);
  context.systems = {
    assets: assets,
    l10n: new Rapid.LocalizationSystem(context),
    network: new Rapid.NetworkSystem(context)
  };

  let $container;
  let data;    // data/formula_help.json5
  let cel;     // data/cel/en.json
  let core;    // data/l10n/core.en.json

  function delay(msec = 10) {
    return new Promise(resolve => { setTimeout(resolve, msec); });
  }

  before(async () => {
    data = Bun.JSON5.parse(await Bun.file('./data/formula_help.json5').text());
    cel = await Bun.file('./data/cel/en.json').json();
    core = await Bun.file('./data/l10n/core.en.json').json();

    assets._loaded.languages = { languages: { en: { nativeName: 'English' } } };
    assets._loaded.locales = { locales: { en: { rtl: false } } };
    assets._loaded.territory_languages = { territoryLanguages: { us: ['en'] } };
    assets._loaded.l10n_core_en = core;
    assets._loaded.l10n_tagging_en = { en: {} };
    assets._loaded.l10n_imagery_en = { en: {} };
    assets._loaded.l10n_community_en = { en: {} };
    assets._loaded.formula_help = data;
    assets._loaded.cel_en = cel;
    await context.systems.l10n.initAsync();
  });

  beforeEach(() => {
    $container = d3.select(document.createElement('div'));
  });

  afterEach(() => {
    $container.remove();
  });

  // Renders the panel for a step, once what it lists is loaded
  async function render(step, canInsert = true) {
    const help = new Rapid.UiRapidFormulaHelp(context);
    help.render($container, { step: step, canInsert: canInsert });
    await delay();
    return help;
  }

  function itemNames() {
    return $container.selectAll('.formula-help-item').nodes().map(node => node.textContent);
  }

  function choose(name) {
    const node = $container.selectAll('.formula-help-item').nodes().find(node => node.textContent === name);
    assert.isOk(node, `${name} is listed`);
    node.click();
  }


  describe('its data', () => {
    it('describes every CEL item it lists, as cel.dev does', () => {
      for (const group of data.groups) {
        for (const item of group.items) {
          if (!item.cel) continue;
          const doc = cel.en[item.cel];
          assert.isOk(doc, `data/cel/en.json describes ${item.cel}`);
          assert.isNotEmpty(doc.description);
        }
      }
    });

    it('describes every Rapid item it lists, in core.yaml', () => {
      const functions = core.en.rapid_dataset_settings.formula.functions;
      for (const group of data.groups) {
        assert.isOk(context.systems.l10n.hasTextForStringID(group.text), `${group.text} is a string`);
        for (const item of group.items) {
          if (!item.rapid) continue;
          assert.isOk(functions[item.rapid]?.title, `core.yaml has a title for ${item.rapid}`);
          assert.isNotEmpty(functions[item.rapid].description);
        }
      }
    });

    it('lists only functions that a formula can call', () => {
      const environment = Rapid.Expression.environment({ lookup: () => ({}), sameKind: () => true, pastFuture: () => false });
      const names = new Set();
      for (const fn of environment.cel.getDefinitions().functions) {
        names.add(fn.receiverType === 'CelNamespace' ? `cel.${fn.name}` : fn.name);
      }

      for (const group of data.groups) {
        for (const item of group.items) {
          const name = item.cel ?? item.insert?.match(/^(\w+)\(/)?.[1];
          if (!name || name.startsWith('operator.')) continue;
          assert.isTrue(names.has(name), `formulas can call ${name}`);
        }
      }
    });
  });


  describe('the panel', () => {
    it('lists what the step\'s formulas can use, by group', async () => {
      await render('transform');
      const names = itemNames();
      const groups = $container.selectAll('.formula-help-group-heading').nodes().map(node => node.textContent);

      assert.deepEqual(groups.slice(0, 3), ['Basics', 'Operators', 'Text'], 'no Matching, outside the Match step');
      assert.includeMembers(names, ['Formula', 'source', 'lookup()*', 'contains()', 'map()']);
      assert.notInclude(names, 'sameKind()*');    // (only in Match)
      assert.notInclude(names, 'candidate');

      await render('match');
      assert.includeMembers(itemNames(), ['tags', 'candidate', 'same()*', 'sameKind()*', 'lists', 'tables', 'lookup()*'], 'every step\'s formulas can read the lists and the tables');

      await render('filter');   // (a filter of the user's own, from the Filters pane)
      const filterNames = itemNames();
      assert.includeMembers(filterNames, ['Formula', 'tags', 'geometry', 'lists', 'pastFuture()*', 'has()*', 'contains()']);
      for (const name of ['source', 'candidate', 'tables', 'lookup()*', 'same()*']) {
        assert.notInclude(filterNames, name);
      }
    });

    it('starts with the step\'s formula, and shows what a chosen item does', async () => {
      await render('clean');
      assert.strictEqual($container.select('.formula-help-item.selected').text(), 'Formula');
      assert.match($container.select('.formula-help-description').text(), /exclude a feature/);

      choose('contains()');
      assert.strictEqual($container.select('.formula-help-item.selected').text(), 'contains()');
      assert.strictEqual($container.select('.formula-help-name').text(), 'contains()');
      assert.strictEqual($container.select('.formula-help-description').text(), cel.en.contains.description);
      const signatures = $container.selectAll('.formula-help-signatures li').nodes().map(node => node.textContent);
      assert.deepEqual(signatures, ['string.contains(string) -> bool']);
      assert.isFalse($container.select('.formula-help-examples').classed('hide'));
      const example = $container.select('.formula-help-examples li code');
      assert.strictEqual(example.text(), cel.en.contains.examples.split('\n')[0].replace(/`/g, ''));
      assert.deepEqual(example.selectAll('.cel-function').nodes().map(node => node.textContent), ['contains'], 'in the colors of a formula');
      assert.isFalse(example.select('.cel-string').empty());
    });

    it('puts a function in the formula, called on a value or not', async () => {
      const help = await render('transform');
      const inserted = [];
      help.on('insert', text => inserted.push(text));

      choose('contains()');
      $container.select('.formula-help-insert').node().click();
      choose('size()');
      $container.select('.formula-help-insert').node().click();
      choose('lookup()*');
      $container.select('.formula-help-item.selected').node().dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      assert.deepEqual(inserted, ['.contains()', 'size()', 'lookup()']);

      // An operator, or the step's formula, isn't put in
      choose('Formula');
      assert.isTrue($container.select('.formula-help-insert').classed('hide'));
    });

    it('has no Insert while the formula can\'t be changed', async () => {
      const help = await render('transform', false);
      const inserted = [];
      help.on('insert', text => inserted.push(text));

      choose('contains()');
      assert.isTrue($container.select('.formula-help-insert').classed('hide'));
      $container.select('.formula-help-item.selected').node().dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      assert.deepEqual(inserted, []);
    });

    it('is in the Formula Editor\'s bottom part, under the formula, and puts things in it where the cursor is', async () => {
      const $modalWrap = d3.select('body').append('div').attr('class', 'modal-wrap');
      context.$container = $modalWrap;
      try {
        const editor = new Rapid.UiRapidTransformRuleEditor(context);
        editor.show({
          subtitle: 'Rule 1', value: '{"name": source.name}', isLocked: false, lockedNote: null,
          dict: null, features: [], loaded: 0, loadState: null, sampleIndex: 0
        });
        await delay();

        const $content = editor.Modal.$content;
        const sections = $content.selectAll('.modal-section').nodes().map(node => node.className);
        assert.deepEqual(sections, ['modal-section modal-heading', 'modal-section rule-body', 'modal-section rule-help', 'modal-section buttons']);
        assert.isFalse($content.select('.rule-help .formula-help').empty());
        assert.strictEqual($content.select('.rule-expression-highlight').text(), '{"name": source.name}\u200b', 'the formula, in colors');
        assert.strictEqual($content.select('.rule-expression-highlight .cel-key').text(), '"name"');
        assert.strictEqual($content.select('.formula-help-item.selected').text(), 'Formula');   // (a condition of the Clean step)

        const textarea = $content.select('.rule-expression').node();
        textarea.setSelectionRange(9, 9);   // after `{"name": `
        editor.FormulaHelp.emit('insert', 'size()');
        assert.strictEqual(textarea.value, '{"name": size()source.name}');
        assert.strictEqual($content.select('.rule-expression-highlight .cel-function').text(), 'size', 'colored as it\'s written');
        assert.strictEqual(textarea.selectionStart, 14);   // between the parentheses
        editor.close();
      } finally {
        $modalWrap.remove();
        context.$container = d3.select(null);
      }
    });

    it('is under a handle that gives the formula or the help more room, and keeps it in the settings', async () => {
      const $modalWrap = d3.select('body').append('div').attr('class', 'modal-wrap');
      const saved = new Map();
      context.$container = $modalWrap;
      context.systems.settings = { get: (k) => saved.get(k), set: (k, v) => saved.set(k, v) };
      try {
        const editor = new Rapid.UiRapidTransformRuleEditor(context);
        const options = { subtitle: 'Rule 1', value: '', isLocked: false, lockedNote: null, dict: null, features: [], loaded: 0, loadState: null, sampleIndex: 0 };
        editor.show(options);
        await delay();

        const $content = editor.Modal.$content;
        const grow = (sel) => $content.select(sel).node().style.flexGrow;
        const $split = $content.select('.rule-split');
        assert.deepEqual($content.selectAll('.content > *').nodes().map(node => node.classList[1] ?? node.className), ['modal-heading', 'rule-body', 'rule-split', 'rule-help', 'buttons']);
        assert.deepEqual([grow('.rule-body'), grow('.rule-help')], ['0.6', '0.4'], '60% of the room on top, at first');
        assert.strictEqual($split.attr('role'), 'separator');

        $split.node().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' }));
        assert.strictEqual($split.attr('aria-valuenow'), '65');
        assert.strictEqual(saved.get('ui.formulaEditor.split'), '0.650', 'kept for the next formula editor');
        for (let i = 0; i < 10; i++) $split.node().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' }));
        assert.strictEqual(saved.get('ui.formulaEditor.split'), '0.800', 'at most 80%');
        editor.close();

        const other = new Rapid.UiRapidTransformRuleEditor(context);
        other.show(options);
        await delay();
        const $other = other.Modal.$content;
        assert.strictEqual($other.select('.rule-body').node().style.flexGrow, '0.8');
        $other.select('.rule-split').node().dispatchEvent(new MouseEvent('dblclick'));
        assert.strictEqual($other.select('.rule-body').node().style.flexGrow, '0.6', 'a double click puts it back');
        other.close();
      } finally {
        delete context.systems.settings;
        $modalWrap.remove();
        context.$container = d3.select(null);
      }
    });

    it('marks what Rapid adds to CEL with a "*", and says so under the list', async () => {
      await render('transform');
      const marked = $container.selectAll('.formula-help-item').nodes()
        .filter(node => node.querySelector('.formula-help-extension'))
        .map(node => node.querySelector('code')?.textContent);
      assert.sameMembers(marked, ['has()', 'lookup()', 'round()']);
      assert.match($container.select('.formula-help-extensions-note').text(), /asterisk/);
    });

    it('credits cel.dev, with links that open in a new tab', async () => {
      await render('transform');
      const links = $container.selectAll('.formula-help-credit a').nodes();
      assert.deepEqual(links.map(node => node.getAttribute('href')), [data.source, data.license]);
      assert.isTrue(links.every(node => node.getAttribute('target') === '_blank'));
    });
  });
});
