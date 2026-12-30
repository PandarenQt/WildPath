/**
 * The Homebrew Builder's formula field: a small, safe grammar (no eval) turned into the engine's ValueExpressions,
 * and back. "2d6 + 3", "1d8 + mod(might)", "2 * prof", "floor(level / 2)" and "ceil(level / 2)" all work; an
 * expression outside the grammar (a context path) formats to null and stays editable only as JSON.
 *
 *   expr   := term (("+" | "-") term)*
 *   term   := unary (("*" | "/") unary)*
 *   unary  := "-" NUMBER | factor
 *   factor := NUMBER | [INT | "(" expr ")"] "d" INT ["r" ["<="] INT] | "(" expr ")" | prof | level | level(class) | mod(ability) | spellmod
 *           | score(ability) | resource(id) | resourcemax(id) | floor(expr) | ceil(expr) | min(expr, ...) | max(expr, ...)
 *           | stage | party | enemies(FEET) | allies(FEET) | creatures(FEET)
 *           | table(expr, NUMBER ":" expr, ..., ["else" ":" expr]) | damage | variable
 *
 * "damage" is the damage of the event a Trigger answers (`event.data.damage`, written in by withEventNumbers): "damage / 2" is half
 * the damage dealt. An Action no such event runs has none, and fails to resolve with it.
 */
const EVENT_DAMAGE = "event.data.damage";
/** The words a field has for its own context paths while `formatFormula` writes it (`variables`, as parseFormula reads them). */
let fieldWords = {};
class FormulaFailure extends Error {
    data;
    at;
    key;
    constructor(key, data, at) {
        super(key);
        this.data = data;
        this.at = at;
        // Nothing there to call unexpected: the text ended too early.
        this.key = ((key === "Unexpected") && !data.token) ? "Incomplete" : key;
    }
}
function tokenize(text) {
    const tokens = [];
    // Dice may reroll a low die once ("1d6r1", "1d10r<=2"): `reroll`, that number or lower. A bare "r2" (Foundry: exactly 2) is refused.
    const pattern = /\s*(?:(\d*)d(\d+)(?:r(<=)?(\d+))?|(\d+(?:\.\d+)?)|([a-z][a-z0-9-]*)|([+\-*/])|(\()|(\))|(,)|(:))/giy;
    let match;
    let index = 0;
    while (index < text.length) {
        pattern.lastIndex = index;
        match = pattern.exec(text);
        if (!match || (match[0].trim() === "")) {
            if (text.slice(index).trim() === "")
                break;
            throw new FormulaFailure("Unexpected", { token: text.slice(index).trim().slice(0, 12) }, index);
        }
        const at = index + (match[0].length - match[0].trimStart().length);
        if (match[2] !== undefined) {
            const reroll = (match[4] !== undefined) ? Number(match[4]) : null;
            if ((reroll !== null) && (((match[3] === undefined) && (reroll !== 1)) || (reroll < 1) || (reroll >= Number(match[2])))) {
                throw new FormulaFailure("Unexpected", { token: match[0].trim() }, at);
            }
            tokens.push({ kind: "dice", text: match[0].trim(), at, number: match[1] ? Number(match[1]) : 1, faces: Number(match[2]),
                ...((reroll !== null) ? { reroll } : {}) });
        }
        else if (match[5] !== undefined)
            tokens.push({ kind: "number", text: match[5], at, value: Number(match[5]) });
        else if (match[6] !== undefined)
            tokens.push({ kind: "word", text: match[6].toLowerCase(), at });
        else if (match[7] !== undefined)
            tokens.push({ kind: "op", text: match[7], at });
        else if (match[8] !== undefined)
            tokens.push({ kind: "open", text: "(", at });
        else if (match[9] !== undefined)
            tokens.push({ kind: "close", text: ")", at });
        else if (match[10] !== undefined)
            tokens.push({ kind: "comma", text: ",", at });
        else
            tokens.push({ kind: "colon", text: ":", at });
        index = pattern.lastIndex;
    }
    return tokens;
}
/**
 * Parse builder text into a ValueExpression. `dice: false` refuses dice (a DC, a rule's amount); `abilities` lists
 * the ability keys `mod(...)` accepts.
 */
