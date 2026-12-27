type Layer = new (...args: never[]) => {undoHistory(): Promise<unknown[]>};

/**
 * One undo (Ctrl+Z) on the Token layer at a time: Foundry takes the entry off the history and prepares it at once, so a
 * second press would be judged against the move still being undone, refused, and its entry lost.
 */
export function registerUndoQueue(config: {Canvas?: {layers?: {tokens?: {layerClass?: unknown}}}}) {
  const tokens = config.Canvas?.layers?.tokens;
  const Base = tokens?.layerClass as Layer | undefined;
  if ( !tokens || !Base ) return;
  class WildPathTokenLayer extends Base {
    #undoing: Promise<unknown> = Promise.resolve();

    /** @inheritDoc */
    override undoHistory() {
      const undo = () => super.undoHistory();
      const run = this.#undoing.then(undo, undo);
      this.#undoing = run;
      return run;
    }
  }
  tokens.layerClass = WildPathTokenLayer;
}
