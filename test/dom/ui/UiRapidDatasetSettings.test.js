import { matchRulesFor } from '../../../modules/core/ConflationSystem.ts';
import rapidConfig from '../../../data/rapid_config.json5';

describe('UiRapidDatasetSettings', () => {
  const context = new Rapid.MockContext();
  let $container;

  context.systems = {
    formulas: new Rapid.FormulaSystem(context),
    l10n: new Rapid.LocalizationSystem(context)
  };

  before(() => context.systems.l10n.initAsync());

  beforeEach(() => {
    $container = d3.select(document.createElement('div'));
  });

  afterEach(() => {
    $container.remove();
    delete context.systems.config;   // (some tests have one)
    context.systems.formulas = new Rapid.FormulaSystem(context);
  });

  const ANY_LINE = { geometry: 'line' };
  const SAME_LINE = 'same(tags.highway, candidate.highway) && sameKind(tags, candidate)';

  // Settings like the ones a dataset starts with (see `conflationDefaults`), and a rule
  function defaults() {
    return {
      showMatched: false,
      rules: [{ source: { geometry: 'line' }, candidate: { geometry: 'line' }, formula: SAME_LINE, sameDist: 3, sameAngle: 30 }],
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
      dictionary: { transforms: [{ order: 0, formula: '{"highway": source.highway}' }] },
      color: '#da26d3',
      sourceUrl: 'https://example.com/test.geojson',
      sourceLayers: [],
      thumbnailUrl: '',
      categories: new Set(),
      excludedFeatures: [],
      getLabel: () => 'Test',
      getDescription: () => '',
      get managedBy() { return props.custom === false ? (props.assetID || props.serviceID || null) : null; }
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

    it('marks what can\'t be read, and isn\'t ok until it\'s fixed', () => {
      const Match = step(Rapid.UiRapidDatasetMatch);
      const row = Match.RulesTable.rows[0];
      row.formula = 'tags.highway ==';
      row.sameDist = 'near';

      assert.isFalse(Match.check().isOk);
      assert.sameMembers([...row.invalid], ['formula', 'sameDist']);
      assert.isFalse(Match.status().isOk);

      row.formula = 'tags.highway == "footway"';
      row.sameDist = '5';
      assert.isTrue(Match.check().isOk);
      assert.isTrue(Match.status().isOk);
    });

    it('has no condition left when the text is cleared', () => {
      const Match = step(Rapid.UiRapidDatasetMatch);
      Match.RulesTable.rows[0].formula = '  ';

      const info = Match.check();
      assert.isTrue(info.isOk);
      assert.notProperty(info.rules[0], 'formula');
    });

    it('only gives back the rows that are valid', () => {
      const ds = dataset();
      ds.conflation.rules = [
        { source: ANY_LINE, candidate: ANY_LINE, sameDist: 3 },
        { source: ANY_LINE, candidate: ANY_LINE, sameDist: 3 },
        { source: ANY_LINE, candidate: ANY_LINE, formula: SAME_LINE, sameDist: 3 }
      ];
      const Match = step(Rapid.UiRapidDatasetMatch, ds);
      const rows = Match.RulesTable.rows;
      rows[0].formula = 'tags.highway == "footway" &&';
      rows[1].source = 'squiggle';

      const info = Match.check();
      assert.isFalse(info.isOk);
      assert.sameMembers([...rows[0].invalid], ['formula']);
      assert.sameMembers([...rows[1].invalid], ['source']);
      assert.isEmpty(rows[2].invalid);
      assert.deepEqual(info.rules, [ds.conflation.rules[2]]);
    });

    describe('with its editors', () => {
      // The editor of a rule opens on top of the screen, in the app's container
      let $modals;
      beforeEach(() => {
        $modals = d3.select(document.createElement('div'));
        context.$container = $modals;
      });
      afterEach(() => {
        $modals.remove();
        context.$container = d3.select(null);
      });

      it('adds a row, adds rules that are ready to use, and removes a row or all of them from its table', async () => {
        // The rules that are ready to use read the config's variables
        const config = context.systems.config = new Rapid.ConfigSystem(context);
        await config.loadedAsync();
        config.merge(rapidConfig);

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
        assert.isTrue($container.select('.rule-row .transform-fx').classed('empty'));
        assert.match($container.select('.rule-row .transform-fx').attr('aria-label'), /rules\.edit_formula/);

        // A row's condition is written in the editor that its f(x) opens
        $container.select('.rule-row .transform-fx').node().dispatchEvent(new Event('click'));
        assert.isTrue(Match.RuleEditor.isShown);
        const textarea = $modals.select('.rule-expression').node();
        textarea.value = 'candidate.highway == "steps"';
        textarea.dispatchEvent(new Event('input'));
        $modals.select('.ok-button').node().dispatchEvent(new Event('click'));
        assert.isFalse(Match.RuleEditor.isShown);
        assert.strictEqual(Match.check().rules[0].formula, 'candidate.highway == "steps"');
        assert.match($container.select('.rule-row .transform-fx').attr('title'), /rules\.edit_formula/, 'its tooltip names it, rather than showing the formula');

        $container.select('.rule-action-trash').node().dispatchEvent(new Event('click'));
        assert.strictEqual($container.selectAll('.match-table .rule-row').size(), 0);

        // Links add rules that are ready to use, after the ones that are there
        const add = id => $container.select(`.rules-add-${id}`).node().click();
        add('addresses');   // (two: an address can be on a point or an area)
        add('footways');
        add('roads');
        add('buildings');
        assert.isTrue(Match.check().isOk);
        assert.deepEqual(Match.check().rules, ['addresses', 'footways', 'roads', 'buildings'].flatMap(id => matchRulesFor(id)));

        // A row moves up or down, by click or by keyboard (rules are tried in order)
        const conditions = () => Match.check().rules.map(rule => rule.formula ?? '');
        const before = conditions();
        $container.selectAll('.rule-row .rapid-row-move-down').nodes()[0].dispatchEvent(new Event('click'));
        assert.deepEqual(conditions(), [before[1], before[0], ...before.slice(2)]);
        $container.selectAll('.rule-row .rapid-row-move-up').nodes()[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
        assert.deepEqual(conditions(), before);
        assert.deepEqual($container.selectAll('.rule-row .rule-order').nodes().map(node => node.textContent), ['0', '1', '2', '3', '4']);

        // The buildings rule's overlap shows as a percent, and is kept as a share
        const building = Match.check().rules.find(rule => rule.source.geometry === 'area');
        assert.strictEqual(building.minOverlap, 0.5);
        const overlap = $container.selectAll('.rule-row .field-minOverlap').nodes().map(node => node.value);
        assert.deepEqual(overlap, ['', '', '', '', '50']);

        // Remove all is a link under the table, shown while there are rules
        assert.isFalse($container.select('.rules-actions .rules-remove-all').classed('hide'));
        $container.select('.rules-remove-all').node().click();
        assert.strictEqual($container.selectAll('.match-table .rule-row').size(), 0);
        assert.lengthOf(Match.check().rules, 0);
        assert.isTrue($container.select('.rules-remove-all').classed('hide'));
      });

      it('returns to the rules that the dataset came with, by a link that shows once they\'re changed', () => {
        const rules = matchRulesFor('buildings');
        const ds = dataset({ conflation: { ...defaults(), rules: rules }, defaultConflation: { ...defaults(), rules: structuredClone(rules) } });
        const Match = step(Rapid.UiRapidDatasetMatch, ds);
        Match.on('change', () => $container.call(Match.render));
        $container.call(Match.render);
        const link = () => $container.select('.rules-restore-defaults');
        assert.isTrue(link().classed('hide'), 'nothing to return to yet');

        const overlap = $container.select('.field-minOverlap').node();
        overlap.value = '80';
        overlap.dispatchEvent(new Event('change'));
        assert.isFalse(link().classed('hide'), 'a changed rule');
        link().node().click();
        assert.deepEqual(Match.check().rules, rules);
        assert.isTrue(link().classed('hide'));

        $container.select('.rules-remove-all').node().click();
        assert.isFalse(link().classed('hide'), 'no rules');
        link().node().click();
        assert.deepEqual(Match.check().rules, rules);

        // A dataset that came with none has nothing to return to
        const Other = step(Rapid.UiRapidDatasetMatch, dataset());
        $container.selectAll('*').remove();
        $container.call(Other.render);
        assert.isTrue(link().classed('hide'));
      });

      it('tests a rule\'s condition on a feature of the dataset\'s, and one on the map', () => {
        const FORMULA = 'tags.highway != "path" && same(tags.highway, candidate.highway)';
        const conflation = { ...defaults(), rules: [{ ...defaults().rules[0], formula: FORMULA }] };
        const ds = dataset({ spatialID: 'test', dictionary: null, conflation: conflation });   // (the features' tags are as they are)
        const line = (props) => ({ properties: props, geoms: { parts: [{ type: 'LineString' }] } });
        context.systems.spatial = { getAllItems: () => [line({ highway: 'footway' }), line({ highway: 'path' })] };
        const results = [];
        context.systems.conflation = {
          environment: Rapid.Expression.environment({ maps: ['source', 'tags', 'candidate'], functions: { 'sameKind(map, map): bool': () => true } }),
          testRule: (formula, source, candidate) => {
            results.push([formula, source, candidate]);
            return { value: source.tags.highway === candidate.tags.highway, error: null, parts: [{ text: 'a', holds: true }, { text: 'b', holds: false }] };
          },
          ruleTester: (formula, geometry, candidate) => source => source.tags.highway === candidate.tags.highway,
          previewFeature: () => undefined
        };
        try {
          const Match = step(Rapid.UiRapidDatasetMatch, ds);
          $container.call(Match.render);
          $container.select('.rule-row .transform-fx').node().dispatchEvent(new Event('click'));

          // Environment has `source`, the feature's fields (closed), `tags` and `candidate` (open), and the `vars` and the lookup `tables` (closed)
          assert.deepEqual($modals.selectAll('.rule-name-key').nodes().map(node => node.textContent), ['source', 'tags', 'candidate', 'vars', 'tables']);
          assert.deepEqual($modals.selectAll('.rule-name-head').nodes().map(node => node.classList.contains('open')), [false, true, true, false, false]);
          assert.deepEqual($modals.selectAll('.rule-fields .tree-key').nodes().map(node => node.textContent), ['highway'], 'the fields are there, closed');

          // The source's tags are the feature's after the data mapping; the candidate's are typed
          assert.strictEqual($modals.select('.match-source-tags').property('value'), '{ "highway": "footway" }', 'as a JSON map, as a formula writes them');
          assert.strictEqual($modals.select('.match-candidate-tags').property('value'), '');
          assert.match($modals.selectAll('.rule-name').filter(d => d.name === 'candidate').select('.rule-name-hint').text(), /candidate_help/, 'what to do with it, beside its name');
          assert.isTrue($modals.selectAll('.rule-name').filter(d => d.name === 'tags').select('.rule-name-hint').classed('hide'), 'no hint for the others');

          // Without a candidate, it says whether the rule can apply to the feature, and to how many
          assert.match($modals.select('.rule-result').text(), /rule\.applies/);
          assert.deepEqual($modals.selectAll('.rule-part').nodes().map(node => node.className), ['rule-part holds', 'rule-part waits']);
          assert.match($modals.select('.rule-count').text(), /formula\.count\.applies/);
          $modals.select('.transform-sample-next').node().dispatchEvent(new Event('click'));
          assert.match($modals.select('.rule-result').text(), /rule\.not_applies/);
          assert.isTrue($modals.select('.rule-result').classed('fails'));
          $modals.select('.transform-sample-prev').node().dispatchEvent(new Event('click'));

          const candidateTags = $modals.select('.match-candidate-tags').node();
          candidateTags.value = '"highway": "footway",\n"footway": "sidewalk"';
          candidateTags.dispatchEvent(new Event('input'));
          assert.deepEqual(results.at(-1), [FORMULA, { fields: { highway: 'footway' }, tags: { highway: 'footway' }, geometry: 'line' }, { tags: { highway: 'footway', footway: 'sidewalk' }, geometry: 'line' }]);
          assert.isTrue($modals.select('.rule-result').classed('holds'));
          assert.deepEqual($modals.selectAll('.rule-part').nodes().map(node => node.className), ['rule-part holds', 'rule-part fails']);

          // At the bottom, how many of the dataset's features it holds for, with this candidate: 1 of 2
          assert.isFalse($modals.select('.rule-count').classed('hide'));
          assert.match($modals.select('.rule-count').text(), /formula\.count\.match/);
          const counter = Match.RuleEditor._counter(Match.RuleEditor._parse(FORMULA));
          assert.deepEqual([counter.kind, counter.total, counter.test(0), counter.test(1)], ['match', 2, 'hit', 'miss']);

          // A rule that fails for the two, or gives something other than true or false
          const testRule = context.systems.conflation.testRule;
          for (const [result, text] of [[{ value: null, error: 'oops', parts: [] }, /rule\.error/], [{ value: 'footway', error: null, parts: [] }, /rule\.not_boolean/]]) {
            context.systems.conflation.testRule = () => result;
            Match.RuleEditor.render();
            assert.isTrue($modals.select('.rule-result').classed('error'));
            assert.match($modals.select('.rule-result').text(), text);
          }
          context.systems.conflation.testRule = testRule;
          Match.RuleEditor.render();

          // The tags are in colors, as a formula is: a key, its `:` and its value
          candidateTags.value = '"highway": "footway",';
          candidateTags.dispatchEvent(new Event('input'));
          const colors = $modals.selectAll('.match-candidate-highlight span').nodes().map(node => [node.className, node.textContent]);
          assert.deepEqual(colors, [['cel-key', '"highway"'], ['cel-operator', ':'], ['cel-space', ' '], ['cel-string', '"footway"'], ['cel-punctuation', ','], ['cel-space', '\u200b']]);
          assert.strictEqual($modals.select('.match-source-highlight').text(), '{ "highway": "footway" }\u200b');

          // Tags typed the old way, `key=value`, are read too, and written as JSON when the box is left
          candidateTags.value = 'highway=footway\nfootway=sidewalk';
          candidateTags.dispatchEvent(new Event('input'));
          assert.deepEqual(results.at(-1)[2].tags, { highway: 'footway', footway: 'sidewalk' });
          candidateTags.dispatchEvent(new Event('change'));
          assert.strictEqual(candidateTags.value, '{\n  \"highway\": \"footway\",\n  \"footway\": \"sidewalk\"\n}');
          const keys = $modals.selectAll('.match-candidate-highlight .cel-key').nodes().map(node => node.textContent);
          assert.deepEqual(keys, ['"highway"', '"footway"']);

          // The buttons step through the dataset's features, and the candidate's tags that were typed stay
          $modals.select('.transform-sample-next').node().dispatchEvent(new Event('click'));
          assert.strictEqual($modals.select('.match-source-tags').property('value'), '{ "highway": "path" }');
          assert.strictEqual($modals.select('.match-candidate-tags').property('value'), '{\n  \"highway\": \"footway\",\n  \"footway\": \"sidewalk\"\n}');
          assert.isFalse($modals.select('.rule-result').classed('holds'), 'tested on the new source and the typed candidate');

          // A name by itself is nothing: the error says how to write it
          const textarea = $modals.select('.rule-expression').node();
          textarea.value = 'highway == "footway"';
          textarea.dispatchEvent(new Event('input'));
          assert.isFalse($modals.select('.rule-error').classed('hide'));
          assert.match($modals.select('.rule-error').text(), /tags\.highway/);
          Match.RuleEditor.close();

          // The candidate's tags that were typed stay for the next rule
          $container.select('.rule-row .transform-fx').node().dispatchEvent(new Event('click'));
          const $content = Match.RuleEditor.Modal.$content;   // (the last one is still fading out)
          assert.strictEqual($content.select('.match-source-tags').property('value'), '{ "highway": "footway" }');
          assert.strictEqual($content.select('.match-candidate-tags').property('value'), '{\n  \"highway\": \"footway\",\n  \"footway\": \"sidewalk\"\n}');
          Match.RuleEditor.close();
        } finally {
          delete context.systems.spatial;
          delete context.systems.conflation;
        }
      });
    });

    describe('with some loaded features', () => {
      const line = props => ({ properties: props, geoms: { parts: [{ type: 'LineString' }] } });
      const ROADS = 'has(tags.highway) && has(candidate.highway)';
      let previews;

      beforeEach(() => {
        previews = [];
        context.systems.spatial = { getAllItems: () => [line({ NAME: 'Vista Dr', KIND: 'road' }), line({ NAME: 'Elm St', KIND: 'road' })] };
        context.systems.conflation = {
          environment: Rapid.Expression.environment({ maps: ['source', 'tags', 'candidate'], functions: { 'sameKind(map, map): bool': () => true } }),
          previewFeature: (datum, tags) => {
            previews.push(tags);
            return { status: 'unmatched', partial: true, candidates: [], samples: [], runs: [{ status: 'matched', range: [0, 0.25] }, { status: 'unmatched', range: [0.25, 1] }] };
          }
        };
      });
      afterEach(() => {
        delete context.systems.spatial;
        delete context.systems.conflation;
      });

      function match(props) {
        const Match = step(Rapid.UiRapidDatasetMatch, dataset({ conflation: { ...defaults(), rules: [{ ...defaults().rules[0], formula: ROADS }] }, ...props }));
        Match.on('change', () => $container.call(Match.render));   // as the screen does
        return Match;
      }
      const dictionary = tagsOf => ({ applyTransforms: tagsOf });

      it('says when its rules can\'t apply to any of them, and which tag they need', () => {
        const Match = match();
        Match.dictionary = dictionary(props => ({ name: props.NAME }));
        $container.call(Match.render);

        // The feature's tags, and the one that the rule reads and it doesn't have
        assert.deepEqual($container.selectAll('.match-sources .rule-name-key').nodes().map(node => node.textContent), ['source', 'tags']);
        const $tags = $container.selectAll('.match-sources .rule-name').filter(d => d.name === 'tags').selectAll('.tree-row.leaf');
        assert.deepEqual($tags.nodes().map(node => [node.querySelector('.tree-key').textContent, node.classList.contains('missing')]), [['name', false], ['highway', true]]);

        assert.isFalse($container.select('.match-none-apply').classed('hide'));
        assert.match($container.select('.match-none-apply').text(), /none_apply.*none_have/);
        assert.isTrue($container.select('.rule-row .rule-applies').classed('warning'));

        assert.isTrue($container.select('.match-outcome').classed('no_rule'));
        assert.isTrue($container.select('.preview-rule').classed('not-applies'));
        assert.deepEqual($container.selectAll('.preview-rule .rule-part').nodes().map(node => node.className), ['rule-part fails', 'rule-part waits']);
        assert.lengthOf(previews, 0, 'nothing to compare');
      });

      it('compares the feature shown with the map, by the tags of the Transform as it is now', () => {
        const Match = match();
        Match.dictionary = dictionary(props => ({ name: props.NAME, highway: 'residential' }));
        $container.call(Match.render);

        assert.isTrue($container.select('.match-none-apply').classed('hide'));
        assert.isFalse($container.select('.rule-row .rule-applies').classed('warning'));
        assert.isTrue($container.select('.match-outcome').classed('partial'));
        assert.deepEqual(previews.at(-1), { name: 'Vista Dr', highway: 'residential' });

        $container.select('.match-sources .transform-sample-next').node().dispatchEvent(new Event('click'));
        assert.deepEqual(previews.at(-1), { name: 'Elm St', highway: 'residential' });
      });

      it('marks what connects: a rule, the tags it reads, and what it makes of the feature', () => {
        const Match = match();
        Match.dictionary = dictionary(props => ({ name: props.NAME, highway: 'residential' }));
        $container.call(Match.render);

        const related = () => $container.selectAll('.related').nodes().map(node => node.className.split(' ')[0]);
        $container.select('.rule-row').node().dispatchEvent(new Event('mouseenter'));
        assert.deepEqual(related(), ['tree-row', 'rule-row', 'preview-rule']);
        $container.select('.rule-row').node().dispatchEvent(new Event('mouseleave'));
        assert.deepEqual(related(), []);
      });

      it('says that the feature is new while matching is off, or there are no rules', () => {
        const Off = match({ conflated: false });
        Off.dictionary = null;
        $container.call(Off.render);
        assert.isTrue($container.select('.match-outcome').classed('off'));
        assert.isTrue($container.select('.match-none-apply').classed('hide'));

        $container.selectAll('*').remove();
        const None = match({ conflation: { ...defaults(), rules: [] } });
        None.dictionary = null;
        $container.call(None.render);
        assert.isTrue($container.select('.match-outcome').classed('no_rules'));
      });

      it('offers to load some data when none is loaded', () => {
        context.systems.spatial = { getAllItems: () => [] };
        const Match = match();
        $container.call(Match.render);
        assert.isFalse($container.select('.match-sources .sources-no-data').empty());
        assert.isTrue($container.select('.match-outcome').classed('nothing'));
        assert.isTrue($container.select('.match-none-apply').classed('hide'));
        assert.strictEqual($container.select('.rule-row .rule-applies').text(), '');
      });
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
    // The rule editor opens on top of the screen, in the app's container
    let $modals;
    beforeEach(() => {
      $modals = d3.select(document.createElement('div'));
      context.$container = $modals;
    });
    afterEach(() => {
      $modals.remove();
      context.$container = d3.select(null);
    });

    const click = ($parent, sel) => $parent.select(sel).node().dispatchEvent(new Event('click'));
    // The editor open now (a closed one fades away, so it's still there in the tests)
    const $editor = () => d3.select($modals.selectAll('.modal').nodes().at(-1));

    // Writes a condition in the rule editor, and presses OK
    function write(text) {
      const textarea = $editor().select('.rule-expression').node();
      textarea.value = text;
      textarea.dispatchEvent(new Event('input'));
      click($editor(), '.ok-button');
    }
    it('merges points closer than 10 cm, and leaves out lines under 20 cm and areas under 400 cm², unless the dataset says otherwise', () => {
      const Clean = step(Rapid.UiRapidDatasetClean);
      assert.deepEqual(Clean.check(), { isOk: true, clean: { mergeMeters: 0.1, minLineMeters: 0.2, minAreaMeters: 0.04, leaveOut: [], cutByStretch: false } });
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
      assert.deepEqual(Clean.check(), { isOk: true, clean: { mergeMeters: 0, minLineMeters: 0.5, minAreaMeters: 0.04, leaveOut: [], cutByStretch: false } });

      type('minarea', '-2');
      assert.isFalse(Clean.check().isOk);
      assert.isFalse(Clean.status().isOk);
      assert.isTrue($container.select('.row-minarea input').classed('invalid'));
    });

    it('takes rules that exclude features, and says how many of the loaded features each would', () => {
      const ds = dataset({ spatialID: 'test', clean: { mergeMeters: 0, minLineMeters: 0, minAreaMeters: 0, leaveOut: ['source.status == "retired"'] } });
      context.systems.spatial = { getAllItems: () => [{ properties: { status: 'retired' } }, { properties: { status: 'active' } }, { properties: {} }] };
      try {
        const Clean = step(Rapid.UiRapidDatasetClean, ds);
        Clean.on('change', () => $container.call(Clean.render));
        $container.call(Clean.render);
        assert.isFalse(Clean.status().isOff);
        assert.match(Clean.status().summary, /excludes/);
        assert.strictEqual($container.selectAll('.exclude-row').size(), 1);
        assert.strictEqual($container.select('.exclude-row .transform-sources').text(), 'status', 'the fields it reads');
        assert.match($container.select('.exclude-count').text(), /exclude\.count/);
        assert.match($container.select('.exclude-fx').attr('aria-label'), /rules\.edit_formula/);
        assert.match($container.select('.exclude-fx').attr('title'), /rules\.edit_formula/);

        // A rule is written in the formula editor, which says whether it excludes the feature shown
        click($container, '.exclude-row .exclude-fx');
        assert.isTrue(Clean.RuleEditor.isShown);
        assert.strictEqual($editor().select('.rule-expression').property('value'), 'source.status == "retired"');
        assert.match($editor().select('.rule-result').text(), /exclude\.rule\.excluded/);
        click($editor(), '.cancel-button');
        assert.isFalse(Clean.RuleEditor.isShown);

        click($container, '.exclude-add');
        assert.isTrue(Clean.RuleEditor.isShown);
        const textarea = $editor().select('.rule-expression').node();
        textarea.value = 'source.status ==';
        textarea.dispatchEvent(new Event('input'));
        assert.isTrue(textarea.classList.contains('invalid'));
        assert.isFalse($editor().select('.rule-error').classed('hide'));
        write('source.status ==');
        assert.isFalse(Clean.check().isOk);
        assert.isTrue($container.selectAll('.exclude-fx').nodes()[1].classList.contains('invalid'));

        click(d3.select($container.selectAll('.exclude-row').nodes()[1]), '.exclude-fx');
        write('status == "active"');
        assert.isFalse(Clean.check().isOk, 'a field by itself is nothing');

        click(d3.select($container.selectAll('.exclude-row').nodes()[1]), '.exclude-fx');
        const again = $editor().select('.rule-expression').node();
        again.value = 'source.status == "active"';
        again.dispatchEvent(new Event('input'));
        assert.match($editor().select('.rule-result').text(), /exclude\.rule\.kept/, 'the first feature is kept');
        write(' source.status == "active" ');
        assert.isFalse($container.selectAll('.exclude-fx').nodes()[1].classList.contains('invalid'));
        assert.deepEqual(Clean.check().clean.leaveOut, ['source.status == "retired"', 'source.status == "active"']);

        click($container, '.exclude-action-trash');
        assert.deepEqual(Clean.check().clean.leaveOut, ['source.status == "active"']);
      } finally {
        delete context.systems.spatial;
      }
    });

    it('shows the three cards, and an exclude rule\'s parts, each tested, in the formula editor', () => {
      const ds = dataset({ spatialID: 'test', clean: { mergeMeters: 0, minLineMeters: 0, minAreaMeters: 0, leaveOut: ['source.status == "retired" && source.kind == "road"'] } });
      context.systems.spatial = { getAllItems: () => [{ properties: { status: 'retired', kind: 'path' } }] };
      try {
        const Clean = step(Rapid.UiRapidDatasetClean, ds);
        Clean.on('change', () => $container.call(Clean.render));
        $container.call(Clean.render);
        assert.deepEqual($container.selectAll('.clean-card').nodes().map(node => node.classList[2]), ['clean-geometry', 'clean-exclude', 'clean-split']);
        assert.deepEqual($container.selectAll('.clean-card .transform-column-heading').nodes().map(node => node.textContent),
          ['geometry.heading', 'exclude.heading', 'split.heading'].map(key => `Missing en translation: rapid_dataset_settings.clean.${key}`));
        assert.isTrue($container.select('.exclude-table').classed('transform-table'), 'styled as the Transform step\'s rules');
        assert.isTrue($container.select('.exclude-none').classed('hide'));
        assert.isFalse($container.select('.exclude-remove-all').classed('hide'));

        click($container, '.exclude-fx');
        const $result = $editor().select('.rule-result');
        assert.isTrue($result.classed('fails'), 'red: the rule is false, so the feature is kept');
        assert.match($editor().select('.rule-count').text(), /formula\.count\.true/, 'and how many of the features it\'s true for');
        assert.match($result.text(), /exclude\.rule\.kept/);
        assert.deepEqual($editor().selectAll('.rule-part').nodes().map(node => [node.className, node.textContent]), [
          ['rule-part holds', '✓ source.status == "retired"'],
          ['rule-part fails', '✗ source.kind == "road"']
        ]);

        const textarea = $editor().select('.rule-expression').node();
        textarea.value = 'source.status == "retired"';
        textarea.dispatchEvent(new Event('input'));
        assert.isTrue($editor().select('.rule-result').classed('holds'), 'green: the feature is excluded');
        assert.strictEqual($editor().selectAll('.rule-part').size(), 0, 'one part: nothing more to say');

        textarea.value = 'int(source.status) > 2 && source.kind == "path"';
        textarea.dispatchEvent(new Event('input'));
        assert.isTrue($editor().select('.rule-result').classed('error'), 'it fails for this feature');
        assert.deepEqual($editor().selectAll('.rule-part').nodes().map(node => node.className), ['rule-part fails', 'rule-part holds'], 'which part fails');
        assert.match($editor().select('.rule-count').text(), /formula\.count\.failed/, 'and how many features it fails for');
        click($editor(), '.cancel-button');

        click($container, '.exclude-remove-all');
        assert.deepEqual(Clean.check().clean.leaveOut, []);
        assert.isFalse($container.select('.exclude-none').classed('hide'));
        assert.isTrue($container.select('.exclude-remove-all').classed('hide'));
      } finally {
        delete context.systems.spatial;
      }
    });

    it('counts what an exclude rule excludes in every loaded feature, not only the first 1,000 it\'s tested on', () => {
      // (A file in some order: what the rule looks for is all after the first 1,000.)
      const items = Array.from({ length: 1002 }, (_, i) => ({ properties: { status: i < 1000 ? 'active' : 'retired' } }));
      const ds = dataset({ spatialID: 'test', clean: { mergeMeters: 0, minLineMeters: 0, minAreaMeters: 0, leaveOut: ['source.status == "retired"'] } });
      context.systems.spatial = { getAllItems: () => items };
      try {
        const Clean = step(Rapid.UiRapidDatasetClean, ds);
        $container.call(Clean.render);
        click($container, '.exclude-fx');
        const editor = Clean.RuleEditor;
        assert.lengthOf(editor._options.features, 1000, 'Environment steps through the first 1,000');
        const counter = editor._counter(editor._parse('source.status == "retired"'));
        assert.strictEqual(counter.total, 1002);
        assert.deepEqual([counter.test(0), counter.test(1001)], ['miss', 'hit']);
        click($editor(), '.cancel-button');
      } finally {
        delete context.systems.spatial;
      }
    });

    it('tries the rules on the features that the saved rules excluded as the data loaded, too', () => {
      // (A rule that's saved excluded its features from the data: it still says how many it excludes, not 0.)
      const retired = { properties: { status: 'retired' } };
      const ds = dataset({ spatialID: 'test', clean: { mergeMeters: 0, minLineMeters: 0, minAreaMeters: 0, leaveOut: ['source.status == "retired"'] }, excludedFeatures: [retired] });
      context.systems.spatial = { getAllItems: () => [{ properties: { status: 'active' } }, { properties: {} }] };
      const services = context.services;
      try {
        const Clean = step(Rapid.UiRapidDatasetClean, ds);
        $container.call(Clean.render);
        click($container, '.exclude-fx');
        const editor = Clean.RuleEditor;
        assert.lengthOf(editor._options.features, 3, 'Environment shows them too');
        const counter = editor._counter(editor._parse('source.status == "retired"'));
        assert.strictEqual(counter.total, 3);
        assert.deepEqual([counter.test(0), counter.test(2)], ['miss', 'hit']);
        click($editor(), '.cancel-button');

        // A vector tile service keeps those of its loaded tiles
        context.services = { overture: { canLeaveOut: true, excludedFeatures: datasetID => (datasetID === 'test' ? [retired, retired] : []) } };
        const Tiled = step(Rapid.UiRapidDatasetClean, dataset({ custom: false, serviceID: 'overture', spatialID: 'test', clean: ds.clean }));
        $container.call(Tiled.render);
        click($container, '.exclude-fx');
        assert.strictEqual(Tiled.RuleEditor._counter(Tiled.RuleEditor._parse('source.status == "retired"')).total, 4);
        click($editor(), '.cancel-button');
      } finally {
        context.services = services;
        delete context.systems.spatial;
      }
    });

    it('splits lines with a switch, and says which fields of the loaded data have stretches while it\'s off', () => {
      const ds = dataset({ spatialID: 'test' });
      const rules = JSON.stringify([{ value: 'sidewalk', between: [0, 0.5] }, { value: 'crosswalk', between: [0.5, 1] }]);
      context.systems.spatial = { getAllItems: () => [{ properties: { subclass_rules: rules, road_surface: '[{"value":"paved","between":[0,1]}]', name: 'x' } }] };
      try {
        const Clean = step(Rapid.UiRapidDatasetClean, ds);
        Clean.on('change', () => $container.call(Clean.render));
        $container.call(Clean.render);
        const input = $container.select('.split-row input').node();
        assert.strictEqual(input.type, 'checkbox');
        assert.isFalse(input.checked);
        assert.isFalse($container.select('.split-found').classed('hide'));
        assert.match($container.select('.split-found').text(), /split\.found/);

        input.checked = true;
        input.dispatchEvent(new Event('input'));
        assert.isTrue(Clean.check().clean.cutByStretch);
        assert.isTrue($container.select('.split-row input').property('checked'));
        assert.isTrue($container.select('.split-found').classed('hide'));
      } finally {
        delete context.systems.spatial;
      }
    });

    it('only excludes features and splits lines for a dataset from a vector tile service', () => {
      const services = context.services;
      context.services = { overture: { canLeaveOut: true } };
      try {
        const ds = dataset({ custom: false, serviceID: 'overture', clean: { mergeMeters: 0.1, minLineMeters: 0.2, minAreaMeters: 0.04, leaveOut: [], cutByStretch: false } });
        const Clean = step(Rapid.UiRapidDatasetClean, ds);
        Clean.on('change', () => $container.call(Clean.render));
        $container.call(Clean.render);

        assert.isTrue(Clean.isAvailable);
        assert.isTrue(Clean.isFromTiles);
        assert.isTrue(Clean.status().isOff, 'the settings of shapes don\'t apply');
        assert.isFalse($container.select('.clean-tiles').classed('hide'));
        assert.isTrue($container.select('.row-merge input').property('disabled'));
        assert.isFalse($container.select('.exclude-add').empty());

        click($container, '.exclude-add');
        write('double(source.confidence) < 0.7');
        assert.deepEqual(Clean.check().clean, { mergeMeters: 0.1, minLineMeters: 0.2, minAreaMeters: 0.04, leaveOut: ['double(source.confidence) < 0.7'], cutByStretch: false });
        assert.isFalse(Clean.status().isOff);
      } finally {
        context.services = services;
      }
    });

    it('only locks line splitting for a managed dataset whose service cleans its data', () => {
      const services = context.services;
      context.services = { esri: { canLeaveOut: true, canCleanShapes: true } };
      try {
        const isDisabled = sel => $container.select(sel).property('disabled');

        for (const props of [{ serviceID: 'esri' }, { serviceID: 'esri', assetID: 'rapid_datasets' }, { assetID: 'rapid_datasets' }]) {
          $container.selectAll('*').remove();
          const Clean = step(Rapid.UiRapidDatasetClean, dataset({ custom: false, ...props }));
          $container.call(Clean.render);
          assert.isTrue(Clean.isAvailable);
          assert.isFalse(Clean.isFromTiles);
          assert.isTrue($container.select('.clean-locked').classed('hide'));
          assert.isFalse(isDisabled('.row-merge input'));
          assert.isFalse($container.select('.exclude-add').empty());
          assert.isTrue(isDisabled('.split-row input'));
          assert.isFalse($container.select('.split-locked').classed('hide'));
        }

        // the user's own dataset, on a server
        $container.selectAll('*').remove();
        const Mine = step(Rapid.UiRapidDatasetClean, dataset({ serviceID: 'esri' }));
        $container.call(Mine.render);
        assert.isFalse(isDisabled('.row-merge input'));
        assert.isFalse(isDisabled('.split-row input'));
        assert.isTrue($container.select('.split-locked').classed('hide'));
      } finally {
        context.services = services;
      }
    });

    it('can\'t be set up for a dataset whose service can\'t clean its data', () => {
      const Clean = step(Rapid.UiRapidDatasetClean, dataset({ custom: false, serviceID: 'mapwithai' }));
      $container.call(Clean.render);

      assert.isTrue(Clean.status().isOff);
      assert.isFalse($container.select('.clean-locked').classed('hide'));
      assert.isTrue($container.select('.row-merge input').property('disabled'));
    });
  });


  describe('UiRapidDatasetTransform', () => {
    // The editors open on top of the screen, in the app's container
    let $modals;
    beforeEach(() => {
      $modals = d3.select(document.createElement('div'));
      context.$container = $modals;
    });
    afterEach(() => {
      $modals.remove();
      context.$container = d3.select(null);
    });

    // Features as the dataset's loaded data, for the step to try the rules on
    function withFeatures(properties, fn) {
      context.systems.spatial = { getAllItems: () => properties.map(p => ({ properties: p })) };
      try {
        fn();
      } finally {
        delete context.systems.spatial;
      }
    }

    // The step, rendered again on each change, as the screen does
    function rendered(ds) {
      const Transform = step(Rapid.UiRapidDatasetTransform, ds);
      Transform.on('change', () => $container.call(Transform.render));
      $container.call(Transform.render);
      return Transform;
    }

    const texts = ($parent, sel) => $parent.selectAll(sel).nodes().map(node => node.textContent);
    const click = ($parent, sel) => $parent.select(sel).node().dispatchEvent(new Event('click'));
    const treeRow = (key) => $container.selectAll('.sources-tree .tree-row').filter(d => d.label === key);

    it('gives the transforms back in order, without the rows that aren\'t filled in', () => {
      const ds = dataset();
      ds.dictionary.transforms = [
        { order: 5, formula: '{"b": source.b}' },
        { order: 2, formula: ' {"highway": "footway"} ' },
        { order: 3, formula: ' ' },
        { order: 4, formula: 'source' }
      ];
      const info = step(Rapid.UiRapidDatasetTransform, ds).check();

      assert.isTrue(info.isOk);
      assert.isFalse(info.isDefault);
      assert.deepEqual(info.transforms, [
        { order: 0, formula: '{"highway": "footway"}' },
        { order: 2, formula: 'source' },
        { order: 3, formula: '{"b": source.b}' }
      ]);
      assert.deepEqual(ds.dictionary.transforms.map(row => row.order), [5, 2, 3, 4]);   // the dataset's own aren't touched
    });

    it('isn\'t OK while an expression can\'t be parsed, and marks its f(x)', () => {
      const ds = dataset();
      ds.dictionary.transforms = [{ order: 0, formula: '{"width": width >}' }];
      const Transform = step(Rapid.UiRapidDatasetTransform, ds);
      assert.isFalse(Transform.check().isOk);
      assert.isFalse(Transform.status().isOk);

      $container.call(Transform.render);
      assert.isTrue($container.select('.transform-fx').classed('invalid'));
      assert.match($container.select('.transform-fx').attr('title'), /rules\.edit_formula/, 'its tooltip names it, rather than showing the error');
    });

    it('shows the fields each rule reads, the tags it gives, and the tags that the rules give the feature in Preview', () => {
      const ds = dataset();
      ds.dictionary.transforms = [
        { order: 0, formula: 'source.road_type == "3" ? {"highway": "footway", "footway": "sidewalk"} : {}' },
        { order: 1, formula: '{"addr:street": source["addr:street"]}' },
        { order: 2, formula: '{"width": source.width}' },
        { order: 3, formula: '{"highway": "path"}' }
      ];
      withFeatures([{ road_type: '3', 'addr:street': 'Main St' }, { road_type: '1', 'addr:street': 'Pine St', width: 2 }], () => {
        rendered(ds);

        assert.deepEqual(texts($container, '.transform-row .transform-sources'), ['road_type', 'addr:street', 'width', 'Missing en translation: rapid_dataset_settings.transform.fields.sources.none']);
        assert.isTrue($container.selectAll('.transform-row .transform-sources').nodes()[3].classList.contains('empty'), 'a rule that reads no fields says so');
        assert.deepEqual(texts($container, '.transform-row .transform-tags'), ['footway, highway', 'addr:street', 'width', 'highway']);
        assert.deepEqual(texts($container, '.preview-tag'), ['"highway": "path",', '"footway": "sidewalk",', '"addr:street": "Main St"'], 'a later rule overrides a tag; as JSON writes them');

        // Sources has the values of that feature, how many features have each field, how many different values, and the rules that read it
        const sources = () => $container.selectAll('.sources-tree .tree-row').nodes().map(node =>
          ['.tree-key', '.tree-value', '.tree-count', '.tree-distinct', '.tree-used'].map(sel => node.querySelector(sel).textContent));
        assert.deepEqual(sources(), [
          ['road_type', '"3"', '2', '2', '0'],
          ['addr:street', '"Main St"', '2', '2', '1'],
          ['width', '', '1', '1', '2']
        ]);
        assert.strictEqual($container.selectAll('.sources-tree .rapid-row-actions').size(), 0, 'no buttons on its rows: the links under the rules and the tables add them');
        assert.isTrue(treeRow('width').classed('absent'), 'the feature shown doesn\'t have it');

        // Over a rule, the fields it reads and the tags it gives are marked
        const related = sel => $container.selectAll(`${sel}.related`).data();
        $container.selectAll('.transform-row').nodes()[0].dispatchEvent(new Event('mouseenter'));
        assert.deepEqual(texts($container, '.preview-tag.related'), ['"footway": "sidewalk",']);
        assert.deepEqual(related('.sources-tree .tree-row').map(d => d.label), ['road_type']);

        // Over a field, the rules that read it and the tags they give
        treeRow('addr:street').node().dispatchEvent(new Event('mouseenter'));
        assert.deepEqual(related('.transform-row').map(d => d.order), [1]);
        assert.deepEqual(texts($container, '.preview-tag.related'), ['"addr:street": "Main St"']);

        // Over a tag, the rule that gave it, and the fields that rule reads
        $container.selectAll('.preview-tag').filter(d => d.key === 'addr:street').node().dispatchEvent(new Event('mouseenter'));
        assert.deepEqual(related('.transform-row').map(d => d.order), [1]);
        assert.deepEqual(related('.sources-tree .tree-row').map(d => d.label), ['addr:street']);
        $container.select('.preview-tag').node().dispatchEvent(new Event('mouseleave'));
        assert.strictEqual($container.selectAll('.related').size(), 0);

        // The buttons in Sources step through the features
        click($container, '.transform-sources .transform-sample-next');
        assert.deepEqual(texts($container, '.preview-tag'), ['"addr:street": "Pine St",', '"width": "2",', '"highway": "path"']);
        assert.deepEqual(sources().map(row => row[1]), ['"1"', '"Pine St"', '2']);
      });
    });

    it('lists the fields of the loaded data as a tree, which opens into JSON', () => {
      const ds = dataset();
      ds.dictionary.transforms = [{ order: 0, formula: '{"name": source.names.primary}' }];
      withFeatures([{ 'addr:street': 'Main St', names: '{"primary":"A","common":{"en-US":"B"}}' }, { names: '{"primary":"C"}' }], () => {
        rendered(ds);

        const rows = () => $container.selectAll('.sources-tree .tree-row').nodes().map(node =>
          ['.tree-key', '.tree-value', '.tree-used'].map(sel => node.querySelector(sel).textContent));
        assert.deepEqual(rows().map(row => row[0]), ['addr:street', 'names']);
        assert.isTrue(treeRow('addr:street').classed('unread'));
        assert.strictEqual(treeRow('names').select('.tree-used').text(), '0', 'read by rule 0');

        click(treeRow('names'), '.tree-name');
        assert.deepEqual(rows().map(row => row.slice(0, 2)), [
          ['addr:street', '"Main St"'],
          ['names', 'Missing en translation: rapid_dataset_settings.transform.sources.group'],
          ['primary', '"A"'],
          ['common', 'Missing en translation: rapid_dataset_settings.transform.sources.group']
        ]);
        assert.deepEqual($container.selectAll('.sources-tree .tree-row').data().map(d => [d.path, d.count]),
          [['source["addr:street"]', 1], ['source.names', 2], ['source.names.primary', 2], ['source.names.common', 1]]);
        assert.deepEqual(texts($container, '.sources-tree .tree-distinct'), ['1', '', '2', ''], 'how many different values (none for a group)');

      });
    });

    it('shows the variables in Environment, which the rule can read as `vars`', async () => {
      const ds = dataset();
      ds.dictionary.transforms = [];
      const variables = { path_highway_values: ['path', 'footway'], minor_highway_values: ['service'], max_speeds: { residential: 25, tags: ['a'] }, is_on: true };
      const NAMES = ['is_on', 'max_speeds', 'minor_highway_values', 'path_highway_values'];
      const config = context.systems.config = new Rapid.ConfigSystem(context);
      await config.loadedAsync();
      config.merge({ assetID: 'test', scopes: [{ scope: 'osm', variables: variables }] });
      withFeatures([{ highway: 'footway' }], () => {
        const Transform = rendered(ds);
        click($container, '.transform-add-more');
        const $lists = $modals.selectAll('.rule-name').filter(d => d.name === 'vars');
        assert.isTrue($lists.select('.rule-name-body').classed('hide'), 'closed at first');
        click($lists, '.rule-name-summary');
        assert.deepEqual(texts($lists, '.rule-vars .tree-key'), NAMES, 'the variables, closed');
        assert.deepEqual($lists.selectAll('.rule-vars .tree-value').nodes().map(node => node.classList.contains('summary')), [false, true, true, true], 'how much each holds, or its value');
        assert.strictEqual(texts($lists, '.rule-vars .tree-value')[0], 'true');

        // A list opens to show its items, one to a line, and closes again. So does a map, and what's in it.
        const listRow = name => $lists.selectAll('.rule-vars .tree-row').filter(d => d.id === `vars.${name}`);
        click(listRow('path_highway_values'), '.tree-toggle');
        assert.isTrue(listRow('path_highway_values').classed('open'));
        assert.deepEqual(texts($lists, '.rule-vars .tree-key'), [...NAMES, '[0]', '[1]']);
        assert.deepEqual(texts($lists, '.rule-vars .tree-row.nested .tree-value'), ['"path"', '"footway"']);
        click(listRow('path_highway_values'), '.tree-value');
        assert.deepEqual(texts($lists, '.rule-vars .tree-key'), NAMES, 'closed again');
        click(listRow('max_speeds'), '.tree-toggle');
        click(listRow('max_speeds.tags'), '.tree-toggle');
        assert.deepEqual(texts($lists, '.rule-vars .tree-row.nested .tree-key'), ['residential', 'tags', '[0]']);
        assert.strictEqual(texts($lists, '.rule-vars .tree-row.nested .tree-value')[0], '25');

        // A click on a variable's name puts it in the formula, which reads it, and so does one on what it holds
        const textarea = $modals.select('.rule-expression').node();
        textarea.value = '{"foot": source.highway in  ? "designated" : "no"}';
        textarea.setSelectionRange(27, 27);
        click(listRow('path_highway_values'), '.tree-key');
        assert.strictEqual(textarea.value, '{"foot": source.highway in vars.path_highway_values ? "designated" : "no"}');
        assert.isTrue($modals.select('.rule-error').classed('hide'));
        assert.match($modals.select('.rule-result').text(), /"foot": "designated"/);
        textarea.value = '';
        click(listRow('max_speeds.residential'), '.tree-key');
        assert.strictEqual(textarea.value, 'vars.max_speeds.residential');
        Transform.RuleEditor.close();
      });
    });

    it('shows the lookup tables in Environment, which the rule can read as `tables`', () => {
      const ds = dataset();
      ds.dictionary.transforms = [];
      const kinds = new Rapid.RapidLookupTable('kinds', [['footway', { foot: 'designated' }], ['path', {}]]);
      context.systems.rapid = { get tableRows() { return new Map([...this.tables].map(([id, table]) => [id, table.rows])); }, tables: new Map([['kinds', kinds]]), catalog: new Map(), isUserTable: () => true };
      try {
        withFeatures([{ highway: 'footway' }], () => {
          const Transform = rendered(ds);
          click($container, '.transform-add-more');
          const $tables = $modals.selectAll('.rule-name').filter(d => d.name === 'tables');
          click($tables, '.rule-name-summary');
          assert.deepEqual(texts($tables, '.rule-tables .tree-key'), ['kinds'], 'the tables, closed');

          // A table opens to show its tags for each value
          const tableRow = name => $tables.selectAll('.rule-tables .tree-row').filter(d => d.id === `tables.${name}`);
          click(tableRow('kinds'), '.tree-toggle');
          assert.deepEqual(texts($tables, '.rule-tables .tree-row.nested .tree-key'), ['"footway"', '"path"']);
          assert.deepEqual(texts($tables, '.rule-tables .tree-row.nested .tree-value'), ['{ "foot": "designated" }', '{}']);

          // A click on a table's name puts it in the formula, which reads it
          const textarea = $modals.select('.rule-expression').node();
          textarea.value = 'lookup(, source.highway)';
          textarea.setSelectionRange(7, 7);
          click(tableRow('kinds'), '.tree-key');
          assert.strictEqual(textarea.value, 'lookup(tables.kinds, source.highway)');
          assert.isTrue($modals.select('.rule-error').classed('hide'));
          assert.match($modals.select('.rule-result').text(), /"foot": "designated"/);
          Transform.RuleEditor.close();
        });
      } finally {
        delete context.systems.rapid;
      }
    });

    it('writes a rule\'s f(x) in an editor of its own, which shows what it gives as it\'s written', () => {
      const ds = dataset();
      ds.dictionary.transforms = [];
      withFeatures([{ SURFACE: 'paved', 'addr:street': 'Main St' }, { SURFACE: 'gravel' }], () => {
        const Transform = rendered(ds);

        click($container, '.transform-add-more');
        assert.isTrue(Transform.RuleEditor.isShown);
        assert.match($modals.select('.formula-editor-title').text(), /formula\.heading/, 'it\'s the formula editor');
        assert.match($modals.select('.formula-editor-subtitle').text(), /rule\.heading_new/, 'for a new rule');
        assert.deepEqual(texts($modals, '.rule-fields .tree-key'), ['SURFACE', 'addr:street'], 'the source fields, as the screen shows them');
        assert.deepEqual(texts($modals, '.rule-fields .tree-value'), ['"paved"', '"Main St"']);
        assert.isTrue($modals.select('.rule-fields .sources-tree').classed('no-counts'), 'without the counts');

        // Environment has the names the rule can use: here `source`, which holds the fields, and is open, the `vars`, and the lookup `tables`
        assert.deepEqual(texts($modals, '.rule-name-key'), ['source', 'vars', 'tables']);
        assert.isTrue($modals.select('.rule-name-head').classed('open'));
        assert.strictEqual($modals.select('.rule-name-summary').text(), '{');
        click($modals, '.rule-name-head .tree-toggle');
        assert.isFalse($modals.select('.rule-name-head').classed('open'), 'it closes');
        assert.isTrue($modals.select('.rule-name-body').classed('hide'));
        assert.strictEqual($modals.select('.rule-name-summary').text(), '{…}');
        click($modals, '.rule-name-summary');
        assert.isFalse($modals.select('.rule-name-body').classed('hide'), 'and opens again');

        const textarea = $modals.select('.rule-expression').node();
        const editorRow = (key) => $modals.selectAll('.rule-fields .tree-row').filter(d => d.label === key);
        click(editorRow('addr:street'), '.tree-name');
        assert.strictEqual(textarea.value, 'source["addr:street"]', 'a field, put in where the cursor is');
        assert.isTrue(editorRow('addr:street').classed('related'), 'the fields the rule reads are marked');
        assert.isFalse(editorRow('SURFACE').classed('related'));

        textarea.value = '';
        click($modals, '.rule-name-key');
        assert.strictEqual(textarea.value, 'source', 'a name goes in too');

        textarea.value = 'source.SURFACE ==';
        textarea.dispatchEvent(new Event('input'));
        assert.isTrue($modals.select('.rule-expression').classed('invalid'));
        assert.isFalse($modals.select('.rule-error').classed('hide'));

        textarea.value = '{"surface": SURFACE}';
        textarea.dispatchEvent(new Event('input'));
        assert.match($modals.select('.rule-error').text(), /source\.SURFACE/, 'a field by itself is nothing: the error says how to write it');

        textarea.value = 'source.SURFACE == "paved" ? "asphalt" : ""';
        textarea.dispatchEvent(new Event('input'));
        assert.match($modals.select('.rule-result').text(), /not a map/, 'a value needs a key');

        textarea.value = '{surface: source.SURFACE == "paved" ? "asphalt" : ""}';
        textarea.dispatchEvent(new Event('input'));
        assert.match($modals.select('.rule-error').text(), /in quotes/, 'a key that isn\'t in quotes');

        textarea.value = '{"surface": source.SURFACE == "paved" ? "asphalt" : ""}';
        textarea.dispatchEvent(new Event('input'));
        assert.strictEqual($modals.select('.rule-result').text(), '"surface": "asphalt"');

        // At the bottom, how many of the features it gives tags to: the first of the two (the other's is "")
        assert.match($modals.select('.rule-count').text(), /formula\.count\.tags/);
        const counter = Transform.RuleEditor._counter(Transform.RuleEditor._parse(textarea.value));
        assert.deepEqual([counter.kind, counter.total, counter.test(0), counter.test(1)], ['tags', 2, 'hit', 'miss']);
        textarea.value = 'source.SURFACE ==';
        textarea.dispatchEvent(new Event('input'));
        assert.isTrue($modals.select('.rule-count').classed('hide'), 'no count for a formula that can\'t be read');
        textarea.value = '{"surface": source.SURFACE == "paved" ? "asphalt" : ""}';
        textarea.dispatchEvent(new Event('input'));
        assert.deepEqual(texts($modals, '.rule-result .preview-tag-key'), ['"surface"'], 'shown as tags are');
        assert.isTrue($modals.select('.rule-error').classed('hide'));


        // It's tested on the feature shown. Its buttons step through the features, as the screen's do.
        click($modals, '.rule-side .transform-sample-next');
        assert.strictEqual($modals.select('.rule-side .transform-sample-label').text(), $container.select('.transform-sources .transform-sample-label').text());
        assert.isTrue($modals.select('.rule-result .preview-tag').empty(), 'for gravel, "" gives no tag');
        assert.match($modals.select('.rule-result .rule-skipped').text(), /result\.skipped/, 'it\'s skipped');
        click($modals, '.rule-side .transform-sample-prev');
        assert.strictEqual($modals.select('.rule-result').text(), '"surface": "asphalt"');
        assert.deepEqual(Transform.check().transforms, [], 'nothing changes until OK');

        click($modals, '.ok-button');
        assert.isFalse(Transform.RuleEditor.isShown);
        assert.isTrue($modals.selectAll('.rule-locked').empty() || $modals.select('.rule-locked').classed('hide'));
        assert.deepEqual(Transform.check().transforms, [{ order: 0, formula: '{"surface": source.SURFACE == "paved" ? "asphalt" : ""}' }]);
        assert.deepEqual(texts($container, '.preview-tag'), ['"surface": "asphalt"']);

        // Cancel leaves the rule as it was
        click($container, '.transform-fx');
        const again = $modals.select('.rule-expression').node();
        again.value = 'x';
        again.dispatchEvent(new Event('input'));
        click($modals, '.cancel-button');
        assert.strictEqual(Transform.check().transforms[0].formula, '{"surface": source.SURFACE == "paved" ? "asphalt" : ""}');
      });
    });

    it('makes a lookup table of a field\'s values, and a rule that gives their tags, and opens the table', () => {
      const ds = dataset();
      ds.dictionary.transforms = [];
      withFeatures([{ road_type: 3 }, { road_type: 5 }, { road_type: 3 }, { other: 'x' }], () => {
        const Transform = rendered(ds);

        // "Add a lookup table for" offers the fields of values
        const $select = $container.select('.tables-field-select');
        assert.deepEqual($select.selectAll('option').nodes().map(node => node.value), ['', 'source.road_type', 'source.other']);
        assert.strictEqual($select.property('value'), '', 'nothing is picked');
        $select.property('value', 'source.road_type');
        $select.node().dispatchEvent(new Event('change'));
        assert.isTrue(Transform.TableEditor.isShown);
        assert.strictEqual($container.select('.tables-field-select').property('value'), '', 'nothing is picked again');
        assert.deepEqual($container.selectAll('.tables-field-select option').nodes().map(node => node.value), ['', 'source.other'],
          'a field that has a table isn\'t offered');

        const info = Transform.check();
        assert.deepEqual(info.transforms, [{ order: 0, formula: 'lookup(tables.road_type, source.road_type)' }]);
        assert.deepEqual(info.tables.map(table => table.toJSON()), [{ id: 'road_type', rows: { 3: {}, 5: {} } }]);
        assert.deepEqual(texts($container, '.tables-row .tables-name'), ['road_type']);

        const values = () => $modals.selectAll('.lookup-row').nodes().map(node =>
          [node.querySelector('.lookup-value input').value, node.querySelector('.lookup-count').textContent]);
        assert.deepEqual(values(), [['3', '2'], ['5', '1']], 'the most common first');

        // The tags of a value, as a JSON map (with or without the commas and the braces)
        const textarea = $modals.select('.lookup-tags-text').node();
        textarea.value = '{\n  "highway": "footway",\n  "footway": "sidewalk"\n\n  "surface": "paved"\n}';
        textarea.dispatchEvent(new Event('change'));
        assert.deepEqual(Transform.check().tables[0].rows.get('3'), { highway: 'footway', footway: 'sidewalk', surface: 'paved' });
        assert.deepEqual(texts($container, '.preview-tag'), ['"highway": "footway",', '"footway": "sidewalk",', '"surface": "paved"']);
        assert.strictEqual($modals.select('.lookup-tags-text').property('value'), '{\n  "highway": "footway",\n  "footway": "sidewalk",\n  "surface": "paved"\n}', 'written again as the others are');

        // Tags typed the old way, `key=value`, are read too, and written as JSON
        textarea.value = 'highway=footway\nsurface = paved';
        textarea.dispatchEvent(new Event('change'));
        assert.deepEqual(Transform.check().tables[0].rows.get('3'), { highway: 'footway', surface: 'paved' });
        assert.strictEqual($modals.select('.lookup-tags-text').property('value'), '{\n  "highway": "footway",\n  "surface": "paved"\n}');

        // They're in colors as they're typed: each key, its `:` and its value
        textarea.value = '"highway": "footway"';
        textarea.dispatchEvent(new Event('input'));
        const colors = $modals.selectAll('.lookup-row .lookup-tags-highlight').nodes()[0].querySelectorAll('span');
        assert.deepEqual([...colors].map(node => [node.className, node.textContent]), [['cel-key', '"highway"'], ['cel-operator', ':'], ['cel-space', ' '], ['cel-string', '"footway"'], ['cel-space', '\u200b']]);
        assert.match($modals.selectAll('.lookup-tags-highlight').nodes()[1].textContent, /^\u200b$/, 'an empty box');

        // A new table can be renamed, and the rule that uses it changes too
        const name = $modals.select('.table-name').node();
        name.value = 'road_types';
        name.dispatchEvent(new Event('change'));
        assert.deepEqual(Transform.check().transforms, [{ order: 0, formula: 'lookup(tables.road_types, source.road_type)' }]);
        assert.deepEqual(Transform.check().tables.map(table => table.id), ['road_types']);
        assert.deepEqual(values(), [['3', '2'], ['5', '1']]);
        assert.deepEqual(texts($container, '.tables-row .tables-name'), ['road_types']);
      });
    });

    it('keeps tags that can\'t be read as typed, and isn\'t OK until they can', () => {
      const ds = dataset();
      ds.dictionary.transforms = [{ order: 0, formula: 'lookup(tables.t, source.a)' }];
      withFeatures([{ a: '1' }], () => {
        const Transform = rendered(ds);

        // There's no table "t": adding a value makes one
        assert.isTrue($container.select('.tables-row .tables-values').classed('missing'));
        click($container, '.tables-edit-button');
        assert.isTrue($modals.select('.transform-lookup-about').classed('step-note'));
        click($modals, '.lookup-add-value');
        const input = $modals.select('.lookup-row .lookup-value input').node();
        input.value = '1';
        input.dispatchEvent(new Event('change'));

        const textarea = $modals.select('.lookup-tags-text').node();
        textarea.value = 'highway';
        textarea.dispatchEvent(new Event('change'));
        assert.isFalse(Transform.check().isOk);
        assert.isTrue($modals.select('.lookup-tags-text').classed('invalid'));
        assert.strictEqual($modals.select('.lookup-tags-text').property('value'), 'highway');

        textarea.value = 'highway=path';
        textarea.dispatchEvent(new Event('change'));
        assert.isTrue(Transform.check().isOk);
        assert.deepEqual(Transform.check().tables.map(table => table.toJSON()), [{ id: 't', rows: { 1: { highway: 'path' } } }]);
      });
    });

    it('uses the saved tables, says which datasets use one, and adds the values it\'s missing', () => {
      const roadTypes = new Rapid.RapidLookupTable('road_types', [['3', { highway: 'footway' }]]);
      const other = { id: 'other', getLabel: () => 'Other', dictionary: { tablesUsed: () => new Set(['road_types']) } };
      context.systems.rapid = { get tableRows() { return new Map([...this.tables].map(([id, table]) => [id, table.rows])); }, tables: new Map([['road_types', roadTypes]]), catalog: new Map([['other', other]]), isUserTable: () => true };
      try {
        const ds = dataset();
        ds.dictionary.transforms = [{ order: 0, formula: 'lookup(tables.road_types, source.road_type)' }];
        withFeatures([{ road_type: '3' }, { road_type: '7' }, { road_type: '8' }], () => {
          const Transform = rendered(ds);

          assert.match($container.select('.tables-row .tables-used').text(), /this_dataset, Other$/);
          assert.deepEqual(texts($container, '.preview-tag'), ['"highway": "footway"']);
          assert.deepEqual(Transform.check().tables, [], 'nothing changed');

          click($container, '.tables-edit-button');
          assert.match($modals.select('.transform-lookup-about').text(), /also_used/);
          click($modals, '.lookup-add-missing');
          assert.deepEqual(Transform.check().tables.map(table => [...table.rows.keys()]), [['3', '7', '8']]);
          assert.deepEqual([...roadTypes.rows.keys()], ['3'], 'the saved table isn\'t changed until OK');
        });
      } finally {
        delete context.systems.rapid;
      }
    });

    it('adds a lookup table, and deletes the user\'s', () => {
      const mine = new Rapid.RapidLookupTable('mine', [['a', { b: 'c' }]]);
      context.systems.rapid = { get tableRows() { return new Map([...this.tables].map(([id, table]) => [id, table.rows])); }, tables: new Map([['mine', mine]]), catalog: new Map(), isUserTable: tableID => tableID === 'mine' };
      try {
        const Transform = rendered(dataset());
        assert.deepEqual(texts($container, '.tables-row .tables-name'), ['mine']);

        click($container, '.tables-add');
        assert.isTrue(Transform.TableEditor.isShown);
        assert.deepEqual(texts($container, '.tables-row .tables-name'), ['mine', 'table']);
        Transform.TableEditor.close();

        // The new one is just forgotten; the user's is deleted on OK
        $container.selectAll('.tables-row .tables-action-trash').nodes().forEach(node => node.dispatchEvent(new Event('click')));
        assert.deepEqual(texts($container, '.tables-row .tables-name'), []);
        assert.deepEqual(Transform.check().tables, []);
        assert.deepEqual(Transform.check().deletedTables, ['mine']);
      } finally {
        delete context.systems.rapid;
      }
    });

    it('lists the tables like the rules, with a button that opens each, far from the one that deletes it', () => {
      const ds = dataset();
      ds.dictionary.transforms = [{ order: 0, formula: 'lookup(tables.kinds, source.kind)' }];
      withFeatures([{ kind: 'a', SURFACE: 'paved', names: '{"primary":"A"}', list: '[1, 2]' }], () => {
        const Transform = rendered(ds);

        assert.isTrue($container.select('.transform-tables-list').classed('transform-table'), 'styled as the rules\' table is');
        assert.deepEqual($container.selectAll('.transform-tables-list thead th').nodes().map(node => node.className.split(' ')[0]),
          ['tables-name', 'tables-edit', 'tables-values', 'tables-used', 'tables-actions']);
        const cells = $container.select('.tables-row').selectAll('td').nodes().map(node => node.className.split(' ')[0]);
        assert.deepEqual(cells, ['tables-name', 'tables-edit', 'tables-values', 'tables-used', 'tables-actions']);
        assert.isTrue($container.select('.tables-edit-button').classed('empty'), 'a rule names it, and there\'s no table yet');
        assert.strictEqual($container.selectAll('.tables-edit-button use').attr('href'), '#fas-table-list');

        click($container, '.tables-edit-button');
        assert.isTrue(Transform.TableEditor.isShown);
        Transform.TableEditor.close();

        // The fields of values, the ones in a group too, but not one that a rule looks up already, or a list's items
        const offered = () => $container.selectAll('.tables-field-select option').nodes().map(node => [node.value, node.textContent]);
        assert.deepEqual(offered().slice(1), [['source.SURFACE', 'SURFACE'], ['source.names.primary', 'names.primary']]);
        assert.isFalse($container.select('.tables-add-for').classed('disabled'));
      });
    });

    it('offers no field for a table while no data is loaded', () => {
      rendered(dataset());
      assert.isTrue($container.select('.tables-add-for').classed('disabled'));
      assert.isTrue($container.select('.tables-field-select').property('disabled'));
      assert.match($container.select('.tables-field-select option').text(), /no_fields/);
    });

    it('renames a table of the user\'s, in the rules too, and says why a name can\'t be one', () => {
      const mine = new Rapid.RapidLookupTable('mine', [['a', { b: 'c' }]]);
      const rapids = new Rapid.RapidLookupTable('rapids', [['a', { b: 'c' }]]);
      context.systems.rapid = { get tableRows() { return new Map([...this.tables].map(([id, table]) => [id, table.rows])); }, tables: new Map([['mine', mine], ['rapids', rapids]]), catalog: new Map(), isUserTable: tableID => tableID === 'mine' };
      try {
        const ds = dataset();
        ds.dictionary.transforms = [{ order: 0, formula: 'lookup(tables.mine, source.a)' }, { order: 1, formula: 'lookup( tables.rapids, source.a)' }];
        const Transform = rendered(ds);
        const rename = name => {
          const input = $modals.select('.table-name').node();
          input.value = name;
          input.dispatchEvent(new Event('change'));
        };
        const openTable = tableID => $container.selectAll('.tables-row').filter(d => d === tableID).select('.tables-edit-button').node().dispatchEvent(new Event('click'));

        // Rapid's own table keeps its name
        openTable('rapids');
        assert.isTrue($modals.select('.table-name-row').classed('hide'));

        openTable('mine');
        assert.isFalse($modals.select('.table-name-row').classed('hide'));
        assert.strictEqual($modals.select('.table-name').property('value'), 'mine');

        // A name that can't be one is kept as typed, with why
        rename('rapids');
        assert.isTrue($modals.select('.table-name').classed('invalid'));
        assert.match($modals.select('.table-name-note').text(), /name_taken/);
        rename('my table');
        assert.strictEqual($modals.select('.table-name').property('value'), 'my table');
        assert.match($modals.select('.table-name-note').text(), /name_invalid/);
        assert.deepEqual(Transform.check().renamedTables, []);

        rename('road_types');
        assert.isFalse($modals.select('.table-name').classed('invalid'));
        assert.isTrue($modals.select('.table-name-note').classed('hide'));
        let info = Transform.check();
        assert.deepEqual(info.renamedTables, [['mine', 'road_types']]);
        assert.deepEqual(info.tables.map(table => table.toJSON()), [{ id: 'road_types', rows: { a: { b: 'c' } } }]);
        assert.deepEqual(info.deletedTables, [], 'the rename deletes the old one');
        assert.deepEqual(info.transforms.map(row => row.formula), ['lookup(tables.road_types, source.a)', 'lookup( tables.rapids, source.a)']);
        assert.deepEqual(texts($container, '.tables-row .tables-name'), ['road_types', 'rapids']);
        assert.deepEqual([...mine.rows.keys()], ['a'], 'the saved table isn\'t changed until OK');

        // Again, and back to the name it's saved under: then nothing was renamed
        rename('path_types');
        assert.deepEqual(Transform.check().renamedTables, [['mine', 'path_types']]);
        rename('mine');
        info = Transform.check();
        assert.deepEqual(info.renamedTables, []);
        assert.deepEqual(info.deletedTables, []);
        assert.deepEqual(info.transforms.map(row => row.formula), ['lookup(tables.mine, source.a)', 'lookup( tables.rapids, source.a)']);

        // A renamed table that's deleted deletes the saved one
        rename('road_types');
        Transform.TableEditor.close();
        $container.selectAll('.tables-row').filter(d => d === 'road_types').select('.tables-action-trash').node().dispatchEvent(new Event('click'));
        info = Transform.check();
        assert.deepEqual(info.renamedTables, []);
        assert.deepEqual(info.tables, []);
        assert.deepEqual(info.deletedTables, ['mine']);
      } finally {
        delete context.systems.rapid;
      }
    });

    it('doesn\'t delete a table that another dataset uses', () => {
      const shared = new Rapid.RapidLookupTable('shared', [['a', { b: 'c' }]]);
      const other = { id: 'other', getLabel: () => 'Other', dictionary: { tablesUsed: () => new Set(['shared']) } };
      context.systems.rapid = { get tableRows() { return new Map([...this.tables].map(([id, table]) => [id, table.rows])); }, tables: new Map([['shared', shared]]), catalog: new Map([['other', other]]), isUserTable: () => true };
      try {
        const Transform = rendered(dataset());
        const $trash = $container.select('.tables-row .tables-action-trash');
        assert.isTrue($trash.classed('blocked'));
        assert.match($trash.attr('title'), /delete_used/);

        $trash.node().dispatchEvent(new Event('click'));
        assert.deepEqual(texts($container, '.tables-row .tables-name'), ['shared']);
        assert.deepEqual(Transform.check().deletedTables, []);
      } finally {
        delete context.systems.rapid;
      }
    });

    it('adds a rule that copies every field, first, which is a rule like the others', () => {
      withFeatures([{ highway: 'footway', width: 2 }], () => {
        const Transform = rendered(dataset());

        click($container, '.transform-add-copyall');
        assert.deepEqual(Transform.check().transforms, [{ order: 0, formula: 'source' }, { order: 1, formula: '{"highway": source.highway}' }]);
        assert.isTrue($container.select('.transform-add-copyall').classed('hide'));
        assert.isTrue($container.select('.transform-row').classed('copyall'));
        assert.isFalse($container.select('.transform-fx').property('disabled'));
        assert.deepEqual(texts($container, '.transform-row .transform-sources'), ['Missing en translation: rapid_dataset_settings.transform.fields.sources.every', 'highway']);
        assert.deepEqual(texts($container, '.sources-tree .tree-used'), ['0, 1', '0'], 'it reads every field');
      });
    });

    it('moves a rule up or down, so that it applies before or after the others', () => {
      const ds = dataset();
      ds.dictionary.transforms = [
        { order: 0, formula: 'source' },
        { order: 1, formula: '{"COST": null}' },
        { order: 2, formula: '{"highway": "footway"}' }
      ];
      withFeatures([{ COST: 31200, CARD: '1' }], () => {
        const Transform = rendered(ds);
        const rows = () => $container.selectAll('.transform-row');
        assert.deepEqual(texts($container, '.preview-tag-key'), ['"CARD"', '"highway"'], 'the later rule takes COST away');
        assert.deepEqual(rows().nodes().map(node => d3.select(node).select('.rapid-row-move-up').classed('unused')), [true, false, false]);
        assert.deepEqual(rows().nodes().map(node => d3.select(node).select('.rapid-row-move-down').classed('unused')), [false, false, true]);

        click(rows().filter((d, i) => i === 0), '.rapid-row-move-down');
        assert.deepEqual(Transform.check().transforms, [
          { order: 0, formula: '{"COST": null}' },
          { order: 1, formula: 'source' },
          { order: 2, formula: '{"highway": "footway"}' }
        ]);
        assert.deepEqual(texts($container, '.transform-row .transform-order'), ['0', '1', '2']);
        assert.deepEqual(rows().nodes().map(node => node.classList.contains('copyall')), [false, true, false]);
        assert.deepEqual(texts($container, '.preview-tag-key'), ['"COST"', '"CARD"', '"highway"'], 'copied after it was taken away');

        click(rows().filter((d, i) => i === 2), '.rapid-row-move-up');
        assert.deepEqual(Transform.check().transforms.map(row => row.formula), ['{"COST": null}', '{"highway": "footway"}', 'source']);
      });
    });

    it('is off without rules, and offers to add one', () => {
      const Transform = step(Rapid.UiRapidDatasetTransform, dataset({ dictionary: null }));
      Transform.on('change', () => $container.call(Transform.render));
      assert.isTrue(Transform.status().isOff);

      $container.call(Transform.render);
      assert.strictEqual($container.selectAll('.transform-row').size(), 0);
      assert.match($container.select('.rules-empty').text(), /transform\.is_missing/);
      assert.isFalse($container.select('.transform-add-more').classed('hide'));

      click($container, '.transform-add-copyall');
      assert.isTrue(Transform.check().isDefault);
      assert.isFalse(Transform.status().isOff);
      assert.strictEqual($container.selectAll('.transform-row').size(), 1);
    });

    it('offers to load some data when none is loaded, and shows it as it arrives', async () => {
      let loads = 0;
      const ds = dataset({ loadState: 'none', setupCustomDatasetAsync: () => { loads++; ds.loadState = 'loading'; return Promise.resolve(); } });
      const items = [];
      context.systems.spatial = { getAllItems: () => items };
      try {
        rendered(ds);
        assert.match($container.select('.sources-no-data').text(), /sources\.no_data/);
        assert.isFalse($container.select('.sources-load').classed('hide'));

        click($container, '.sources-load');
        assert.strictEqual(loads, 1);
        assert.match($container.select('.sources-no-data').text(), /sources\.loading/);
        assert.isTrue($container.select('.sources-load').classed('hide'));

        // The data arrives, and the screen shows it
        items.push({ properties: { highway: 'footway' } });
        ds.loadState = 'loaded';
        await new Promise(resolve => { setTimeout(resolve, 600); });
        assert.strictEqual($container.selectAll('.sources-no-data').size(), 0);
        assert.deepEqual(texts($container, '.sources-tree .tree-key'), ['highway']);
      } finally {
        delete context.systems.spatial;
      }
    });

    it('asks a dataset\'s service for a sample if it can, and says so if there is none', async () => {
      const services = context.services;
      const items = [];
      let finish;
      context.services = { esri: { started: true, loadSampleAsync: () => new Promise((resolve, reject) => { finish = { resolve, reject }; }) } };
      context.systems.spatial = { getAllItems: () => items };
      const settle = () => new Promise(resolve => { setTimeout(resolve, 0); });
      const note = () => $container.select('.sources-no-data').text();
      try {
        rendered(dataset({ serviceID: 'esri', loadState: 'none' }));
        click($container, '.sources-load');
        assert.match(note(), /sources\.loading/);

        finish.resolve(0);
        await settle();
        assert.match(note(), /sources\.failed/);
        assert.isFalse($container.select('.sources-load').classed('hide'), 'it can be tried again');

        click($container, '.sources-load');
        assert.match(note(), /sources\.loading/);
        items.push({ properties: { MTFCC: 'S1400' } });
        finish.resolve(1);
        await settle();
        assert.strictEqual($container.selectAll('.sources-no-data').size(), 0);
        assert.deepEqual(texts($container, '.sources-tree .tree-key'), ['MTFCC']);
      } finally {
        context.services = services;
        delete context.systems.spatial;
      }
    });

    it('offers to load some data in the rule\'s editor too', () => {
      let loads = 0;
      const ds = dataset({ loadState: 'none', setupCustomDatasetAsync: () => { loads++; ds.loadState = 'loading'; return Promise.resolve(); } });
      context.systems.spatial = { getAllItems: () => [] };
      try {
        const Transform = rendered(ds);
        click($container, '.transform-fx');
        assert.isTrue(Transform.RuleEditor.isShown);
        assert.match($modals.select('.rule-fields .sources-no-data').text(), /sources\.no_data/);

        click($modals, '.rule-fields .sources-load');
        assert.strictEqual(loads, 1);
        assert.match($modals.select('.rule-fields .sources-no-data').text(), /sources\.loading/, 'it says so in both places');
        assert.match($container.select('.transform-sources .sources-no-data').text(), /sources\.loading/);
        Transform.reset();
      } finally {
        delete context.systems.spatial;
      }
    });

    it('can\'t be changed for a dataset that a service provides, but its rules can be read', () => {
      const Transform = step(Rapid.UiRapidDatasetTransform, dataset({ custom: false, serviceID: 'esri' }));
      $container.call(Transform.render);

      assert.isTrue($container.select('.transform-table').classed('disabled'));
      assert.strictEqual($container.selectAll('.transform-add-more').size(), 0);
      assert.isTrue($container.select('.transform-tables-wrap .rules-actions').classed('hide'), 'no links to add a table');

      click($container, '.transform-fx');
      assert.strictEqual($modals.select('.rule-expression').property('value'), '{"highway": source.highway}');
      assert.isTrue($modals.select('.rule-expression').property('disabled'));
      assert.isTrue($modals.select('.ok-button').classed('hide'));
      assert.isFalse($modals.select('.rule-locked').classed('hide'));
      assert.match($modals.select('.rule-locked').text(), /transform\.locked/, 'it says why');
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

    it('names the service again when it\'s rendered again, as after a change of language', () => {
      const Source = step(Rapid.UiRapidDatasetSource, dataset({ custom: false, serviceID: 'esri' }));
      $container.call(Source.render);
      const input = $container.select('.row-serviceid input').node();
      const name = input.value;
      assert.isNotEmpty(name);

      input.value = 'in another language';
      $container.call(Source.render);
      assert.strictEqual(input.value, name);
    });

    it('shows the server, layers and ID field of the user\'s own dataset on a server, which can\'t be changed', () => {
      const ds = dataset({
        serviceID: 'esri',
        sourceUrl: 'https://example.com/MapServer',
        sourceLayers: [{ id: 2, name: 'Highways' }, { id: 8 }],
        idField: 'OID'
      });
      const Source = step(Rapid.UiRapidDatasetSource, ds);
      $container.call(Source.render);

      assert.strictEqual(Source.status().summary, context.systems.l10n.t('rapid_dataset_settings.source.summary.server'));
      for (const [row, value] of Object.entries({ sourceurl: ds.sourceUrl, sourcelayers: 'Highways, 8', idfield: 'OID' })) {
        const $row = $container.select(`.row-${row}`);
        assert.isFalse($row.classed('hide'), row);
        assert.strictEqual($row.select('input').property('value'), value);
        assert.isTrue($row.select('input').property('disabled'), row);
      }
      assert.isFalse($container.select('.row-name input').property('disabled'));   // (the user's own to change)
    });

    it('has no row for layers when the data is a file', () => {
      const Source = step(Rapid.UiRapidDatasetSource);
      $container.call(Source.render);
      assert.isTrue($container.select('.row-sourcelayers').classed('hide'));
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
      assert.strictEqual($container.selectAll('.dataset-settings-wrap .dataset-source').size(), 1);   // it opens on the first step, Source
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

      Settings.Match.RulesTable.rows[0].formula = 'candidate.highway ==';
      Settings.render();
      assert.isTrue($container.select('.flow-step-match').classed('invalid'));
      assert.isTrue($container.select('.ok-button').classed('disabled'));

      assert.strictEqual(Settings.step, 'source', 'it opens on the first step');
      $container.select('.ok-button').node().click();
      assert.strictEqual(Settings.step, 'match');
      assert.isTrue($container.select('.rule-row .field-formula').classed('invalid'));
      assert.strictEqual(ds.conflation.rules[0].formula, SAME_LINE);   // nothing was saved
    });

    it('saves the lookup tables that were changed, and deletes the ones deleted, on OK', () => {
      const saved = [];
      const noop = () => {};
      const deleted = [];
      const renamed = [];
      const mine = new Rapid.RapidLookupTable('mine');
      const theirs = new Rapid.RapidLookupTable('theirs', [['a', { b: 'c' }]]);
      context.systems.rapid = {
        get tableRows() { return new Map([...this.tables].map(([id, table]) => [id, table.rows])); }, 
        tables: new Map([['mine', mine], ['theirs', theirs]]), catalog: new Map(), isUserTable: tableID => tableID === 'mine' || tableID === 'theirs',
        saveTableAsync: table => saved.push(table), deleteTableAsync: tableID => deleted.push(tableID), saveDatasetSettings: noop,
        renameTableAsync: (oldID, newID) => renamed.push([oldID, newID, saved.length])
      };
      context.systems.gfx = { scene: { dirtyLayers: noop }, immediateRedraw: noop };
      const $modals = d3.select(document.createElement('div'));
      context.$container = $modals;   // (the table's editor opens on top of the screen)
      try {
        const ds = dataset({ getThumbnail: () => '', clean: {}, loadState: 'none' });
        ds.dictionary = new Rapid.RapidDataDictionary(context);
        ds.dictionary.transforms = [{ order: 0, formula: 'lookup(tables.t, source.a)' }];
        const Settings = screenFor(ds);
        Settings.step = 'transform';

        const $t = $container.selectAll('.tables-row').filter(d => d === 't');
        $t.select('.tables-edit-button').node().dispatchEvent(new Event('click'));
        $modals.select('.lookup-add-value').node().dispatchEvent(new Event('click'));
        const input = $modals.select('.lookup-row .lookup-value input').node();
        input.value = 'x';
        input.dispatchEvent(new Event('change'));
        const textarea = $modals.select('.lookup-tags-text').node();
        textarea.value = 'highway=path';
        textarea.dispatchEvent(new Event('change'));

        const $mine = $container.selectAll('.tables-row').filter(d => d === 'mine');
        $mine.select('.tables-action-trash').node().dispatchEvent(new Event('click'));

        const $theirs = $container.selectAll('.tables-row').filter(d => d === 'theirs');
        $theirs.select('.tables-edit-button').node().dispatchEvent(new Event('click'));
        const name = $modals.select('.table-name').node();
        name.value = 'ours';
        name.dispatchEvent(new Event('change'));

        Settings._clickedOk();
        assert.deepEqual(saved.map(table => table.toJSON()), [{ id: 't', rows: { x: { highway: 'path' } } }, { id: 'ours', rows: { a: { b: 'c' } } }]);
        assert.deepEqual(deleted, ['mine']);
        assert.deepEqual(renamed, [['theirs', 'ours', 0]], 'renamed before the tables are saved');
        assert.deepEqual(ds.dictionary.toJSON().transforms, [{ order: 0, formula: 'lookup(tables.t, source.a)' }]);
      } finally {
        delete context.systems.rapid;
        delete context.systems.gfx;
        $modals.remove();
        context.$container = d3.select(null);
      }
    });

    it('deletes the user\'s own dataset, after asking', () => {
      const deleted = [];
      context.systems.rapid = { deleteCustomDatasetAsync: datasetID => deleted.push(datasetID), tables: new Map(), tableRows: new Map() };
      context.$container = d3.select('body').append('div');
      try {
        const Settings = screenFor(dataset());
        let numClosed = 0;
        Settings.Modal.close = () => numClosed++;
        const click = $selection => $selection.node().dispatchEvent(new Event('click'));
        const areYouSure = () => Settings.AreYouSure.Modal.$content;

        click($container.select('.delete-button'));
        assert.match(areYouSure().select('.modal-text').text(), /rapid_dataset_settings\.delete\.instructions/);
        click(areYouSure().select('.cancel-button'));
        assert.isFalse(Settings.AreYouSure.isShown);
        assert.deepEqual(deleted, []);
        assert.strictEqual(numClosed, 0, 'back to the screen');

        click($container.select('.delete-button'));
        click(areYouSure().select('.ok-button'));
        assert.isFalse(Settings.AreYouSure.isShown);
        assert.deepEqual(deleted, ['test']);
        assert.strictEqual(numClosed, 1);
      } finally {
        delete context.systems.rapid;
        context.$container.remove();
        context.$container = d3.select(null);
      }
    });
  });
});