export function parseFormula(text, { dice = true, abilities = null, variables = {} } = {}) {
    try {
        const source = String(text ?? "");
        if (!source.trim())
            throw new FormulaFailure("Empty", {}, 0);
        const tokens = tokenize(source);
        let position = 0;
        const peek = () => tokens[position];
        const take = () => tokens[position++];
        const expect = (kind) => {
            const token = take();
            if (token?.kind !== kind)
                throw new FormulaFailure(kind === "close" ? "Unbalanced" : "Unexpected", { token: token?.text ?? "" }, token?.at ?? source.length);
            return token;
        };
        const wordArgument = () => {
            expect("open");
            const word = take();
            if (word?.kind !== "word")
                throw new FormulaFailure("Unexpected", { token: word?.text ?? "" }, word?.at ?? source.length);
            expect("close");
            return word.text;
        };
        const factor = () => {
            const token = take();
            if (!token)
                throw new FormulaFailure("Unexpected", { token: "" }, source.length);
            if (token.kind === "number")
                return { type: "constant", value: token.value };
            if (token.kind === "dice") {
                if (!dice)
                    throw new FormulaFailure("DiceNotAllowed", { token: token.text }, token.at);
                return { type: "dice", number: token.number, faces: token.faces, ...(token.reroll ? { reroll: token.reroll } : {}) };
            }
            if (token.kind === "open") {
                const inner = expression();
                expect("close");
                // A worked-out number of dice: "(level / 2)d6".
                const counted = peek();
                if ((counted?.kind !== "dice") || !/^d/i.test(counted.text))
                    return inner;
                // A rolled number of dice is no count the evaluator can work out.
                if (JSON.stringify(inner).includes('"dice"'))
                    throw new FormulaFailure("Unexpected", { token: counted.text }, counted.at);
                return { ...factor(), number: inner };
            }
            if (token.kind !== "word")
                throw new FormulaFailure("Unexpected", { token: token.text }, token.at);
            switch (token.text) {
                case "prof": return { type: "proficiency-bonus" };
                case "spellmod": return { type: "spellcasting-modifier" };
                case "level": return peek()?.kind === "open" ? { type: "class-level", class: wordArgument() } : { type: "character-level" };
                case "score":
                case "mod": {
                    const ability = wordArgument();
                    if (abilities && !abilities.includes(ability)) {
                        throw new FormulaFailure("UnknownAbility", { ability, abilities: abilities.join(", ") }, token.at);
                    }
                    return { type: token.text === "mod" ? "ability-modifier" : "ability-score", ability };
                }
                case "party": return { type: "party-size" };
                case "size": return { type: "creature-size" };
                // The stage its Item has grown to.
                case "stage": return { type: "item-stage" };
                // How many others stand within so many feet of it: "enemies(10)", "min(allies(5), 3)".
                case "enemies":
                case "allies":
                case "creatures": {
                    expect("open");
                    const feet = expect("number");
                    expect("close");
                    if (!feet.value)
                        throw new FormulaFailure("Unexpected", { token: feet.text }, feet.at);
                    return { type: "creature-count", ...((token.text === "creatures") ? {} : { side: token.text }), within: feet.value };
                }
                case "resource": return { type: "resource-current", resource: wordArgument() };
                case "resourcemax": return { type: "resource-max", resource: wordArgument() };
                case "floor":
                case "ceil": {
                    expect("open");
                    const inner = expression();
                    expect("close");
                    // "ceil(a / b)" rounds the division up; "floor(...)" and "ceil(...)" of anything else wrap it.
                    if ((inner.type === "divide") && (inner.round === "floor"))
                        return { ...inner, round: token.text };
                    return { type: token.text, value: inner };
                }
                case "min":
                case "max": {
                    expect("open");
                    const terms = [expression()];
                    while (peek()?.kind === "comma") {
                        take();
                        terms.push(expression());
                    }
                    expect("close");
                    return { type: token.text, terms };
                }
                // The row with the highest number at or below its first part: "table(level(monk), 1: 1d6, 5: 1d8, else: 1)".
                case "table": {
                    expect("open");
                    const key = expression();
                    const rows = {};
                    let otherwise;
                    do {
                        expect("comma");
                        const at = take();
                        if ((at?.kind !== "number") && (at?.text !== "else"))
                            throw new FormulaFailure("Unexpected", { token: at?.text ?? "" }, at?.at ?? source.length);
                        expect("colon");
                        const row = expression();
                        const value = (row.type === "constant") ? row.value : row;
                        if (at.kind === "number")
                            rows[String(at.value)] = value;
                        else
                            otherwise = value;
                    } while (peek()?.kind === "comma");
                    expect("close");
                    if (!Object.keys(rows).length)
                        throw new FormulaFailure("Unexpected", { token: "else" }, token.at);
                    return { type: "table", key, rows, ...(otherwise === undefined ? {} : { default: otherwise }) };
                }
                default:
                    // A named value the caller supplies (a converter's class scale table, for one).
                    if (Object.hasOwn(variables, token.text))
                        return structuredClone(variables[token.text]);
                    if (token.text === "damage")
                        return { type: "context", path: EVENT_DAMAGE };
                    throw new FormulaFailure("UnknownWord", { word: token.text }, token.at);
            }
        };
        const unary = () => {
            if ((peek()?.kind === "op") && (peek().text === "-") && (tokens[position + 1]?.kind === "number")) {
                take();
                return { type: "constant", value: -Number(take().value) };
            }
            return factor();
        };
        const term = () => {
            let left = unary();
            while ((peek()?.kind === "op") && ["*", "/"].includes(peek().text)) {
                const op = take().text;
                const right = unary();
                if (op === "*")
                    left = (left.type === "multiply") ? { ...left, terms: [...left.terms, right] }
                        : { type: "multiply", terms: [left, right] };
                else
                    left = { type: "divide", numerator: left, denominator: right, round: "floor" };
            }
            return left;
        };
        const expression = () => {
            let left = term();
            while ((peek()?.kind === "op") && ["+", "-"].includes(peek().text)) {
                const op = take().text;
                const right = term();
                if (op === "+")
                    left = (left.type === "add") ? { ...left, terms: [...left.terms, right] } : { type: "add", terms: [left, right] };
                else
                    left = (left.type === "subtract") ? { ...left, terms: [...left.terms, right] }
                        : { type: "subtract", terms: [left, right] };
            }
            return left;
        };
        const result = expression();
        if (position < tokens.length) {
            const extra = tokens[position];
            throw new FormulaFailure(extra.kind === "close" ? "Unbalanced" : "Unexpected", { token: extra.text }, extra.at);
        }
        return { ok: true, expression: result };
    }
    catch (error) {
        if (error instanceof FormulaFailure)
            return { ok: false, key: error.key, data: error.data, at: error.at };
        throw error;
    }
}
// A dice term's reroll as text, as rolls.mjs rolls it: "r1", or "r<=2".
const rerollText = (reroll) => (Number(reroll) >= 1 ? (Number(reroll) === 1 ? "r1" : `r<=${Number(reroll)}`) : "");
/** The builder text of a ValueExpression, or null when it is outside the grammar (shown read-only, edited as JSON). */
export function formatFormula(expression, { variables = {} } = {}) {
    fieldWords = variables;
    try {
        return format(expression, 0);
    }
    catch {
        return null;
    }
    finally {
        fieldWords = {};
    }
}
/** A pool's id as the evaluator reads it (value-expressions.mjs evaluateResource). */
const resourceId = (e) => e.resource ?? e.resourceId ?? e.id;
function format(expression, parent) {
    if (typeof expression === "number")
        return String(expression);
    if (!expression || (typeof expression !== "object"))
        throw new Error("not a formula");
    const e = expression;
    const wrap = (text, precedence) => (precedence < parent ? `(${text})` : text);
    // A subtraction may be stored as its two sides.
    const terms = (Array.isArray(e.terms) ? e.terms : ((e.type === "subtract") && (e.right != null)) ? [e.left ?? 0, e.right] : []);
    switch (e.type) {
        case "constant": return String(e.value);
        case "dice": {
            const count = e.number ?? e.count ?? 1;
            const faces = e.faces ?? e.sides;
            if (typeof faces === "object")
                throw new Error("not a formula");
            const dice = `${(typeof count === "object") ? `(${format(count, 0)})` : count}d${faces}${rerollText(e.reroll)}`;
            if (e.bonus && (typeof e.bonus === "object"))
                return wrap(`${dice} + ${format(e.bonus, 2)}`, 1);
            return Number(e.bonus) ? wrap(`${dice} ${Number(e.bonus) < 0 ? "-" : "+"} ${Math.abs(Number(e.bonus))}`, 1) : dice;
        }
        case "proficiency-bonus": return "prof";
        case "spellcasting-modifier":
            if (e.class || e.ability)
                throw new Error("not a formula");
            return "spellmod";
        case "character-level": return "level";
        case "context":
            for (const [word, value] of Object.entries(fieldWords))
                if (value.path === e.path)
                    return word;
            if (e.path !== EVENT_DAMAGE)
                throw new Error("not a formula");
            return "damage";
        case "class-level": return `level(${e.class})`;
        case "ability-modifier": return `mod(${e.ability})`;
        case "ability-score": return `score(${e.ability})`;
        case "resource-current": return `resource(${resourceId(e)})`;
        case "party-size": return "party";
        case "creature-size": return "size";
        case "item-stage": return "stage";
        case "creature-count":
            if (!e.within || e.creatureType || e.status || e.around)
                throw new Error("not a formula");
            return `${e.side ?? "creatures"}(${e.within})`;
        case "resource-max": return `resourcemax(${resourceId(e)})`;
        case "add":
            if (terms.length < 2)
                throw new Error("not a formula");
            return wrap(terms.map((term, index) => format(term, index ? 2 : 1)).join(" + "), 1);
        case "subtract":
            if (terms.length < 2)
                throw new Error("not a formula");
            return wrap(terms.map((term, index) => format(term, index ? 2 : 1)).join(" - "), 1);
        case "multiply":
            if (terms.length < 2)
                throw new Error("not a formula");
            return wrap(terms.map((term, index) => format(term, index ? 3 : 2)).join(" * "), 2);
        case "divide": {
            const text = `${format(e.numerator, 2)} / ${format(e.denominator, 3)}`;
            if (e.round === "ceil")
                return `ceil(${text})`;
            if (e.round !== "floor")
                throw new Error("not a formula");
            return wrap(text, 2);
        }
        case "floor":
        case "ceil": {
            const inner = format(e.value, 0);
            return `${e.type}(${inner})`;
        }
        case "min":
        case "max":
            if ((terms.length < 1) || e.onlyIncreased)
                throw new Error("not a formula");
            return `${e.type}(${terms.map(term => format(term, 0)).join(", ")})`;
        case "table": {
            const rows = Object.entries((e.rows ?? {}));
            const key = e.key;
            // A key bound as the Action is cast ("{{spell-slot}}") is no number to write.
            if (!rows.length || rows.some(([at]) => !/^\d+(\.\d+)?$/.test(at)) || ((key?.type === "constant") && !Number.isFinite(key.value))) {
                throw new Error("not a formula");
            }
            return `table(${[format(key, 0), ...rows.map(([at, row]) => `${at}: ${format(row, 0)}`),
                ...(e.default == null ? [] : [`else: ${format(e.default, 0)}`])].join(", ")})`;
        }
        default: throw new Error("not a formula");
    }
}
