describe('UiRapidDatasetSettings', () => {
  const context = new Rapid.MockContext();
  let $container;

  context.systems = {
    l10n: new Rapid.LocalizationSystem(context)
  };

  before(() => context.systems.l10n.initAsync());

  beforeEach(() => {
    $container = d3.select(document.createElement('div'));
  });

  afterEach(() => {
    $container.remove();
  });

  const FOOTWAYS = { geometry: 'line', props: [{ key: 'highway', value: 'footway' }] };
  const ANY_LINE = { geometry: 'line' };

  // Settings like the ones a dataset starts with (see `conflationDefaults`)
  function defaults() {
    const side = values => ({ geometry: 'line', props: [{ key: 'highway', op: 'in', value: values }] });
    const paths = 'var(path_highway_values)';
    const roads = 'var(major_highway_values, minor_highway_values)';
    const highways = 'var(major_highway_values, minor_highway_values, path_highway_values)';
    return {
      showMatched: false,
      rules: [{ source: { geometry: 'line' }, target: { geometry: 'line' }, sameKeys: ['highway'], samePreset: true, sameDist: 3, sameAngle: 30 }],
      joins: [
        { source: side(paths), target: side(paths), at: 'end', joinDist: 3 },
        { source: side(roads), target: side(roads), at: 'end', joinDist: 3 },
        { source: side(highways), target: side(highways), at: 'crossing', joinDist: 0 }
      ]
    };
  }

  // Just what the screen reads of a dataset
  function dataset(props = {}) {
    return Object.assign({
      id: 'test',
      custom: true,
      conflated: true,
      conflation: defaults(),
      dictionary: { transforms: [{ order: 0, function: 'copy', source: 'highway', target: 'highway' }] },
      color: '#da26d3',
      sourceUrl: 'https://example.com/test.geojson',
      thumbnailUrl: '',
      categories: new Set(),
      getLabel: () => 'Test',
      getDescription: () => ''
    }, props);
  }

  // A step of the screen, set up for a dataset as the screen would
  function step(Step, ds = dataset()) {
    const result = new Step(context);
    result.dataset = ds;
    result.isMatching = !!ds.conflated;
    result.hasTransform = !!ds.dictionary;
    return result;
  }


  describe('UiRapidDatasetMatch', () => {
    it('gives the rules back as they were when nothing is changed', () => {
      const ds = dataset();
      const info = step(Rapid.UiRapidDatasetMatch, ds).check();

      assert.isTrue(info.isOk);
      assert.isTrue(info.conflated);
      assert.deepEqual(info.rules, ds.conflation.rules);
    });

    it('shows the conditions on each side as text', () => {
      const ds = dataset();
      ds.conflation.rules = [{ source: FOOTWAYS, target: ANY_LINE, sameDist: 3 }];
      const rows = step(Rapid.UiRapidDatasetMatch, ds).RulesTable.rows;
      assert.deepEqual(rows.map(row => [row.source, row.sourceProps, row.target, row.targetProps]), [['line', 'highway=footway', 'line', '']]);
    });

    it('takes the conditions that were typed', () => {
      const ds = dataset();
      ds.conflation.rules = [{ source: ANY_LINE, target: ANY_LINE, sameDist: 3 }];
      const Match = step(Rapid.UiRapidDatasetMatch, ds);
      Match.RulesTable.rows[0].sourceProps = 'highway=footway';
      Match.RulesTable.rows[0].targetProps = ' highway = cycleway , path & foot=designated,yes ';

      const info = Match.check();
      assert.isTrue(info.isOk);
      assert.deepEqual(info.rules[0].source, FOOTWAYS);
      assert.deepEqual(info.rules[0].target, { geometry: 'line', props: [
        { key: 'highway', op: 'in', value: ['cycleway', 'path'] },
        { key: 'foot', op: 'in', value: ['designated', 'yes'] }
      ] });
    });

    it('marks what can\'t be read, and isn\'t ok until it\'s fixed', () => {
      const Match = step(Rapid.UiRapidDatasetMatch);
      const row = Match.RulesTable.rows[0];
      row.targetProps = 'highway=';
      row.sameDist = 'near';

      assert.isFalse(Match.check().isOk);
      assert.sameMembers([...row.invalid], ['targetProps', 'sameDist']);
      assert.isFalse(Match.status().isOk);

      row.targetProps = 'highway=footway';
      row.sameDist = '5';
      assert.isTrue(Match.check().isOk);
      assert.isTrue(Match.status().isOk);
    });

    it('is off when the dataset isn\'t matched, and keeps its rules', () => {
      const ds = dataset({ conflated: false });
      const Match = step(Rapid.UiRapidDatasetMatch, ds);

      assert.isTrue(Match.status().isOff);
      assert.isFalse(Match.check().conflated);
      assert.deepEqual(Match.check().rules, ds.conflation.rules);
    });

    it('turns matching on with its switch, and says that it changed', () => {
      const Match = step(Rapid.UiRapidDatasetMatch, dataset({ conflated: false }));
      let numChanges = 0;
      Match.on('change', () => { numChanges++; });
      $container.call(Match.render);

      const input = $container.select('.row-conflated input').node();
      assert.isFalse(input.checked);
      assert.isTrue($container.select('.match-table').classed('disabled'));

      input.checked = true;
      input.dispatchEvent(new Event('input'));
      assert.strictEqual(numChanges, 1);
      assert.isTrue(Match.check().conflated);

      $container.call(Match.render);
      assert.isFalse($container.select('.match-table').classed('disabled'));
    });
  });


  describe('UiRapidDatasetAccept', () => {
    it('gives the join rules back as they were when nothing is changed', () => {
      const ds = dataset();
      const info = step(Rapid.UiRapidDatasetAccept, ds).check();

      assert.isTrue(info.isOk);
      assert.deepEqual(info.joins, ds.conflation.joins);
    });

    it('shows each join rule as a row', () => {
      const rows = step(Rapid.UiRapidDatasetAccept).RulesTable.rows;
      assert.deepEqual(rows.map(row => [row.sourceProps, row.targetProps, row.at, row.joinDist]), [
        ['highway=var(path_highway_values)', 'highway=var(path_highway_values)', 'end', '3'],
        ['highway=var(major_highway_values, minor_highway_values)', 'highway=var(major_highway_values, minor_highway_values)', 'end', '3'],
        [
          'highway=var(major_highway_values, minor_highway_values, path_highway_values)',
          'highway=var(major_highway_values, minor_highway_values, path_highway_values)',
          'crossing',
          ''
        ]
      ]);
    });

    it('takes the conditions that were typed, and has none left when the text is cleared', () => {
      const ds = dataset();
      ds.conflation.joins = [{ source: FOOTWAYS, target: ANY_LINE, at: 'end', joinDist: 3 }];
      const Accept = step(Rapid.UiRapidDatasetAccept, ds);
      Accept.RulesTable.rows[0].sourceProps = '  ';
      Accept.RulesTable.rows[0].targetProps = 'highway=var(path_highway_values) & !tunnel';

      const info = Accept.check();
      assert.isTrue(info.isOk);
      assert.deepEqual(info.joins[0].source, ANY_LINE);
      assert.deepEqual(info.joins[0].target, { geometry: 'line', props: [
        { key: 'highway', op: 'in', value: 'var(path_highway_values)' },
        { key: 'tunnel', op: '!exists' }
      ] });
    });

    it('marks what can\'t be read, and only gives back the rows that are valid', () => {
      const Accept = step(Rapid.UiRapidDatasetAccept);
      const rows = Accept.RulesTable.rows;
      rows[0].sourceProps = 'highway=footway &';
      rows[1].source = 'squiggle';
      rows[1].joinDist = 'far';

      const info = Accept.check();
      assert.isFalse(info.isOk);
      assert.sameMembers([...rows[0].invalid], ['sourceProps']);
      assert.sameMembers([...rows[1].invalid], ['source', 'joinDist']);
      assert.isEmpty(rows[2].invalid);
      assert.lengthOf(info.joins, 1);
    });

    it('a join where lines cross needs no distance, and a join at an end does', () => {
      const ds = dataset();
      ds.conflation.joins = [{ source: FOOTWAYS, target: FOOTWAYS, at: 'end', joinDist: 3 }];
      const Accept = step(Rapid.UiRapidDatasetAccept, ds);
      const row = Accept.RulesTable.rows[0];

      row.at = 'crossing';
      row.joinDist = '';
      let info = Accept.check();
      assert.isTrue(info.isOk);
      assert.deepEqual(info.joins, [{ source: FOOTWAYS, target: FOOTWAYS, at: 'crossing', joinDist: 0 }]);

      row.at = 'end';
      info = Accept.check();
      assert.isFalse(info.isOk);
      assert.sameMembers([...row.invalid], ['joinDist']);

      row.at = 'somewhere';
      Accept.check();
      assert.sameMembers([...row.invalid], ['at']);
    });

    it('keeps conditions that weren\'t changed exactly as they were, however they\'re written', () => {
      // A list of one would come back as `=` if it were read from its text.
      const odd = { geometry: 'line', props: [{ key: 'highway', op: 'in', value: ['footway'] }, { key: ['foot', 'bicycle'], value: 'designated' }] };
      const ds = dataset();
      ds.conflation.joins = [{ source: odd, target: ANY_LINE, at: 'end', joinDist: 3 }];

      const info = step(Rapid.UiRapidDatasetAccept, ds).check();
      assert.isTrue(info.isOk);
      assert.deepEqual(info.joins[0].source, odd);
    });

    it('says in its panel when nothing can be accepted, or nothing is joined', () => {
      const Accept = step(Rapid.UiRapidDatasetAccept, dataset({ conflated: false, dictionary: null }));
      $container.call(Accept.render);
      assert.isFalse($container.select('.accept-no-transform').classed('hide'));
      assert.isFalse($container.select('.accept-not-matching').classed('hide'));
      assert.isTrue(Accept.status().isOff);

      Accept.isMatching = true;
      Accept.hasTransform = true;
      $container.call(Accept.render);
      assert.isTrue($container.select('.accept-no-transform').classed('hide'));
      assert.isTrue($container.select('.accept-not-matching').classed('hide'));
      assert.isFalse(Accept.status().isOff);
    });

    it('adds a row, restores the defaults and removes a row from its table', () => {
      const ds = dataset();
      ds.conflation.joins = [];
      const Accept = step(Rapid.UiRapidDatasetAccept, ds);
      Accept.on('change', () => $container.call(Accept.render));   // as the screen does
      $container.call(Accept.render);
      assert.strictEqual($container.selectAll('.join-table .rule-row').size(), 0);

      $container.select('.rules-add-rule').node().click();
      assert.strictEqual($container.selectAll('.join-table .rule-row').size(), 1);
      assert.isTrue(Accept.check().isOk);
      assert.lengthOf(Accept.check().joins, 1);

      // A row is edited through its inputs
      const textarea = $container.select('.rule-row .field-targetProps').node();
      textarea.value = 'highway=steps';
      textarea.dispatchEvent(new Event('change'));
      assert.deepEqual(Accept.check().joins[0].target.props, [{ key: 'highway', value: 'steps' }]);

      const select = $container.select('.rule-row .field-at').node();
      select.value = 'crossing';
      select.dispatchEvent(new Event('change'));
      assert.strictEqual(Accept.check().joins[0].at, 'crossing');
      assert.isTrue($container.select('.rule-row .field-joinDist').property('disabled'));

      $container.select('.rule-action-trash').node().dispatchEvent(new Event('click'));
      assert.strictEqual($container.selectAll('.join-table .rule-row').size(), 0);

      $container.select('.rules-restore-defaults').node().click();
      assert.strictEqual($container.selectAll('.join-table .rule-row').size(), 3);
    });
  });


  describe('UiRapidDatasetFilter', () => {
    it('leaves nothing out while matching is off, whatever its switch says', () => {
      const ds = dataset({ conflated: false });
      const Filter = step(Rapid.UiRapidDatasetFilter, ds);
      assert.isTrue(Filter.status().isOff);
      assert.isFalse(Filter.check().showMatched);

      $container.call(Filter.render);
      assert.isFalse($container.select('.filter-not-matching').classed('hide'));

      Filter.isMatching = true;
      $container.call(Filter.render);
      assert.isFalse(Filter.status().isOff);
      assert.isTrue($container.select('.filter-not-matching').classed('hide'));
    });

    it('shows what\'s already mapped when its switch is on', () => {
      const Filter = step(Rapid.UiRapidDatasetFilter);
      $container.call(Filter.render);

      const input = $container.select('.row-showmatched input').node();
      assert.isFalse(input.checked);
      input.checked = true;
      input.dispatchEvent(new Event('input'));

      assert.isTrue(Filter.check().showMatched);
      assert.isTrue(Filter.status().isOff);   // nothing is left out
    });
  });


  describe('UiRapidDatasetTransform', () => {
    it('gives the transforms back in order', () => {
      const ds = dataset();
      ds.dictionary.transforms = [
        { order: 5, function: 'copy', source: 'b', target: 'b' },
        { order: 2, function: 'constant', source: 'x', target: 'highway', params: 'footway' },
        { order: 3, function: 'ignore', source: 'id', target: 'y', isID: true }
      ];
      const info = step(Rapid.UiRapidDatasetTransform, ds).check();

      assert.isTrue(info.isOk);
      assert.isFalse(info.isDefault);
      assert.deepEqual(info.transforms.map(row => [row.order, row.function, row.source, row.target]), [
        [0, 'constant', '', 'highway'],   // a constant has no source
        [1, 'ignore', 'id', ''],          // an ignored attribute has no target
        [2, 'copy', 'b', 'b']
      ]);
      assert.deepEqual(ds.dictionary.transforms.map(row => row.order), [5, 2, 3]);   // the dataset's own aren't touched
    });

    it('is off without transforms, and offers to make some', () => {
      const Transform = step(Rapid.UiRapidDatasetTransform, dataset({ dictionary: null }));
      Transform.on('change', () => $container.call(Transform.render));   // as the screen does
      assert.isTrue(Transform.status().isOff);

      $container.call(Transform.render);
      assert.strictEqual($container.selectAll('.transform-table').size(), 0);

      $container.select('.transform-create-default').node().dispatchEvent(new Event('click'));
      assert.isTrue(Transform.check().isDefault);
      assert.isFalse(Transform.status().isOff);
      assert.strictEqual($container.selectAll('.transform-row').size(), 1);
    });

    it('can\'t be changed for a dataset that a service provides', () => {
      const Transform = step(Rapid.UiRapidDatasetTransform, dataset({ custom: false, serviceID: 'esri' }));
      $container.call(Transform.render);

      assert.isTrue($container.select('.transform-table').classed('disabled'));
      assert.strictEqual($container.selectAll('.transform-add-more').size(), 0);
      assert.isTrue($container.select('.transform-source input').property('disabled'));
    });
  });


  describe('UiRapidDatasetFlow', () => {
    const STEPS = ['source', 'transform', 'match', 'filter', 'accept'];
    const status = (props = {}) => Object.assign({ isOk: true, isOff: false, summary: '' }, props);

    it('draws a box for each step, in order, with an arrow into every box but the first', () => {
      const Flow = new Rapid.UiRapidDatasetFlow(context);
      $container.call(Flow.render);

      assert.strictEqual($container.select('.dataset-flow').attr('role'), 'tablist');
      const boxes = $container.selectAll('.flow-step').nodes();
      assert.deepEqual(boxes.map(node => node.className.split(' ')[1]), STEPS.map(stepID => `flow-step-${stepID}`));
      assert.isTrue(boxes.every(node => node.getAttribute('role') === 'tab'));
      assert.strictEqual($container.selectAll('.flow-arrow').size(), 4);
    });

    it('marks the chosen box, and the boxes of steps that are off or need fixing', () => {
      const Flow = new Rapid.UiRapidDatasetFlow(context);
      Flow.selectedID = 'match';
      Flow.statuses = new Map([
        ['source', status()],
        ['transform', status({ summary: '3 rows' })],
        ['match', status()],
        ['filter', status({ isOff: true })],
        ['accept', status({ isOk: false })]
      ]);
      $container.call(Flow.render);

      const box = stepID => $container.select(`.flow-step-${stepID}`);
      assert.deepEqual(STEPS.map(stepID => box(stepID).attr('aria-selected')), ['false', 'false', 'true', 'false', 'false']);
      assert.deepEqual(STEPS.map(stepID => box(stepID).attr('tabindex')), ['-1', '-1', '0', '-1', '-1']);   // the arrow keys go between them
      assert.deepEqual(STEPS.map(stepID => box(stepID).classed('off')), [false, false, false, true, false]);
      assert.deepEqual(STEPS.map(stepID => box(stepID).classed('invalid')), [false, false, false, false, true]);
      assert.strictEqual(box('transform').select('.flow-step-summary').text(), '3 rows');
      assert.strictEqual(box('match').attr('aria-controls'), Flow.panelID('match'));
    });

    it('says which step was chosen, with a click or with the arrow keys', () => {
      const Flow = new Rapid.UiRapidDatasetFlow(context);
      const chosen = [];
      Flow.on('select', stepID => { chosen.push(stepID); });
      $container.call(Flow.render);
      const box = stepID => $container.select(`.flow-step-${stepID}`).node();
      const press = (stepID, key) => box(stepID).dispatchEvent(new KeyboardEvent('keydown', { key: key }));

      box('filter').click();
      box('filter').click();          // it's chosen already
      press('filter', 'ArrowRight');
      press('accept', 'ArrowRight');  // there's nothing after the last
      press('accept', 'Home');
      press('source', 'ArrowLeft');   // nor before the first
      press('source', 'End');
      press('accept', 'ArrowLeft');
      press('filter', 'a');

      assert.deepEqual(chosen, ['filter', 'accept', 'source', 'accept', 'filter']);
      assert.strictEqual(Flow.selectedID, 'filter');
    });
  });


  describe('UiRapidDatasetSource', () => {
    it('needs a name', () => {
      const Source = step(Rapid.UiRapidDatasetSource);
      assert.isTrue(Source.check().isOk);
      assert.strictEqual(Source.check().name, 'Test');
      assert.strictEqual(Source.check().color, '#da26d3');

      $container.call(Source.render);
      const input = $container.select('.row-name input').node();
      assert.strictEqual(input.value, 'Test');

      input.value = '  ';
      input.dispatchEvent(new Event('input'));
      assert.isFalse(Source.check().isOk);
      assert.isFalse(Source.status().isOk);

      input.value = ' Sidewalks ';
      input.dispatchEvent(new Event('input'));
      assert.isTrue(Source.check().isOk);
      assert.strictEqual(Source.check().name, 'Sidewalks');
    });

    it('only lets the color of a service\'s dataset be changed', () => {
      const Source = step(Rapid.UiRapidDatasetSource, dataset({ custom: false, serviceID: 'esri' }));
      $container.call(Source.render);

      assert.isFalse($container.select('.source-locked').classed('hide'));
      assert.isTrue($container.select('.row-name input').property('disabled'));
      assert.isTrue($container.select('.row-description textarea').property('disabled'));
      assert.strictEqual($container.selectAll('.rapid-colorpicker-wrap').size(), 1);
    });
  });


  describe('the screen', () => {
    // The screen with its modal's content in the test's container
    function screenFor(ds) {
      const Settings = new Rapid.UiRapidDatasetSettings(context);
      Settings.Modal = { $content: $container, isShown: true, close: () => {} };
      Settings.dataset = ds;
      return Settings;
    }

    it('has a heading with the dataset\'s name, the flow chart, one step\'s panel and the buttons, in that order', () => {
      screenFor(dataset());
      const sections = $container.selectAll(':scope > *').nodes().map(node => node.className);
      assert.strictEqual($container.select('.dataset-settings-name').text(), 'Test');
      assert.deepEqual(sections, [
        'modal-section modal-heading',
        'modal-section dataset-flow-section',
        'dataset-settings-wrap',
        'modal-section buttons'
      ]);
      assert.strictEqual($container.selectAll('.dataset-step-panel').size(), 1);
      assert.strictEqual($container.selectAll('.dataset-settings-wrap .dataset-transform').size(), 1);   // it opens on Transform
    });

    it('needs fixing in the Source step when the dataset has no name', () => {
      const Settings = screenFor(dataset());
      $container.select('.flow-step-source').node().click();
      const input = $container.select('.row-name input').node();
      input.value = '';
      input.dispatchEvent(new Event('input'));

      assert.strictEqual(Settings.step, 'source');
      assert.isTrue($container.select('.flow-step-source').classed('invalid'));
      assert.isTrue($container.select('.ok-button').classed('disabled'));
      assert.strictEqual($container.select('.dataset-settings-name').text(), '');
    });

    it('shows the panel of the step that\'s chosen in the flow chart, and keeps what was done in the others', () => {
      const Settings = screenFor(dataset({ conflated: false }));

      $container.select('.flow-step-match').node().click();
      assert.strictEqual(Settings.step, 'match');
      assert.strictEqual($container.selectAll('.dataset-step-panel').size(), 1);
      assert.strictEqual($container.selectAll('.dataset-settings-wrap .dataset-match').size(), 1);
      const panel = $container.select('.dataset-step-panel');
      assert.strictEqual(panel.attr('role'), 'tabpanel');
      assert.strictEqual(panel.attr('aria-labelledby'), $container.select('.flow-step-match').attr('id'));

      // Turn matching on: the Match box isn't off anymore, and neither is the Filter box after it
      assert.isTrue($container.select('.flow-step-match').classed('off'));
      const input = $container.select('.row-conflated input').node();
      input.checked = true;
      input.dispatchEvent(new Event('input'));
      assert.isFalse($container.select('.flow-step-match').classed('off'));
      assert.isFalse($container.select('.flow-step-filter').classed('off'));

      // Away and back: the switch is as it was left
      $container.select('.flow-step-accept').node().click();
      assert.strictEqual($container.selectAll('.dataset-match').size(), 0);
      $container.select('.flow-step-match').node().click();
      assert.isTrue($container.select('.row-conflated input').property('checked'));
    });

    it('marks the box of a step that needs fixing, and OK goes there instead of saving', () => {
      const ds = dataset();
      const Settings = screenFor(ds);

      Settings.Accept.RulesTable.rows[0].targetProps = 'highway=';
      Settings.render();
      assert.isTrue($container.select('.flow-step-accept').classed('invalid'));
      assert.isTrue($container.select('.ok-button').classed('disabled'));

      assert.strictEqual(Settings.step, 'transform');
      $container.select('.ok-button').node().click();
      assert.strictEqual(Settings.step, 'accept');
      assert.isTrue($container.select('.rule-row .field-targetProps').classed('invalid'));
      assert.strictEqual(ds.conflation.joins[0].target.props[0].value, 'var(path_highway_values)');   // nothing was saved
    });
  });
});
