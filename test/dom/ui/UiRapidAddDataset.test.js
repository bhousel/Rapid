import { EsriServerError } from '../../../modules/services/EsriService.ts';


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


  describe('a server\'s layers', () => {
    const serverUrl = 'https://example.com/arcgis/rest/services/My_Roads/MapServer';
    const layers = [
      { id: 1, name: 'Highways, small scale', geometry: 'line', isZoomedOut: true },
      { id: 2, name: 'Highways', geometry: 'line', isZoomedOut: false },
      { id: 8, name: 'Streets', geometry: 'line', isZoomedOut: false }
    ];
    let screen, asked, answer;

    beforeEach(() => {
      asked = [];
      answer = () => Promise.resolve({ name: 'My_Roads', layers: layers });

      const esri = new Rapid.EsriService(context);   // (reads the urls)
      esri.getServerInfoAsync = url => {
        asked.push(url);
        return answer();
      };
      context.services = { esri: esri };
      context.systems.rapid = { catalog: new Map() };
      context.$container = d3.select('body').append('div').attr('class', 'modal-wrap');

      screen = new Rapid.UiRapidAddDataset(context);
      screen.show();
    });

    afterEach(() => {
      context.$container.remove();
      context.$container = d3.select(null);
      context.services = {};
      delete context.systems.rapid;
    });

    const $content = () => screen.Modal.$content;
    const checked = () => $content().selectAll('.layer-item input').nodes().map(node => node.checked);
    const isReady = () => !$content().select('.next-button').classed('disabled');

    // Enters a url as the user would, and waits for the server to answer
    async function enter(url) {
      const node = $content().select('.field-url').node();
      node.value = url;
      node.dispatchEvent(new Event('input'));
      await new Promise(resolve => { setTimeout(resolve, 0); });
    }

    function click(i) {
      const node = $content().selectAll('.layer-item input').nodes()[i];
      node.checked = !node.checked;
      node.dispatchEvent(new Event('change'));
    }

    it('are hidden until a server\'s url is entered', async () => {
      assert.isTrue($content().select('.row-layers').classed('hide'));
      await enter('https://example.com/roads.geojson');
      assert.isTrue($content().select('.row-layers').classed('hide'));
      assert.isEmpty(asked);
    });

    it('are listed with none checked, and at least one is needed to go on', async () => {
      await enter(serverUrl);
      assert.isFalse($content().select('.row-layers').classed('hide'));
      assert.deepEqual($content().selectAll('.layer-name').nodes().map(node => node.textContent), layers.map(layer => layer.name));
      assert.isTrue($content().select('.layer-item').classed('zoomed-out'));
      assert.deepEqual(checked(), [false, false, false]);
      assert.isFalse(isReady());

      click(1);
      click(2);
      assert.isTrue(isReady());
      const info = screen._checkFields();
      assert.strictEqual(info.datasetUrl, serverUrl);
      assert.deepEqual(info.datasetLayers, [{ id: 2, name: 'Highways' }, { id: 8, name: 'Streets' }]);

      click(1);
      click(2);
      assert.isFalse(isReady());
    });

    it('fill in the name and the ID from the server\'s name, but not over what the user typed', async () => {
      $content().select('.row-name input').property('value', 'Mine');
      await enter(serverUrl);
      const info = screen._checkFields();
      assert.strictEqual(info.datasetName, 'Mine');
      assert.strictEqual(info.datasetID, 'user-My_Roads');
    });

    it('start with the layer that the url names, or the only one, checked', async () => {
      await enter(`${serverUrl}/8`);
      assert.deepEqual(checked(), [false, false, true]);
      assert.strictEqual(screen._checkFields().datasetUrl, serverUrl);

      await enter(`${serverUrl}/2`);
      assert.deepEqual(checked(), [false, true, false]);
      assert.lengthOf(asked, 1);   // (it's the same server)

      answer = () => Promise.resolve({ name: 'Other', layers: [layers[1]] });
      await enter('https://example.com/arcgis/rest/services/Other/FeatureServer');
      assert.deepEqual(checked(), [true]);
    });

    it('are replaced by a message if the server can\'t be used', async () => {
      const l10n = context.systems.l10n;
      answer = () => Promise.reject(new EsriServerError('login', 'Token Required'));
      await enter(serverUrl);
      assert.isTrue($content().select('.row-layers').classed('hide'));
      assert.include($content().select('.row-url .field-feedback').text(), l10n.t('rapid_add_dataset.layers.error.login'));
      assert.isFalse(isReady());

      answer = () => Promise.reject(new EsriServerError('server', 'Invalid URL'));
      await enter('https://example.com/arcgis/rest/services/Other/FeatureServer');
      assert.include($content().select('.row-url .field-feedback').text(), l10n.t('rapid_add_dataset.layers.error.server', { message: 'Invalid URL' }));

      answer = () => Promise.resolve({ name: 'Other', layers: layers });   // it's back: entering it again asks again
      await enter('https://example.com/arcgis/rest/services/Other/FeatureServer/');
      assert.deepEqual(checked(), [false, false, false]);

      await enter('https://example.com/roads.geojson');
      assert.strictEqual($content().select('.row-url .field-feedback').text(), '');
    });

    it('are removed when the url is cleared, and the rest of the dialog is updated', async () => {
      await enter(`${serverUrl}/8`);
      assert.lengthOf(checked(), 3);
      assert.isTrue(isReady());

      await enter('');
      assert.isEmpty(checked());
      assert.isTrue($content().select('.row-layers').classed('hide'));
      assert.isFalse(isReady());   // (the buttons render after the layers)
    });

    it('are removed when the url is changed to one that isn\'t a server\'s, and the rest of the dialog is updated', async () => {
      await enter(serverUrl);
      assert.lengthOf(checked(), 3);
      assert.isFalse(isReady());   // (no layer is checked)

      await enter('https://example.com/roads.geojson');
      assert.isEmpty(checked());
      assert.isTrue($content().select('.row-layers').classed('hide'));
      assert.isTrue(isReady());    // (the buttons render after the layers)
    });

    it('ignore the answer of a server whose url was replaced', async () => {
      let resolveFirst;
      answer = () => new Promise(resolve => { resolveFirst = resolve; });
      await enter(serverUrl);
      await enter('https://example.com/roads.geojson');
      resolveFirst({ name: 'My_Roads', layers: layers });
      await new Promise(resolve => { setTimeout(resolve, 0); });
      assert.isTrue($content().select('.row-layers').classed('hide'));
      assert.strictEqual($content().select('.row-name input').property('value'), '');
    });
  });

});
