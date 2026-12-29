/**
 * The Actions this client's user is using, from the click until each is declared, refused or cancelled: while its choices,
 * targets or area are asked, no resolution knows of it yet (the coordinator's `isActing` takes over from there).
 */
const inUse = new Set();

/** Runs `run`, the use of an Action of `actor`, counted as in use until it ends. */
export async function usingAction(actor, run) {
  const use = {uuid: actor?.uuid};
  inUse.add(use);
  try {
    return await run();
  } finally {
    inUse.delete(use);
  }
}

/** Whether an Action of `actor` is being used on this client. */
export const isUsingAction = actor => [...inUse].some(({uuid}) => uuid === actor.uuid);
