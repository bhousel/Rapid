describe('UiModal', () => {
  const context = new Rapid.MockContext();
  let $container;

  function delay(msec) {
    return new Promise(resolve => { setTimeout(resolve, msec); });
  }

  beforeEach(() => {
    context.$container = $container = d3.select('body').append('div').attr('class', 'modal-wrap');
  });

  afterEach(() => {
    $container.remove();
    context.$container = d3.select(null);
  });

  // Note: Esc/Backspace dismissal is routed through `UiSystem`'s modal stack, so it
  // can't be exercised here without a running `UiSystem`.  See `knowledge/current.md`.

  it('can be instantiated and shown', () => {
    const modal = new Rapid.UiModal(context).show();
    assert.isOk(modal);
    assert.isTrue(modal.isShown);
  });

  it('has a content section', () => {
    const modal = new Rapid.UiModal(context).show();
    assert.strictEqual(modal.$modal.selectAll('div.content').size(), 1);
  });

  it('can be dismissed by calling close', () => {
    const modal = new Rapid.UiModal(context).show();
    const node = modal.$shaded.node();
    modal.close();
    return delay(275)
      .then(() => {
        d3.timerFlush();
        assert.isNull(node.parentNode);
      });
  });

  it('can be dismissed by clicking the close button', () => {
    const modal = new Rapid.UiModal(context).show();
    const node = modal.$shaded.node();
    const target = modal.$modal.select('button.close').node();
    target.dispatchEvent(new MouseEvent('click'));
    return delay(275)
      .then(() => {
        d3.timerFlush();
        assert.isNull(node.parentNode);
      });
  });


  describe('stacked modals', () => {
    beforeEach(() => {
      context.systems.ui = new Rapid.UiSystem(context);
    });

    afterEach(() => {
      delete context.systems.ui;
    });

    // Only the top modal blurs what's behind it (see `.shaded.covered` in the css)
    const covered = () => $container.selectAll('.shaded').nodes().map(node => node.classList.contains('covered'));

    it('covers the modals below, once the top one has faded in', () => {
      new Rapid.UiModal(context).show();
      new Rapid.UiModal(context).show();
      new Rapid.UiModal(context).show();
      assert.deepEqual(covered(), [false, false, false]);

      return delay(325)
        .then(() => {
          d3.timerFlush();
          assert.deepEqual(covered(), [true, true, false]);
        });
    });

    it('uncovers the next modal as soon as the top one starts to close', () => {
      new Rapid.UiModal(context).show();
      new Rapid.UiModal(context).show();
      const top = new Rapid.UiModal(context).show();

      return delay(325)
        .then(() => {
          d3.timerFlush();
          top.close();
          assert.deepEqual(covered(), [true, false, false]);
        });
    });
  });

});
