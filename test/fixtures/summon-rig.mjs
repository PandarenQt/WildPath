import {createFoundrySummons} from "../../module/adapters/foundry-v14-summons.mjs";

/** A square grid's eight neighbours. */
export const square = ({i, j}) => [-1, 0, 1].flatMap(di => [-1, 0, 1].map(dj => ({i: i + di, j: j + dj})))
  .filter(offset => (offset.i !== i) || (offset.j !== j));

/**
 * A Scene "s" of 100-px squares with a caster's Token at its corner, and the summons adapter bringing `source` (an Actor
 * with a uuid) onto it as Tokens t0, t1 and on.
 * `token` gives each made Token its further fields, `documents` more that fromUuid finds, `ports` more of the adapter's.
 */
export function summonRig(source, {token=() => ({}), game={}, documents={}, ...ports}={}) {
  const tokens = new Map();
  let made = 0;
  const scene = {id: "s", tokens: {[Symbol.iterator]: () => tokens.values(), get: id => tokens.get(id)},
    dimensions: {sceneRect: {contains: (x, y) => (x >= 0) && (y >= 0)}},
    grid: {getOffset: ({x, y}) => ({i: Math.floor(y / 100), j: Math.floor(x / 100)}), getAdjacentOffsets: square,
      getTopLeftPoint: ({i, j}) => ({x: j * 100, y: i * 100})},
    createEmbeddedDocuments: async (type, data) => data.map((entry, i) => {
      const created = {...entry, id: `t${made++}`, parent: scene, ...token(i)};
      tokens.set(created.id, created);
      return created;
    }),
    deleteEmbeddedDocuments: async (type, ids) => { for ( const id of ids ) tokens.delete(id); }};
  const casterToken = {id: "caster", x: 0, y: 0, disposition: 1, parent: scene, getOccupiedGridSpaceOffsets: () => [{i: 0, j: 0}]};
  tokens.set("caster", casterToken);
  source.getTokenDocument = async data => ({toObject: () => ({...data})});
  const scenes = [scene];
  const found = {"Scene.s.Token.caster": casterToken, [source.uuid]: source, ...documents};
  const summons = createFoundrySummons({game: {user: {id: "gm"}, users: {activeGM: {id: "gm"}}, scenes, ...game},
    companions: {setControllers: async () => {}}, fromUuid: uuid => found[uuid] ?? null, ...ports});
  /** Resolves an Action with this `summon` for the caster; the Tokens it made. */
  const cast = (summon, {actor={uuid: "Actor.caster", system: {}}, summonPoints, configuration, ...definition}={}) =>
    summons.afterResolution({options: {actor, summonPoints}, state: {id: "cast", source: {tokenRef: "Scene.s.Token.caster"}, configuration,
      actionDefinition: {...definition, summon: {actorRef: source.uuid, ...summon}}}});
  return {scene, scenes, tokens, summons, cast};
}
