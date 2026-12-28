import {collectionContents} from "../helpers/collections.mjs";
import {clonePlain} from "../helpers/values.mjs";

export const FOUNDRY_PERSISTENCE_CODES = Object.freeze({
  OK: "OK",
  NO_UPDATES: "NO_UPDATES",
  DOCUMENT_NOT_FOUND: "DOCUMENT_NOT_FOUND",
  UNSUPPORTED_OPERATION: "UNSUPPORTED_OPERATION"
});

/* -------------------------------------------- */

/**
 * V14 ArrayFields persist only as whole values: an element path such as `system.pools.1.value` is dropped
 * without error. Fold element paths into one write of the Document's detached source array, as
 * WildPathActor's own pool writes do. With `planned` (the source the indices were read against), an element
 * with an id is found by that id, so a write still reaches its element after another write moved it.
 */
export function foldArrayElementUpdates(document, updates, planned=null) {
  let source = null;
  const folded = {};
  for ( const [path, value] of Object.entries(updates ?? {}) ) {
    const match = ELEMENT_PATH.exec(path);
    if ( match ) source ??= document?.toObject?.(true) ?? null;
    const array = match ? valueAtPath(source, match[1]) : null;
    const id = match ? valueAtPath(planned, match[1])?.[Number(match[2])]?.id : undefined;
    const element = !Array.isArray(array) ? null
      : (id === undefined) ? array[Number(match[2])] : array.find(entry => entry?.id === id);
    if ( !element || (typeof element !== "object") ) {
      folded[path] = value;
      continue;
    }
    setAtPath(element, match[3], value);
    folded[match[1]] = array;
  }
  return folded;
}

const ELEMENT_PATH = /^(.+?)\.(\d+)\.(.+)$/u;

/** `updates` as pool values by id and the rest, or null when another array element path is among them. */
function poolValueUpdates(updates, planned) {
  const values = {}, rest = {};
  for ( const [path, value] of Object.entries(updates) ) {
    const id = planned.system?.pools?.[/^system\.pools\.(\d+)\.value$/u.exec(path)?.[1]]?.id;
    if ( id !== undefined ) values[id] = value;
    else if ( ELEMENT_PATH.test(path) ) return null;
    else rest[path] = value;
  }
  return {values, rest};
}

function valueAtPath(object, path) {
  return path.split(".").reduce((value, key) => value?.[key], object);
}

function setAtPath(object, path, value) {
  const keys = path.split(".");
  const parent = keys.slice(0, -1).reduce((target, key) => (target[key] ??= {}), object);
  parent[keys.at(-1)] = value;
}

