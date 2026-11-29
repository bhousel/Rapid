import { PROGRESS_MS, RenderFrame } from '../../../modules/pixi/RenderFrame.ts';


describe('RenderFrame', () => {
  describe('mayGoOn', () => {
    it('lets work go on while the frame has time', () => {
      const frame = new RenderFrame(1, 17);
      frame.deadline = performance.now() + 60000;
      assert.isTrue(frame.mayGoOn(performance.now() - 1000));
    });

    it('lets work go on for a moment from when it began, when the frame is out of time', () => {
      const frame = new RenderFrame(1, 17);
      frame.deadline = -Infinity;
      assert.isTrue(frame.mayGoOn(performance.now()));
      assert.isFalse(frame.mayGoOn(performance.now() - PROGRESS_MS));
    });
  });
});
