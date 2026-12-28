import { sameMovementReactionBoundary } from "../helpers/movement-reaction-boundaries.mjs";
/** Runtime handles stay here. Approvals and directives contain only plain identities. */
export function createFoundryV14ReactionPauseAdapter() {
    const entries = new Map();
    function apply(entry) {
        if (!entry?.paused || entry.released || !entry.directive || !entry.token)
            return;
        const { token, boundary, directive } = entry;
        entry.released = true;
        delete entry.token;
        if (token.movement.id !== boundary.operationId || token.movement.state !== "paused")
            return;
        if (directive.directive === "cancel-parent")
            token.stopMovement();
        else
            token.resumeMovement(boundary.operationId, boundary.pauseKey);
    }
    return {
        expect(boundary) {
            const existing = entries.get(boundary.operationId);
            if (existing && !sameMovementReactionBoundary(existing.boundary, boundary))
                throw new Error("Movement pause identity changed.");
            // A move let go of is over once another one starts.
            for (const [id, entry] of entries)
                if (entry.released && (id !== boundary.operationId))
                    entries.delete(id);
            if (!existing)
                entries.set(boundary.operationId, { boundary: structuredClone(boundary), paused: false, released: false });
        },
        pause(token, operationId) {
            const entry = entries.get(operationId);
            if (!entry || entry.paused || entry.released)
                return;
            if (token.movement.id !== operationId)
                throw new Error("Reaction pause does not match current Foundry movement.");
            // This call must happen synchronously in moveToken, before returning to Foundry.
            entry.token = token;
            entry.paused = true;
            const continuation = token.pauseMovement(entry.boundary.pauseKey);
            if (!continuation) {
                token.stopMovement();
                throw new Error("Foundry could not establish the approved reaction pause.");
            }
            // Promise is a runtime handle, never part of pause or socket data.
            void continuation.catch(() => { if (token.movement.id === operationId)
                token.stopMovement(); });
            apply(entry);
        },
        /** The authority these moves wait on is gone: each one held here stops, and one still to be held stops where it would be. Whether any was held. */
        cancelAll() {
            const waiting = [...entries.values()].filter(entry => !entry.released && !entry.directive);
            // One its user stopped meanwhile holds nothing any more.
            const held = waiting.some(({ token, boundary }) => (token?.movement.id === boundary.operationId) && (token.movement.state === "paused"));
            for (const entry of waiting) {
                entry.directive = { boundary: entry.boundary, directive: "cancel-parent" };
                apply(entry);
            }
            return held;
        },
        release(directive) {
            const entry = entries.get(directive.boundary.operationId);
            if (!entry || !sameMovementReactionBoundary(entry.boundary, directive.boundary)
                || !["continue", "cancel-parent"].includes(directive.directive))
                return { ok: false, code: "MOVEMENT_BOUNDARY_MISMATCH" };
            if (entry.released || entry.directive)
                return { ok: true, duplicate: true };
            entry.directive = structuredClone(directive);
            apply(entry);
            return { ok: true };
        }
    };
}
