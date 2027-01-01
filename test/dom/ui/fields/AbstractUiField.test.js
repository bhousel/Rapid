describe('AbstractUiField', () => {

  const context = new Rapid.MockContext();
  let graph;

  class MockEditSystem extends Rapid.MockSystem {
    constructor(context) {
      super(context);
      this.id = 'editor';
    }
    get staging() {
      return { graph: graph };
    }
  }

  context.systems = {
    editor:  new MockEditSystem(context),
    l10n:    new Rapid.LocalizationSystem(context),
    schema:  new Rapid.SchemaSystem(context)
  };

  before(() => context.systems.l10n.initAsync());


  describe('isAllowed', () => {
    // Returns whether a field with this prerequisite can be shown for a node with these tags
    function isAllowed(prerequisiteTag, tags) {
      graph = new Rapid.Graph(context, [new Rapid.OsmNode(context, { id: 'n1', loc: [0, 0], tags: tags })]);
      const presetField = new Rapid.Field(context, { id: 'test', key: 'test', type: 'check', prerequisiteTag: prerequisiteTag });
      const field = new Rapid.UiFieldCheck(context, presetField, ['n1']);
      field.tags(tags);
      return field.isAllowed();
    }

    it('allows a field without a prerequisite', () => {
      assert.isTrue(isAllowed(undefined, {}));
    });

    it('checks a prerequisite `key`', () => {
      assert.isTrue(isAllowed({ key: 'barrier' }, { barrier: 'gate' }));
      assert.isFalse(isAllowed({ key: 'barrier' }, {}));
    });

    it('checks a prerequisite `keyNot`', () => {
      assert.isTrue(isAllowed({ keyNot: 'barrier' }, {}));
      assert.isFalse(isAllowed({ keyNot: 'barrier' }, { barrier: 'gate' }));
    });

    it('checks a prerequisite `value`', () => {
      const prerequisite = { key: 'barrier', value: 'gate' };
      assert.isTrue(isAllowed(prerequisite, { barrier: 'gate' }));
      assert.isFalse(isAllowed(prerequisite, { barrier: 'bollard' }));
      assert.isFalse(isAllowed(prerequisite, {}));
    });

    it('checks a prerequisite `valueNot`', () => {
      const prerequisite = { key: 'barrier', valueNot: 'gate' };
      assert.isTrue(isAllowed(prerequisite, { barrier: 'bollard' }));
      assert.isFalse(isAllowed(prerequisite, { barrier: 'gate' }));
      assert.isFalse(isAllowed(prerequisite, {}));
    });

    it('checks a prerequisite `values`', () => {
      const prerequisite = { key: 'cycle_barrier', values: ['double', 'triple'] };
      assert.isTrue(isAllowed(prerequisite, { cycle_barrier: 'double' }));
      assert.isTrue(isAllowed(prerequisite, { cycle_barrier: 'triple' }));
      assert.isFalse(isAllowed(prerequisite, { cycle_barrier: 'single' }));
      assert.isFalse(isAllowed(prerequisite, {}));
    });

    it('checks a prerequisite `valuesNot`', () => {
      const prerequisite = { key: 'religion', valuesNot: ['none', ''] };
      assert.isTrue(isAllowed(prerequisite, { religion: 'christian' }));
      assert.isFalse(isAllowed(prerequisite, { religion: 'none' }));
      assert.isFalse(isAllowed(prerequisite, {}));
    });

    it('allows a field that has a value already, whatever its prerequisite', () => {
      assert.isTrue(isAllowed({ key: 'cycle_barrier', values: ['double'] }, { cycle_barrier: 'single', test: 'yes' }));
    });
  });
});
