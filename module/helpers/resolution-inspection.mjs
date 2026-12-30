import { damageTypeKey, damageTypeLabel } from "./damage-type-label.mjs";
import { rollLabel } from "./multiplayer-authority.mjs";
import { countedRollTotal, rollFormulaForRequest } from "./rolls.mjs";
import { recordedAttackParts, recordedDefenseParts, signed } from "./breakdowns.mjs";
import { RESOLUTION_STATE_STATUS } from "./resolution-state.mjs";
import { reactionEventLine } from "../resolvers/reaction-resolver.mjs";
import { WILDPATH } from "../config.mjs";
const formulaOf = rollFormulaForRequest;
const refsOf = (target) => [target?.id, target?.uuid, target?.actorRef, target?.actorId, target?.tokenId].filter(Boolean);
const DURABILITY = new Set(["durabilityDamage", "durabilityHealing", "durabilityAbsorption"]);
// The engine values with words in lang/en.json (WILDPATH.INSPECTOR.<group>.<value>); any other shows as it is.
const WORDS = {
    Status: Object.values(RESOLUTION_STATE_STATUS),
    Mode: ["normal", "advantage", "disadvantage"],
    Method: ["digital", "natural", "total", "structured"],
    Outcome: ["hit", "criticalHit", "miss", "criticalMiss", "success", "criticalSuccess", "failure", "criticalFailure"],
    Change: ["damage", "healing", "absorption"],
    EffectAction: ["create", "update", "delete", "noop"]
};
const words = (group, value) => (value && WORDS[group].includes(value) ? `WILDPATH.INSPECTOR.${group}.${value}`
    : value ?? null);
// A roll the chat card names no way (rollLabel is null) by the pipeline's kind suffix: a die added to a d20 test (Bardic
// Inspiration), a number added (Flash of Genius), a miss made a hit (Peerless Aim), a d20 set (Stroke of Luck, Portent),
// Empowered Spell's reroll, a critical hit made a normal one (Guardian Emblem).
const KIND_SUFFIXES = [["-added-die", "AddedDie"], ["-added", "Added"], ["-forced-hit", "ForcedHit"], ["-forced-fail", "ForcedFail"], ["-set-natural", "SetNatural"],
    ["-empowered", "Empowered"], ["-uncritical", "Uncritical"]];
