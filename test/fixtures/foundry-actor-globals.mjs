/** Only the globals needed to import the real Actor class; no Foundry schema emulation. Import it above that import. */
globalThis.Actor = class {};
globalThis.foundry = {data: {fields: {}, ActiveEffectTypeDataModel: class {}}, utils: {isEmpty: value => Object.keys(value).length === 0}};
Math.clamp = (value, min, max) => Math.min(Math.max(value, min), max);
