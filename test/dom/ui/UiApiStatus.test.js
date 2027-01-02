describe('UiApiStatus', () => {
  const context = new Rapid.MockContext();
  let $container, config;

  // A ConfigSystem that says which of the link's files failed
  class MockConfig extends Rapid.MockSystem {
    constructor(context) {
      super(context);
      this.linkErrors = new Map();
    }
    fail(...assetIDs) {
      this.linkErrors = new Map(assetIDs.map(assetID => [assetID, new Error('404')]));
      this.emit('linkerrorschange');
    }
  }

  const messages = () => $container.selectAll('.api-status-message').nodes().map(node => node.__data__.id);

  beforeEach(() => {
    config = new MockConfig(context);
    context.services = {};
    context.systems = {
      config: config,
      editor: new Rapid.MockSystem(context),
      gfx: new Rapid.MockSystem(context),
      l10n: new Rapid.LocalizationSystem(context)
    };
    $container = d3.select('body').append('div');
  });

  afterEach(() => {
    $container.remove();
  });


  it('shows nothing if there are no problems', () => {
    new Rapid.UiApiStatus(context).render($container);
    assert.deepEqual(messages(), []);
  });

  it('works without a ConfigSystem', () => {
    context.systems.config = undefined;
    new Rapid.UiApiStatus(context).render($container);
    assert.deepEqual(messages(), []);
  });

  it('shows the link\'s files that failed before it was made', () => {
    config.fail('a');
    new Rapid.UiApiStatus(context).render($container);
    assert.deepEqual(messages(), ['config_failed']);
  });

  it('follows the link\'s files while Rapid runs', () => {
    new Rapid.UiApiStatus(context).render($container);
    config.fail('a', 'b');
    assert.deepEqual(messages(), ['config_failed']);
    config.fail();
    assert.deepEqual(messages(), []);
  });

  it('stays dismissed until the files are loaded again', () => {
    const status = new Rapid.UiApiStatus(context);
    status.render($container);
    config.fail('a');
    $container.select('.api-status-message a').node().dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));
    assert.deepEqual(messages(), []);
    status.render();
    assert.deepEqual(messages(), []);

    config.fail('a');
    assert.deepEqual(messages(), ['config_failed']);
  });
});