/** `documentResolver({ref})` finds a document handed over only by its ref; without one, a UUID is resolved by Foundry. */
export function createFoundryV14DocumentPersistenceAdapter({documentResolver=null}={}) {
  /**
   * Finds the document and runs one supported operation on it; every outcome is a result object. `refKey` names the
   * document's ref in that result, `data` stands in all of them, and `run` returns what only a success adds. Without
   * a change in `updates` (when the operation has any) nothing is run.
   */
  async function operate({document, ref, refKey="actorRef", noun, missing, method, updates, data={}, metadata}, run) {
    const resolved = document || await resolveDocument(ref, documentResolver);
    if ( !resolved ) return persistenceFailure(FOUNDRY_PERSISTENCE_CODES.DOCUMENT_NOT_FOUND, {reason: missing, [refKey]: ref, ...data, metadata});
    const ofActor = refKey === "actorRef";
    const found = {[refKey]: ref ?? (ofActor ? documentRef : documentRefOf)(resolved), ...data, metadata};
    if ( (updates !== undefined) && !Object.keys(updates ?? {}).length ) {
      return persistenceSuccess(FOUNDRY_PERSISTENCE_CODES.NO_UPDATES, {...found, result: ofActor ? null : resolved});
    }
    if ( typeof resolved[method] !== "function" ) return persistenceFailure(FOUNDRY_PERSISTENCE_CODES.UNSUPPORTED_OPERATION, {
      reason: `Resolved ${noun} does not support ${method}().`, ...found});
    return persistenceSuccess(FOUNDRY_PERSISTENCE_CODES.OK, {...found, ...await run(resolved)});
  }

  return {
    id: "foundry-v14-document-persistence",
    type: "foundry-v14-document-persistence",
    label: "Foundry V14 Document Persistence",

    /** Whether this Actor was deleted since it was read: its Token is off its Scene, or it is no longer in the world. */
    actorGone(actor) {
      if ( (actor?.documentName !== "Actor") || actor.pack ) return false;
      const [held, id] = actor.isToken ? [actor.token?.parent?.tokens, actor.token?.id] : [globalThis.game?.actors, actor.id];
      return Boolean(held?.has) && !held.has(id);
    },
    updateActor({actor=null, actorRef=null, updates={}, operation={}, metadata={}}={}) {
      return operate({document: actor, ref: actorRef, noun: "Actor document", missing: "Actor document could not be resolved.",
        method: "update", updates, metadata}, async document => {
        // An Actor's record sync (a pool the effect this commit just created grants) may still be landing: fold onto the
        // pools it stores, or this write puts back the array it replaced. Its indices still name what they were read against.
        // Pool values alone join that queue (updatePools), so a refill started meanwhile reads this write.
        const planned = Object.keys(updates).some(path => ELEMENT_PATH.test(path)) ? (document.toObject?.(true) ?? null) : null;
        const pools = (planned && document.updatePools) ? poolValueUpdates(clonePlain(updates), planned) : null;
        if ( planned && !pools ) await document.recordsSettled?.();
        const result = pools ? await document.updatePools(pools.values, pools.rest, clonePlain(operation) ?? {})
          : await document.update(foldArrayElementUpdates(document, clonePlain(updates), planned), clonePlain(operation) ?? {});
        return {updates, result};
      });
    },

    createEmbeddedDocuments({parent=null, actor=null, actorRef=null, embeddedName, documents=[], operation={}, metadata={}}={}) {
      return operate({document: parent ?? actor, ref: actorRef, noun: "parent document",
        missing: "Parent document could not be resolved for embedded document creation.",
        method: "createEmbeddedDocuments", data: {embeddedName}, metadata}, async document => ({
        documents,
        result: collectionContents(await document.createEmbeddedDocuments(String(embeddedName), clonePlain(documents) ?? [],
          clonePlain(operation) ?? {}))
      }));
    },

    updateDocument({document=null, documentRef=null, updates={}, operation={}, metadata={}}={}) {
      return operate({document, ref: documentRef, refKey: "documentRef", noun: "document", missing: "Document could not be resolved for update.",
        method: "update", updates, metadata}, async resolved => ({
        updates,
        result: await resolved.update(clonePlain(updates), clonePlain(operation) ?? {})
      }));
    },

    deleteDocument({document=null, documentRef=null, operation={}, metadata={}}={}) {
      return operate({document, ref: documentRef, refKey: "documentRef", noun: "document", missing: "Document could not be resolved for deletion.",
        method: "delete", metadata}, async resolved => ({result: await resolved.delete(clonePlain(operation) ?? {})}));
    },

    toggleStatusEffect({actor=null, actorRef=null, statusId, active=true, operation={}, metadata={}}={}) {
      return operate({document: actor, ref: actorRef, noun: "Actor document", missing: "Actor document could not be resolved for status toggle.",
        method: "toggleStatusEffect", data: {statusId}, metadata}, async document => ({
        result: await document.toggleStatusEffect(String(statusId), {active: active === true, ...(clonePlain(operation) ?? {})})
      }));
    }
  };
}

/* -------------------------------------------- */

async function resolveDocument(ref, resolver) {
  if ( !ref ) return null;
  if ( resolver ) return await resolver({ref});
  if ( typeof globalThis.fromUuid === "function" && looksLikeUuid(ref) ) return await globalThis.fromUuid(ref);
  return null;
}

function persistenceSuccess(code, data={}) {
  return {
    ok: true,
    code,
    ...clonePersistenceData(data)
  };
}

function persistenceFailure(code, data={}) {
  return {
    ok: false,
    code,
    ...clonePersistenceData(data)
  };
}

function clonePersistenceData(data) {
  return {
    ...data,
    updates: clonePlain(data.updates ?? {}),
    documents: clonePlain(data.documents ?? undefined),
    metadata: clonePlain(data.metadata ?? {})
  };
}

function documentRef(document) {
  return document?.uuid ?? (document?.id ? `actor:${document.id}` : null);
}

function documentRefOf(document) {
  return document?.uuid ?? document?.id ?? null;
}

function looksLikeUuid(value) {
  return typeof value === "string" && /^[A-Z][A-Za-z]+[.]/.test(value);
}