/** A roll's kind in words: the chat card's (`rollLabel`, typed damage with its type's key), else by its suffix, else as it is. */
function kindWords(request, kind) {
    const label = rollLabel(request);
    if (label?.damageType) {
        // A type with no lang entry (homebrew) in words, as the chat card names it; the template localizes a key and keeps words.
        const key = damageTypeKey(label.damageType);
        const i18n = globalThis.game?.i18n;
        return { kindLabel: "WILDPATH.CHAT.Roll.TypedDamage", kindType: !i18n || i18n.has(key) ? key : damageTypeLabel(label.damageType, i18n) };
    }
    if (label)
        return { kindLabel: label.key, ...(label.name ? { kindName: label.name } : {}) };
    const suffix = KIND_SUFFIXES.find(([end]) => kind.endsWith(end));
    return { kindLabel: suffix ? `WILDPATH.INSPECTOR.Kind.${suffix[1]}` : kind };
}
/** What a resolution with no Action of its own answers (a move that may provoke reactions), in the words its prompt uses. */
function eventWords(event) {
    if (!event)
        return null;
    const { label, labelData } = reactionEventLine(event);
    const i18n = globalThis.game?.i18n;
    if (!labelData)
        return i18n?.localize("WILDPATH.INSPECTOR.Reactions") ?? "WILDPATH.INSPECTOR.Reactions";
    return i18n?.format(label, { ...labelData, name: i18n.localize(labelData.name) }) ?? label;
}
export function inspectResolution(record) {
    const state = record.state ?? {};
    // A plan's target may be a target context (the target one level down) or a bare reference; the resolution's own
    // targets carry the names.
    const known = [...(state.targets ?? []), ...(state.input?.targets ?? [])];
    const knownName = (target) => target?.name ?? target?.target?.name
        ?? known.find(entry => entry.name && refsOf(entry).some(ref => refsOf(target).includes(ref)))?.name;
    const nameOf = (target) => knownName(target) ?? target?.tokenId ?? target?.actorRef ?? target?.uuid ?? "?";
    // A resource in words: the economy's own label (CONFIG.WILDPATH, a lang key), else the user's or controller's pool name.
    const economy = WILDPATH.ECONOMY_RESOURCES ?? {};
    const pools = [...(state.input?.actorSystem?.pools ?? []), ...(state.input?.controller?.actorSystem?.pools ?? [])];
    const resourceLabel = (id) => economy[id]?.label ?? pools.find(pool => pool.id === id)?.label ?? id;
    return {
        id: record.resolutionId ?? state.id ?? null,
        label: state.actionDefinition?.label ?? record.options?.action?.name ?? eventWords(state.sourceEvent) ?? record.resolutionId ?? "",
        status: state.status ?? null, statusLabel: words("Status", state.status) ?? "",
        initiatorUserId: record.initiatorUserId ?? null,
        stages: [...(state.completedStageIds ?? [])],
        rolls: (state.rollResults ?? []).map(entry => {
            const kind = String(entry.rollRequest?.metadata?.rollKind ?? entry.semanticType ?? entry.type ?? "");
            const mode = entry.rollRequest?.rollMode ?? "normal";
            const method = entry.rollResult?.provenance?.method ?? null;
            return {
                kind, ...kindWords(entry.rollRequest, kind),
                formula: entry.rollRequest ? formulaOf(entry.rollRequest).formula ?? null : null,
                // What its bonus is made of, where the request recorded it: an attack's.
                parts: recordedAttackParts(entry.rollRequest?.metadata?.statistic, entry.rollRequest?.definition?.modifierTotal),
                // An entry with no request (a d20 set, a number added) is no roll, so it has no mode.
                mode, modeLabel: entry.rollRequest ? words("Mode", mode) : null,
                natural: entry.rollResult?.natural ?? entry.rollResult?.die ?? null,
                // As it counted: at least its floor (Indomitable Might).
                total: countedRollTotal(entry.rollResult),
                method, methodLabel: words("Method", method)
            };
        }),
        attacks: (state.results?.attackResolution?.results ?? []).filter(result => result.outcome).map(result => {
            const added = (type) => (result.targetContext?.overrides ?? []).filter(override => override?.type === type)
                .reduce((sum, override) => sum + (Number(override.value) || 0), 0);
            const against = added("attack-bonus");
            return {
                target: nameOf(result.target), total: result.roll?.total ?? null, defense: result.defense?.value ?? null, outcome: result.outcome,
                outcomeLabel: words("Outcome", result.outcome),
                defenseParts: recordedDefenseParts(result.defense, added("defense-bonus")),
                // High ground, or what the target's own effects give attacks against it: in the total, not in the roll.
                against: against ? signed(against) : null
            };
        }),
        saves: (state.results?.saveResolution?.results ?? []).filter(result => result.outcome).map(result => ({
            // The total it was judged at (its floor counted), else its roll's.
            target: nameOf(result.target), total: result.total ?? result.roll?.total ?? null, dc: result.dc?.value ?? null, outcome: result.outcome,
            outcomeLabel: words("Outcome", result.outcome),
            automatic: result.automatic === true
        })),
        changes: (state.mutationPlans ?? []).filter(plan => DURABILITY.has(String(plan.type))).map(plan => {
            const type = String(plan.type).replace("durability", "").toLowerCase();
            return { target: nameOf(plan.target ?? plan.plan?.target), type, typeLabel: words("Change", type),
                amount: plan.plan?.amount ?? null, from: plan.plan?.from ?? null, to: plan.plan?.to ?? null };
        }),
        // Conditions and custom effects the Action applies; a condition's name is a lang key the template localizes.
        effects: (state.mutationPlans ?? []).filter(plan => plan.type === "conditionEffect").map(plan => ({
            target: nameOf(plan.target), effect: plan.definition?.name ?? plan.conditionId ?? "?", action: plan.action ?? null,
            actionLabel: words("EffectAction", plan.action)
        })),
        // Who paid, by name when it is a named creature of the resolution (a target's Legendary Resistance), else in words:
        // the acting creature (no `payerRef`, or its own: its own Heroic Inspiration), or another one (a controller, a
        // reaction die's holder).
        payments: (state.mutationPlans ?? []).filter(plan => plan.type === "resourcePayment").flatMap(plan => {
            const other = plan.payerRef && !refsOf(state.source ?? undefined).includes(plan.payerRef) ? plan.payerRef : null;
            const payerLabel = (other ? knownName({ actorRef: other, uuid: other }) : knownName(state.source ?? undefined))
                ?? `WILDPATH.INSPECTOR.Payer.${other ? "Other" : "Source"}`;
            return (plan.plan?.payments ?? []).map(payment => {
                // A counted resource (an Action, movement) records what is spent, so 0 to 1 is a cost: say so.
                const change = payment.path?.endsWith(".spent") ? (Number(payment.to) || 0) - (Number(payment.from) || 0) : null;
                return { payerLabel, resource: payment.resourceId ?? "", resourceLabel: resourceLabel(payment.resourceId ?? ""),
                    from: payment.from ?? null, to: payment.to ?? null,
                    ...(change === null ? {} : { change: Math.abs(change), changeLabel: `WILDPATH.INSPECTOR.${change < 0 ? "Regained" : "Spent"}` }) };
            });
        }),
        errors: (state.errors ?? []).map(error => error.reason ?? error.code ?? "")
    };
}
