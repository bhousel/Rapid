import { UiIntro } from '../../../modules/ui/intro/UiIntro.ts';


describe('UiSystem', () => {

  // What to show first, at startup. The UI needs a full app to render, so these tests use a system made
  // without its constructor, with stand-ins for what `startAsync` uses.
  describe('startAsync', () => {
    const origStart = UiIntro.prototype.start;
    let context, ui, editor, introStarted;

    beforeEach(() => {
      introStarted = false;
      UiIntro.prototype.start = () => { introStarted = true; };

      context = new Rapid.MockContext();
      context.container = () => d3.select(document.body);
      context.enter = () => {};
      editor = {
        canRestoreBackup: true,   // there are sessions to restore
        startAsync: () => Promise.resolve(),
        dismissRestore: () => { editor.canRestoreBackup = false; }
      };
      context.systems = {
        editor: editor,
        map: { startAsync: () => Promise.resolve() },
        urlhash: { initialHashParams: new Map([['walkthrough', 'true']]) }
      };

      ui = Object.assign(Object.create(Rapid.UiSystem.prototype), { context: context, _startPromise: null });
      ui.render = () => {};
      ui.resize = () => {};
    });

    afterEach(() => {
      UiIntro.prototype.start = origStart;
    });


    it('`walkthrough=true` starts the walkthrough, and doesn\'t wait to offer a restore (which stops backups)', async () => {
      await ui.startAsync();
      assert.isTrue(introStarted);
      assert.isFalse(editor.canRestoreBackup);
    });
  });


  describe('showStartupError', () => {
    let context, $container, ui;

    beforeEach(() => {
      $container = d3.select(document.createElement('div'));
      context = new Rapid.MockContext();
      context.container = () => $container;
      context.systems = {
        l10n: new Rapid.LocalizationSystem(context)   // with no strings: they may be what failed
      };
      ui = Object.assign(Object.create(Rapid.UiSystem.prototype), { context: context, _started: false });
    });

    it('says that a file took too long, with the English text when no strings loaded, and offers to try again', () => {
      ui.showStartupError(new Rapid.FetchTimeoutError('asset-l10n_core_en'));
      assert.strictEqual($container.select('.startup-error-title').text(), `Rapid couldn't start`);
      assert.match($container.select('.startup-error-message').text(), /took too long/);
      assert.strictEqual($container.select('.startup-error-detail').text(), 'asset-l10n_core_en timed out');
      assert.strictEqual($container.select('.startup-error-retry').text(), 'Try again');
    });

    it('says which file failed, when it was an asset', () => {
      const err = new TypeError('Failed to fetch');
      err.assetURL = 'data/languages.min.json';
      ui.showStartupError(err);
      assert.strictEqual($container.select('.startup-error-detail').text(), 'Failed to fetch (data/languages.min.json)');
    });

    it('shows one message, the latest, when startup fails more than once', () => {
      ui.showStartupError(new Error('first'));
      ui.showStartupError(new Error('second'));
      assert.strictEqual($container.selectAll('.startup-error').size(), 1);
      assert.strictEqual($container.select('.startup-error-detail').text(), 'second');
      assert.match($container.select('.startup-error-message').text(), /Something went wrong/);
    });

    it('shows nothing once the UI has started', () => {
      ui._started = true;
      ui.showStartupError(new Error('a service failed'));
      assert.strictEqual($container.selectAll('.startup-error').size(), 0);
    });
  });
});
