describe('UiRapidDatasetSettings', () => {

  // The checks that the screen runs on its two tables of rules, without the screen:
  // a settings object with a dataset, and no rows copied from it yet.
  function settingsFor(conflation) {
    const settings = Object.create(Rapid.UiRapidDatasetSettings.prototype);
    settings._dataset = { conflation: conflation };
    settings._conflationRows = null;
    settings._joinRows = null;
    return settings;
  }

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


  describe('the conflation rules and the join rules', () => {
    it('come back as they were when nothing is changed', () => {
      const conflation = defaults();
      const info = settingsFor(conflation)._checkConflation();

      assert.isTrue(info.isOk);
      assert.deepEqual(info.rules, conflation.rules);
      assert.deepEqual(info.joins, conflation.joins);
    });

    it('show the conditions on each side as text', () => {
      const settings = settingsFor(defaults());
      settings._checkConflation();

      assert.deepEqual(settings._conflationRows.map(row => [row.source, row.sourceProps, row.target, row.targetProps]), [
        ['line', '', 'line', '']
      ]);
      assert.deepEqual(settings._joinRows.map(row => [row.sourceProps, row.targetProps, row.at, row.joinDist]), [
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

    it('take the conditions that were typed, in both tables', () => {
      const settings = settingsFor({ showMatched: false, rules: [{ source: ANY_LINE, target: ANY_LINE, sameDist: 3 }], joins: [{ source: ANY_LINE, target: ANY_LINE, at: 'end', joinDist: 3 }] });
      settings._checkConflation();
      settings._conflationRows[0].sourceProps = 'highway=footway';
      settings._conflationRows[0].targetProps = ' highway = cycleway , path & foot=designated,yes ';
      settings._joinRows[0].targetProps = 'highway=var(path_highway_values) & !tunnel';

      const info = settings._checkConflation();
      assert.isTrue(info.isOk);
      assert.deepEqual(info.rules[0].source, FOOTWAYS);
      assert.deepEqual(info.rules[0].target, { geometry: 'line', props: [
        { key: 'highway', op: 'in', value: ['cycleway', 'path'] },
        { key: 'foot', op: 'in', value: ['designated', 'yes'] }
      ] });
      assert.deepEqual(info.joins[0].source, ANY_LINE);
      assert.deepEqual(info.joins[0].target, { geometry: 'line', props: [
        { key: 'highway', op: 'in', value: 'var(path_highway_values)' },
        { key: 'tunnel', op: '!exists' }
      ] });
    });

    it('have no conditions left when the text is cleared', () => {
      const settings = settingsFor({ showMatched: false, rules: [], joins: [{ source: FOOTWAYS, target: FOOTWAYS, at: 'end', joinDist: 3 }] });
      settings._checkConflation();
      settings._joinRows[0].targetProps = '  ';

      const info = settings._checkConflation();
      assert.isTrue(info.isOk);
      assert.deepEqual(info.joins[0].target, ANY_LINE);
      assert.deepEqual(info.joins[0].source, FOOTWAYS);
    });

    it('mark what can\'t be read, and aren\'t ok until it\'s fixed', () => {
      const settings = settingsFor(defaults());
      settings._checkConflation();
      settings._conflationRows[0].targetProps = 'highway=';
      settings._joinRows[0].sourceProps = 'highway=footway &';
      settings._joinRows[1].source = 'squiggle';
      settings._joinRows[1].joinDist = 'far';

      const info = settings._checkConflation();
      assert.isFalse(info.isOk);
      assert.sameMembers([...settings._conflationRows[0].invalid], ['targetProps']);
      assert.sameMembers([...settings._joinRows[0].invalid], ['sourceProps']);
      assert.sameMembers([...settings._joinRows[1].invalid], ['source', 'joinDist']);
      assert.isEmpty(settings._joinRows[2].invalid);
      assert.lengthOf(info.joins, 1);   // only the rows that are valid

      settings._conflationRows[0].targetProps = 'highway=footway';
      settings._joinRows[0].sourceProps = 'highway=footway';
      settings._joinRows[1].source = 'line';
      settings._joinRows[1].joinDist = '5';
      assert.isTrue(settings._checkConflation().isOk);
    });

    it('a join where lines cross needs no distance, and a join at an end does', () => {
      const settings = settingsFor({ showMatched: false, rules: [], joins: [{ source: FOOTWAYS, target: FOOTWAYS, at: 'end', joinDist: 3 }] });
      settings._checkConflation();
      const row = settings._joinRows[0];

      row.at = 'crossing';
      row.joinDist = '';
      let info = settings._checkConflation();
      assert.isTrue(info.isOk);
      assert.deepEqual(info.joins, [{ source: FOOTWAYS, target: FOOTWAYS, at: 'crossing', joinDist: 0 }]);

      row.at = 'end';
      info = settings._checkConflation();
      assert.isFalse(info.isOk);
      assert.sameMembers([...row.invalid], ['joinDist']);

      row.at = 'somewhere';
      assert.sameMembers([...(settings._checkConflation(), row.invalid)], ['at']);
    });

    it('keep conditions that weren\'t changed exactly as they were, however they\'re written', () => {
      // A list of one would come back as `=` if it were read from its text.
      const odd = { geometry: 'line', props: [{ key: 'highway', op: 'in', value: ['footway'] }, { key: ['foot', 'bicycle'], value: 'designated' }] };
      const settings = settingsFor({ showMatched: false, rules: [], joins: [{ source: odd, target: ANY_LINE, at: 'end', joinDist: 3 }] });

      const info = settings._checkConflation();
      assert.isTrue(info.isOk);
      assert.deepEqual(info.joins[0].source, odd);
    });
  });
});
