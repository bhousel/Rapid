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

  const FOOTWAYS = { geometry: 'line', when: 'highway == "footway"' };
  const ANY_LINE = { geometry: 'line' };

  // Settings like the ones a dataset starts with (see `conflationDefaults`)
  function defaults() {
    return {
      showMatched: false,
      rules: [{ source: { geometry: 'line' }, target: { geometry: 'line' }, sameKeys: ['highway'], samePreset: true, sameDist: 3, sameAngle: 30 }],
      joinEnds: true,
      joinCrossings: true
    };
  }

  // Just what the screen reads of a dataset
  function dataset(props = {}) {
    return Object.assign({
      id: 'test',
      custom: true,
      conflated: true,
      conflation: defaults(),
      dictionary: { transforms: [{ order: 0, value: 'highway', target: 'highway' }] },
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

    it('shows the condition on each side, in CEL', () => {
      const ds = dataset();
      ds.conflation.rules = [{ source: FOOTWAYS, target: ANY_LINE, sameDist: 3 }];
      const rows = step(Rapid.UiRapidDatasetMatch, ds).RulesTable.rows;
      assert.deepEqual(rows.map(row => [row.source, row.sourceWhen, row.target, row.targetWhen]), [['line', 'highway == "footway"', 'line', '']]);
    });

    it('shows the conditions of before (`props`) in CEL, and gives them back that way', () => {
      const ds = dataset();
      ds.conflation.rules = [{ source: { geometry: 'line', props: [{ key: 'highway', op: 'in', value: 'var(path_highway_values)' }, { key: 'tunnel', op: '!exists' }] }, target: ANY_LINE, sameDist: 3 }];
      const Match = step(Rapid.UiRapidDatasetMatch, ds);
      assert.strictEqual(Match.RulesTable.rows[0].sourceWhen, 'highway in path_highway_values && tunnel == null');
      assert.deepEqual(Match.check().rules[0].source, { geometry: 'line', when: 'highway in path_highway_values && tunnel == null' });
    });

    it('takes the condition that was typed', () => {
      const ds = dataset();
      ds.conflation.rules = [{ source: ANY_LINE, target: ANY_LINE, sameDist: 3 }];
      const Match = step(Rapid.UiRapidDatasetMatch, ds);
      Match.RulesTable.rows[0].sourceWhen = 'highway == "footway"';
      Match.RulesTable.rows[0].targetWhen = ' highway in ["cycleway", "path"] && foot in ["designated", "yes"] ';

      const info = Match.check();
      assert.isTrue(info.isOk);
      assert.deepEqual(info.rules[0].source, FOOTWAYS);
      assert.deepEqual(info.rules[0].target, { geometry: 'line', when: 'highway in ["cycleway", "path"] && foot in ["designated", "yes"]' });
    });

    it('marks what can\'t be read, and isn\'t ok until it\'s fixed', () => {
      const Match = step(Rapid.UiRapidDatasetMatch);
      const row = Match.RulesTable.rows[0];
      row.targetWhen = 'highway ==';
      row.sameDist = 'near';

      assert.isFalse(Match.check().isOk);
      assert.sameMembers([...row.invalid], ['targetWhen', 'sameDist']);
      assert.isFalse(Match.status().isOk);

      row.targetWhen = 'highway == "footway"';
      row.sameDist = '5';
      assert.isTrue(Match.check().isOk);
      assert.isTrue(Match.status().isOk);
    });

    it('has no condition left when the text is cleared', () => {
      const ds = dataset();
      ds.conflation.rules = [{ source: FOOTWAYS, target: ANY_LINE, sameDist: 3 }];
      const Match = step(Rapid.UiRapidDatasetMatch, ds);
      Match.RulesTable.rows[0].sourceWhen = '  ';

      const info = Match.check();
      assert.isTrue(info.isOk);
      assert.deepEqual(info.rules[0].source, ANY_LINE);
    });

    it('only gives back the rows that are valid', () => {
      const ds = dataset();
      ds.conflation.rules = [
        { source: ANY_LINE, target: ANY_LINE, sameDist: 3 },
        { source: ANY_LINE, target: ANY_LINE, sameDist: 3 },
        { source: FOOTWAYS, target: FOOTWAYS, sameDist: 3 }
      ];
      const Match = step(Rapid.UiRapidDatasetMatch, ds);
      const rows = Match.RulesTable.rows;
      rows[0].sourceWhen = 'highway == "footway" &&';
      rows[1].source = 'squiggle';

      const info = Match.check();
      assert.isFalse(info.isOk);
      assert.sameMembers([...rows[0].invalid], ['sourceWhen']);
      assert.sameMembers([...rows[1].invalid], ['source']);
      assert.isEmpty(rows[2].invalid);
      assert.deepEqual(info.rules, [ds.conflation.rules[2]]);
    });

    it('adds a row, restores the defaults and removes a row from its table', () => {
      const ds = dataset();
      ds.conflation.rules = [];
      const Match = step(Rapid.UiRapidDatasetMatch, ds);
      Match.on('change', () => $container.call(Match.render));   // as the screen does
      $container.call(Match.render);
      assert.strictEqual($container.selectAll('.match-table .rule-row').size(), 0);

      $container.select('.rules-add-rule').node().click();
      assert.strictEqual($container.selectAll('.match-table .rule-row').size(), 1);
      assert.isTrue(Match.check().isOk);
      assert.lengthOf(Match.check().rules, 1);

      // A row is edited through its inputs
      const textarea = $container.select('.rule-row .field-targetWhen').node();
      textarea.value = 'highway == "steps"';
      textarea.dispatchEvent(new Event('change'));
      assert.strictEqual(Match.check().rules[0].target.when, 'highway == "steps"');

      $container.select('.rule-action-trash').node().dispatchEvent(new Event('click'));
      assert.strictEqual($container.selectAll('.match-table .rule-row').size(), 0);

      $container.select('.rules-restore-defaults').node().click();
      assert.strictEqual($container.selectAll('.match-table .rule-row').size(), 6);   // lines, buildings, and four for points

      // The buildings rule's overlap shows as a percent, and is kept as a share
      const building = Match.check().rules.find(rule => rule.source.geometry === 'area');
      assert.strictEqual(building.minOverlap, 0.5);
      const overlap = $container.selectAll('.rule-row .field-minOverlap').nodes().map(node => node.value);
      assert.deepEqual(overlap, ['', '50', '', '', '', '']);

      // The address rules show their keys
      const keys = $container.selectAll('.rule-row .field-sameKeys').nodes().map(node => node.value);
      assert.deepEqual(keys, ['highway', '', 'addr:housenumber, addr:street', 'addr:housenumber, addr:street', '', '']);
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
    it('gives the dataset\'s choices back when nothing is changed', () => {
      const info = step(Rapid.UiRapidDatasetAccept).check();
      assert.deepEqual(info, { isOk: true, joinEnds: true, joinCrossings: true });

      const ds = dataset();
      ds.conflation.joinEnds = false;
      assert.deepEqual(step(Rapid.UiRapidDatasetAccept, ds).check(), { isOk: true, joinEnds: false, joinCrossings: true });
    });

    it('has a switch for each kind of join, and says that it changed', () => {
      const Accept = step(Rapid.UiRapidDatasetAccept);
      let numChanges = 0;
      Accept.on('change', () => { numChanges++; });
      $container.call(Accept.render);

      const ends = $container.select('.row-joinends input').node();
      const crossings = $container.select('.row-joincrossings input').node();
      assert.isTrue(ends.checked);
      assert.isTrue(crossings.checked);
      assert.isNotEmpty($container.select('.joinends-help').text());
      assert.isNotEmpty($container.select('.joincrossings-help').text());

      crossings.checked = false;
      crossings.dispatchEvent(new Event('input'));
      assert.strictEqual(numChanges, 1);
      assert.deepEqual(Accept.check(), { isOk: true, joinEnds: true, joinCrossings: false });

      ends.checked = false;
      ends.dispatchEvent(new Event('input'));
      assert.deepEqual(Accept.check(), { isOk: true, joinEnds: false, joinCrossings: false });

      // Drawn again, the switches are as they were left
      $container.call(Accept.render);
      assert.isFalse($container.select('.row-joinends input').property('checked'));
      assert.isFalse($container.select('.row-joincrossings input').property('checked'));
    });

    it('says in its box what a new line is joined at', () => {
      const ds = dataset();
      const Accept = step(Rapid.UiRapidDatasetAccept, ds);
      const both = Accept.status().summary;

      ds.conflation.joinCrossings = false;
      Accept.reset();
      const ends = Accept.status().summary;

      ds.conflation.joinEnds = false;
      Accept.reset();
      const none = Accept.status().summary;

      ds.conflation.joinCrossings = true;
      Accept.reset();
      const crossings = Accept.status().summary;

      assert.lengthOf(new Set([both, ends, none, crossings]), 4);   // each says something else

      // The joins don't need matching
      ds.conflation.joinEnds = true;
      Accept.reset();
      Accept.isMatching = false;
      assert.strictEqual(Accept.status().summary, both);
      assert.isTrue(Accept.status().isOk);
    });

    it('says in its panel when nothing can be accepted, and its switches work with Match off', () => {
      const Accept = step(Rapid.UiRapidDatasetAccept, dataset({ conflated: false, dictionary: null }));
      $container.call(Accept.render);
      assert.isFalse($container.select('.accept-no-transform').classed('hide'));
      assert.isFalse($container.select('.row-joinends').classed('disabled'));
      assert.isTrue(Accept.status().isOff);

      Accept.hasTransform = true;
      $container.call(Accept.render);
      assert.isTrue($container.select('.accept-no-transform').classed('hide'));
      assert.isFalse(Accept.status().isOff);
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


  describe('UiRapidDatasetClean', () => {
    it('merges points closer than 10 cm, and leaves out lines under 20 cm and areas under 400 cm², unless the dataset says otherwise', () => {
      const Clean = step(Rapid.UiRapidDatasetClean);
      assert.deepEqual(Clean.check(), { isOk: true, clean: { mergeMeters: 0.1, minLineMeters: 0.2, minAreaMeters: 0.04, leaveOut: [], cutAt: [] } });
      assert.isFalse(Clean.status().isOff);

      const Off = step(Rapid.UiRapidDatasetClean, dataset({ clean: { mergeMeters: 0, minLineMeters: 0, minAreaMeters: 0 } }));
      assert.isTrue(Off.status().isOff);
    });

    it('takes the numbers that were typed, and isn\'t ok with one below 0', () => {
      const Clean = step(Rapid.UiRapidDatasetClean);
      Clean.on('change', () => $container.call(Clean.render));   // as the screen does
      $container.call(Clean.render);

      const type = (id, text) => {
        const input = $container.select(`.row-${id} input`).node();
        input.value = text;
        input.dispatchEvent(new Event('input'));
      };
      type('merge', '');        // empty is 0: merge nothing
      type('minline', '0.5');
      assert.deepEqual(Clean.check(), { isOk: true, clean: { mergeMeters: 0, minLineMeters: 0.5, minAreaMeters: 0.04, leaveOut: [], cutAt: [] } });

      type('minarea', '-2');
      assert.isFalse(Clean.check().isOk);
      assert.isFalse(Clean.status().isOk);
      assert.isTrue($container.select('.row-minarea input').classed('invalid'));
    });

    it('takes conditions that leave features out, and says how many of the loaded features each would', () => {
      const ds = dataset({ spatialID: 'test', clean: { mergeMeters: 0, minLineMeters: 0, minAreaMeters: 0, leaveOut: ['status == "retired"'] } });
      context.systems.spatial = { getAllItems: () => [{ properties: { status: 'retired' } }, { properties: { status: 'active' } }, { properties: {} }] };
      try {
        const Clean = step(Rapid.UiRapidDatasetClean, ds);
        Clean.on('change', () => $container.call(Clean.render));
        $container.call(Clean.render);
        assert.isFalse(Clean.status().isOff);
        assert.match(Clean.status().summary, /drops/);
        assert.strictEqual($container.select('.leaveout-condition').property('value'), 'status == "retired"');
        assert.match($container.select('.leaveout-count').text(), /leave_out\.count/);

        $container.select('.leaveout-add').node().dispatchEvent(new Event('click'));
        const textarea = $container.selectAll('.leaveout-condition').nodes()[1];
        textarea.value = 'status ==';
        textarea.dispatchEvent(new Event('change'));
        assert.isFalse(Clean.check().isOk);
        assert.isTrue(textarea.classList.contains('invalid'));

        textarea.value = ' status == "active" ';
        textarea.dispatchEvent(new Event('change'));
        assert.deepEqual(Clean.check().clean.leaveOut, ['status == "retired"', 'status == "active"']);

        $container.select('.leaveout-action-trash').node().dispatchEvent(new Event('click'));
        assert.deepEqual(Clean.check().clean.leaveOut, ['status == "active"']);
      } finally {
        delete context.systems.spatial;
      }
    });

    it('takes the fields to cut lines at, and offers those of the loaded data that have stretches', () => {
      const ds = dataset({ spatialID: 'test' });
      const rules = JSON.stringify([{ value: 'sidewalk', between: [0, 0.5] }, { value: 'crosswalk', between: [0.5, 1] }]);
      context.systems.spatial = { getAllItems: () => [{ properties: { subclass_rules: rules, road_surface: '[{"value":"paved","between":[0,1]}]', name: 'x' } }] };
      try {
        const Clean = step(Rapid.UiRapidDatasetClean, ds);
        Clean.on('change', () => $container.call(Clean.render));
        $container.call(Clean.render);
        assert.deepEqual($container.selectAll('.cutat-add').nodes().map(node => node.textContent), ['subclass_rules', 'road_surface']);

        $container.select('.cutat-add').node().dispatchEvent(new Event('click'));
        assert.deepEqual(Clean.check().clean.cutAt, ['subclass_rules']);
        assert.deepEqual($container.selectAll('.cutat-add').nodes().map(node => node.textContent), ['road_surface']);

        const input = $container.select('.cutat-fields').node();
        input.value = ' subclass_rules ,, road_surface ';
        input.dispatchEvent(new Event('change'));
        assert.deepEqual(Clean.check().clean.cutAt, ['subclass_rules', 'road_surface']);
        assert.isTrue($container.select('.cutat-found').classed('hide'));
      } finally {
        delete context.systems.spatial;
      }
    });

    it('only leaves features out for a dataset from a vector tile service', () => {
      const services = context.services;
      context.services = { overture: { canLeaveOut: true } };
      try {
        const ds = dataset({ custom: false, serviceID: 'overture', clean: { mergeMeters: 0.1, minLineMeters: 0.2, minAreaMeters: 0.04, leaveOut: [], cutAt: [] } });
        const Clean = step(Rapid.UiRapidDatasetClean, ds);
        Clean.on('change', () => $container.call(Clean.render));
        $container.call(Clean.render);

        assert.isTrue(Clean.isAvailable);
        assert.isTrue(Clean.isFromTiles);
        assert.isTrue(Clean.status().isOff, 'the settings of shapes don\'t apply');
        assert.isFalse($container.select('.clean-tiles').classed('hide'));
        assert.isTrue($container.select('.row-merge input').property('disabled'));
        assert.isFalse($container.select('.leaveout-add').empty());

        $container.select('.leaveout-add').node().dispatchEvent(new Event('click'));
        const textarea = $container.select('.leaveout-condition').node();
        textarea.value = 'double(confidence) < 0.7';
        textarea.dispatchEvent(new Event('change'));
        assert.deepEqual(Clean.check().clean, { mergeMeters: 0.1, minLineMeters: 0.2, minAreaMeters: 0.04, leaveOut: ['double(confidence) < 0.7'], cutAt: [] });
        assert.isFalse(Clean.status().isOff);
      } finally {
        context.services = services;
      }
    });

    it('can\'t be set up for a dataset that a service provides', () => {
      const Clean = step(Rapid.UiRapidDatasetClean, dataset({ custom: false, serviceID: 'esri' }));
      $container.call(Clean.render);

      assert.isTrue(Clean.status().isOff);
      assert.isFalse($container.select('.clean-locked').classed('hide'));
      assert.isTrue($container.select('.row-merge input').property('disabled'));
    });
  });


  describe('UiRapidDatasetTransform', () => {
    // Features as the dataset's loaded data, for the step to try the rows on
    function withFeatures(properties, fn) {
      context.systems.spatial = { getAllItems: () => properties.map(p => ({ properties: p })) };
      try {
        fn();
      } finally {
        delete context.systems.spatial;
      }
    }

    it('gives the transforms back in order, without the rows that aren\'t filled in', () => {
      const ds = dataset();
      ds.dictionary.transforms = [
        { order: 5, value: 'b', target: 'b' },
        { order: 2, value: ' "footway" ', target: 'highway ' },
        { order: 3, target: 'y' },
        { order: 4, copyAll: true }
      ];
      const info = step(Rapid.UiRapidDatasetTransform, ds).check();

      assert.isTrue(info.isOk);
      assert.isFalse(info.isDefault);
      assert.deepEqual(info.transforms, [
        { order: 0, value: '"footway"', target: 'highway' },
        { order: 2, copyAll: true },
        { order: 3, value: 'b', target: 'b' }
      ]);
      assert.deepEqual(ds.dictionary.transforms.map(row => row.order), [5, 2, 3, 4]);   // the dataset's own aren't touched
    });

    it('isn\'t OK while an expression can\'t be parsed, and marks it', () => {
      const ds = dataset();
      ds.dictionary.transforms = [{ order: 0, value: 'width >', target: 'width' }];
      const Transform = step(Rapid.UiRapidDatasetTransform, ds);
      assert.isFalse(Transform.check().isOk);
      assert.isFalse(Transform.status().isOk);

      $container.call(Transform.render);
      assert.isTrue($container.select('.transform-expression').classed('invalid'));
      assert.isTrue($container.select('.transform-result-tags').classed('error'));
    });

    it('shows the fields a row reads, and what it gives the sample feature', () => {
      const ds = dataset();
      ds.dictionary.transforms = [
        { order: 0, value: 'road_type == "3" ? {"highway": "footway", "footway": "sidewalk"} : {}' },
        { order: 1, value: 'fields["addr:street"]', target: 'addr:street' },
        { order: 2, value: 'width', target: 'width' }
      ];
      withFeatures([{ road_type: '3', 'addr:street': 'Main St' }, { road_type: '1', 'addr:street': 'Pine St', width: 2 }], () => {
        const Transform = step(Rapid.UiRapidDatasetTransform, ds);
        Transform.on('change', () => $container.call(Transform.render));   // as the screen does
        $container.call(Transform.render);

        const texts = sel => $container.selectAll(sel).nodes().map(node => node.textContent);
        assert.deepEqual(texts('.transform-row .transform-sources'), ['road_type', 'addr:street', 'width']);
        assert.deepEqual(texts('.transform-result-tags').slice(0, 2), ['highway=footway\nfootway=sidewalk', 'addr:street=Main St']);
        assert.match(texts('.transform-result-tags')[2], /result\.missing/, 'the feature has no width, which isn\'t an error');
        assert.deepEqual($container.selectAll('.transform-result-tags').nodes().map(node => node.classList.contains('nothing')), [false, false, true]);
        assert.deepEqual([...Transform._results(Transform._features()).values()].map(result => result.given), [1, 2, 1], 'the features each row gives a tag to');

        $container.select('.transform-sample-next').node().dispatchEvent(new Event('click'));
        assert.deepEqual(texts('.transform-result-tags').slice(1), ['addr:street=Pine St', 'width=2']);
        assert.match(texts('.transform-result-tags')[0], /result\.nothing/, 'nothing, for the second feature');
      });
    });

    it('lists the fields of the loaded data, and the paths into JSON, and adds a row for one', () => {
      const ds = dataset();
      ds.dictionary.transforms = [{ order: 0, value: 'names.primary', target: 'name' }];
      withFeatures([{ 'addr:street': 'Main St', names: '{"primary":"A","common":{"en-US":"B"}}' }, { names: '{"primary":"C"}' }], () => {
        const Transform = step(Rapid.UiRapidDatasetTransform, ds);
        Transform.on('change', () => $container.call(Transform.render));
        $container.call(Transform.render);

        const rows = $container.selectAll('.fields-row').nodes().map(node =>
          ['.fields-path', '.fields-example', '.fields-count', '.fields-rows'].map(sel => node.querySelector(sel).textContent));
        assert.deepEqual(rows, [
          ['fields["addr:street"]', 'Main St', '1', 'Missing en translation: rapid_dataset_settings.transform.data_fields.left_out'],
          ['names', '', '2', '0'],
          ['names.primary', 'A', '2', '0'],
          ['names.common', '', '1', '0'],
          ['names.common["en-US"]', 'B', '1', '0']
        ]);

        $container.select('.fields-row .fields-action-add').node().dispatchEvent(new Event('click'));
        assert.deepEqual(Transform.check().transforms[1], { order: 1, value: 'fields["addr:street"]', target: 'addr:street' });
        assert.strictEqual($container.select('.fields-row .fields-rows').text(), '1');
      });
    });

    it('makes a lookup table of a field\'s values, and a row that gives their tags', () => {
      const ds = dataset();
      ds.dictionary.transforms = [];
      withFeatures([{ road_type: 3 }, { road_type: 5 }, { road_type: 3 }, { other: 'x' }], () => {
        const Transform = step(Rapid.UiRapidDatasetTransform, ds);
        Transform.on('change', () => $container.call(Transform.render));
        $container.call(Transform.render);

        const $field = $container.selectAll('.fields-row').filter(d => d.path === 'road_type');
        $field.select('.fields-action-table').node().dispatchEvent(new Event('click'));

        const info = Transform.check();
        assert.deepEqual(info.transforms, [{ order: 0, value: 'lookup("road_type", road_type)' }]);
        assert.deepEqual(info.tables.map(table => table.toJSON()), [{ id: 'road_type', rows: { 3: {}, 5: {} } }]);

        const values = () => $container.selectAll('.transform-lookup .lookup-row').nodes().map(node =>
          [node.querySelector('.lookup-value input').value, node.querySelector('.lookup-count').textContent]);
        assert.deepEqual(values(), [['3', '2'], ['5', '1']], 'the most common first');

        // The tags of a value, one to a line
        const textarea = $container.select('.transform-lookup .lookup-tags-text').node();
        textarea.value = 'highway=footway\nfootway=sidewalk\n\nsurface = paved';
        textarea.dispatchEvent(new Event('change'));
        assert.deepEqual(Transform.check().tables[0].lookup(3), { highway: 'footway', footway: 'sidewalk', surface: 'paved' });
        assert.strictEqual($container.select('.transform-row .transform-result-tags').text(), 'highway=footway\nfootway=sidewalk\nsurface=paved');
      });
    });

    it('keeps tags that can\'t be read as typed, and isn\'t OK until they can', () => {
      const ds = dataset();
      ds.dictionary.transforms = [{ order: 0, value: 'lookup("t", a)' }];
      withFeatures([{ a: '1' }], () => {
        const Transform = step(Rapid.UiRapidDatasetTransform, ds);
        Transform.on('change', () => $container.call(Transform.render));
        $container.call(Transform.render);

        // There's no table "t": adding a value makes one
        assert.isTrue($container.select('.transform-lookup-about').classed('step-note'));
        $container.select('.lookup-add-value').node().dispatchEvent(new Event('click'));
        const input = $container.select('.lookup-row .lookup-value input').node();
        input.value = '1';
        input.dispatchEvent(new Event('change'));

        const textarea = $container.select('.lookup-tags-text').node();
        textarea.value = 'highway';
        textarea.dispatchEvent(new Event('change'));
        assert.isFalse(Transform.check().isOk);
        assert.isTrue($container.select('.lookup-tags-text').classed('invalid'));
        assert.strictEqual($container.select('.lookup-tags-text').property('value'), 'highway');

        textarea.value = 'highway=path';
        textarea.dispatchEvent(new Event('change'));
        assert.isTrue(Transform.check().isOk);
        assert.deepEqual(Transform.check().tables.map(table => table.toJSON()), [{ id: 't', rows: { 1: { highway: 'path' } } }]);
      });
    });

    it('uses the saved tables, says which other datasets use one, and adds the values it\'s missing', () => {
      const roadTypes = new Rapid.RapidLookupTable('road_types', [['3', { highway: 'footway' }]]);
      const other = { id: 'other', getLabel: () => 'Other', dictionary: { tablesUsed: () => new Set(['road_types']) } };
      context.systems.rapid = { tables: new Map([['road_types', roadTypes]]), catalog: new Map([['other', other]]) };
      try {
        const ds = dataset();
        ds.dictionary.transforms = [{ order: 0, value: 'lookup("road_types", road_type)' }];
        withFeatures([{ road_type: '3' }, { road_type: '7' }, { road_type: '8' }], () => {
          const Transform = step(Rapid.UiRapidDatasetTransform, ds);
          Transform.on('change', () => $container.call(Transform.render));
          $container.call(Transform.render);

          assert.match($container.select('.transform-lookup-about').text(), /also_used/);
          assert.strictEqual($container.select('.transform-row .transform-result-tags').text(), 'highway=footway');
          assert.deepEqual(Transform.check().tables, [], 'nothing changed');

          $container.select('.lookup-add-missing').node().dispatchEvent(new Event('click'));
          assert.deepEqual(Transform.check().tables.map(table => [...table.rows.keys()]), [['3', '7', '8']]);
          assert.deepEqual([...roadTypes.rows.keys()], ['3'], 'the saved table isn\'t changed until OK');
        });
      } finally {
        delete context.systems.rapid;
      }
    });

    it('adds a row that copies the rest, first', () => {
      const Transform = step(Rapid.UiRapidDatasetTransform, dataset());
      Transform.on('change', () => $container.call(Transform.render));
      $container.call(Transform.render);

      $container.select('.transform-add-copyall').node().dispatchEvent(new Event('click'));
      assert.deepEqual(Transform.check().transforms, [{ order: 0, copyAll: true }, { order: 1, value: 'highway', target: 'highway' }]);
      assert.isTrue($container.select('.transform-add-copyall').classed('hide'));
      assert.isTrue($container.select('.transform-row').classed('copyall'));
    });

    it('is off without transforms, and offers to make some', () => {
      const Transform = step(Rapid.UiRapidDatasetTransform, dataset({ dictionary: null }));
      Transform.on('change', () => $container.call(Transform.render));   // as the screen does
      assert.isTrue(Transform.status().isOff);

      $container.call(Transform.render);
      assert.strictEqual($container.selectAll('.transform-row').size(), 0);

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
      assert.isTrue($container.select('.transform-expression').property('disabled'));
      assert.isTrue($container.select('.transform-target input').property('disabled'));
    });
  });


  describe('UiRapidDatasetFlow', () => {
    const STEPS = ['source', 'clean', 'transform', 'match', 'filter', 'accept'];
    const status = (props = {}) => Object.assign({ isOk: true, isOff: false, summary: '' }, props);

    it('draws a box for each step, in order, with an arrow into every box but the first', () => {
      const Flow = new Rapid.UiRapidDatasetFlow(context);
      $container.call(Flow.render);

      assert.strictEqual($container.select('.dataset-flow').attr('role'), 'tablist');
      const boxes = $container.selectAll('.flow-step').nodes();
      assert.deepEqual(boxes.map(node => node.className.split(' ')[1]), STEPS.map(stepID => `flow-step-${stepID}`));
      assert.isTrue(boxes.every(node => node.getAttribute('role') === 'tab'));
      assert.strictEqual($container.selectAll('.flow-arrow').size(), 5);
    });

    it('marks the chosen box, and the boxes of steps that are off or need fixing', () => {
      const Flow = new Rapid.UiRapidDatasetFlow(context);
      Flow.selectedID = 'match';
      Flow.statuses = new Map([
        ['source', status()],
        ['clean', status()],
        ['transform', status({ summary: '3 rows' })],
        ['match', status()],
        ['filter', status({ isOff: true })],
        ['accept', status({ isOk: false })]
      ]);
      $container.call(Flow.render);

      const box = stepID => $container.select(`.flow-step-${stepID}`);
      assert.deepEqual(STEPS.map(stepID => box(stepID).attr('aria-selected')), ['false', 'false', 'false', 'true', 'false', 'false']);
      assert.deepEqual(STEPS.map(stepID => box(stepID).attr('tabindex')), ['-1', '-1', '-1', '0', '-1', '-1']);   // the arrow keys go between them
      assert.deepEqual(STEPS.map(stepID => box(stepID).classed('off')), [false, false, false, false, true, false]);
      assert.deepEqual(STEPS.map(stepID => box(stepID).classed('invalid')), [false, false, false, false, false, true]);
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

      Settings.Match.RulesTable.rows[0].targetWhen = 'highway ==';
      Settings.render();
      assert.isTrue($container.select('.flow-step-match').classed('invalid'));
      assert.isTrue($container.select('.ok-button').classed('disabled'));

      assert.strictEqual(Settings.step, 'transform');
      $container.select('.ok-button').node().click();
      assert.strictEqual(Settings.step, 'match');
      assert.isTrue($container.select('.rule-row .field-targetWhen').classed('invalid'));
      assert.isUndefined(ds.conflation.rules[0].target.when);   // nothing was saved
    });

    it('saves the lookup tables that were changed, with the rows, on OK', () => {
      const saved = [];
      const noop = () => {};
      context.systems.rapid = { tables: new Map(), catalog: new Map(), saveTableAsync: table => saved.push(table), saveDatasetSettings: noop };
      context.systems.gfx = { scene: { dirtyLayers: noop }, immediateRedraw: noop };
      try {
        const ds = dataset({ getThumbnail: () => '', clean: {}, loadState: 'none' });
        ds.dictionary = new Rapid.RapidDataDictionary(context);
        ds.dictionary.transforms = [{ order: 0, value: 'lookup("t", a)' }];
        const Settings = screenFor(ds);

        $container.select('.lookup-add-value').node().dispatchEvent(new Event('click'));
        const input = $container.select('.lookup-row .lookup-value input').node();
        input.value = 'x';
        input.dispatchEvent(new Event('change'));
        const textarea = $container.select('.lookup-tags-text').node();
        textarea.value = 'highway=path';
        textarea.dispatchEvent(new Event('change'));

        Settings._clickedOk();
        assert.deepEqual(saved.map(table => table.toJSON()), [{ id: 't', rows: { x: { highway: 'path' } } }]);
        assert.deepEqual(ds.dictionary.toJSON().transforms, [{ order: 0, value: 'lookup("t", a)' }]);
      } finally {
        delete context.systems.rapid;
        delete context.systems.gfx;
      }
    });
  });
});
