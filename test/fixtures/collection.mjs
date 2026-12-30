/** Foundry's Collection as its callers see it: a Map that iterates its documents, not its entries. */
export class Collection extends Map {
  [Symbol.iterator]() { return this.values(); }
}

/** A Collection of `documents`, each under its id. */
export const collection = (documents=[]) => new Collection(documents.map(document => [document.id, document]));

/** `documents`, a list the test may go on filling, with a Collection's `get`. */
export const withGet = (documents=[]) => Object.assign(documents, {get: id => documents.find(entry => entry.id === id)});
