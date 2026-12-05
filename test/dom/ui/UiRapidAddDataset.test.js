describe('UiRapidAddDataset', () => {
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


  describe('progress', () => {
    it('is hidden until the data loads', () => {
      const modal = new Rapid.UiRapidAddDataset(context);
      modal._renderProgress($container);
      assert.isTrue($container.select('.rapid-add-dataset-progress').classed('hide'));
    });

    it('shows an indeterminate bar while the data is read', () => {
      const modal = new Rapid.UiRapidAddDataset(context);
      modal._progress = { stage: 'read', done: 0, total: 0 };
      modal._renderProgress($container);

      assert.isFalse($container.select('.rapid-add-dataset-progress').classed('hide'));
      assert.isNull($container.select('progress').attr('value'));
      assert.strictEqual($container.select('.progress-label').text(), context.systems.l10n.t('rapid_add_dataset.progress.read'));
    });

    it('shows how many features are loaded', () => {
      const modal = new Rapid.UiRapidAddDataset(context);
      modal._progress = { stage: 'load', done: 1200, total: 4000 };
      modal._renderProgress($container);

      const $bar = $container.select('progress');
      assert.strictEqual($bar.attr('value'), '0.3');
      assert.strictEqual($bar.attr('max'), '1');
      assert.strictEqual($container.select('.progress-label').text(), context.systems.l10n.t('rapid_add_dataset.progress.load', { done: '1,200', total: '4,000' }));
    });

    it('counts the features of a file that\'s read as a stream, and fills the bar by what\'s read', () => {
      const modal = new Rapid.UiRapidAddDataset(context);
      modal._progress = { stage: 'load', done: 1500, total: 0, fraction: 0.25 };
      modal._renderProgress($container);

      assert.strictEqual($container.select('progress').attr('value'), '0.25');
      assert.strictEqual($container.select('.progress-label').text(), context.systems.l10n.t('rapid_add_dataset.progress.load_count', { done: '1,500' }));
    });
  });

});
