export type ActorRef = `actor:${string}`;
export type TokenRef = `token:${string}`;
export type ItemRef = `item:${string}`;
export type EffectRef = `effect:${string}`;
export type SceneRef = `scene:${string}`;
export type SceneLevelRef = `scene-level:${string}`;
export type CombatRef = `combat:${string}`;
export type CombatantRef = `combatant:${string}`;
export type UserRef = `user:${string}`;
export type UuidRef = `uuid:${string}`;

export type EntityRef =
  | ActorRef
  | TokenRef
  | ItemRef
  | EffectRef
  | SceneRef
  | SceneLevelRef
  | CombatRef
  | CombatantRef
  | UserRef
  | UuidRef;

export interface EntityReference {
  readonly ref: EntityRef | null;
  readonly id: string | null;
  readonly uuid?: string | null;
  readonly actorId?: string | null;
  readonly tokenId?: string | null;
  readonly name?: string | null;
  readonly type?: string | null;
  readonly disposition?: string | null;
  readonly tags: readonly string[];
}

export type GridTopology = "square" | "hex";
export interface SquareGridField {
  readonly x: number;
  readonly y: number;
}

export interface HexGridField {
  readonly q: number;
  readonly r: number;
}

export type GridField = SquareGridField | HexGridField;

export interface GridVertex {
  readonly id: string;
  readonly topology: GridTopology;
  readonly x?: number;
  readonly y?: number;
  readonly incidentFields: readonly GridField[];
  readonly occupiedIncidentFields?: readonly GridField[];
  readonly external?: boolean;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface TokenFootprintDefinition {
  readonly size: string;
  readonly topology: GridTopology;
  readonly offsets: readonly GridField[];
  readonly fieldCount: number;
  readonly creaturesPerField: number;
  readonly minimumFields: number;
  readonly metadata: Readonly<Record<string, unknown>>;
}

export interface TokenGridFootprint {
  readonly type: "TokenGridFootprint";
  readonly topology: GridTopology;
  readonly size: string;
  readonly effectiveSize: string;
  readonly anchor: GridField;
  readonly definition: TokenFootprintDefinition;
  readonly fields: readonly GridField[];
  readonly fieldKeys: readonly string[];
  readonly boundaryFields: readonly GridField[];
  readonly boundaryEdges: readonly Readonly<Record<string, unknown>>[];
  readonly boundaryVertices: readonly GridVertex[];
  readonly internalVertices: readonly GridVertex[];
  readonly metadata: Readonly<Record<string, unknown>>;
}

export interface PersistenceOperationResult {
  readonly ok: boolean;
  readonly code: string;
  readonly reason?: string | null;
  readonly actorRef?: ActorRef | string | null;
  readonly documentRef?: EntityRef | string | null;
  readonly embeddedName?: string | null;
  readonly updates?: Readonly<Record<string, unknown>>;
  readonly documents?: readonly Readonly<Record<string, unknown>>[];
  readonly result?: unknown;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface ActorUpdatePersistenceOperation {
  readonly actor?: unknown;
  readonly actorRef?: ActorRef | string | null;
  readonly updates: Readonly<Record<string, unknown>>;
  readonly operation?: Readonly<Record<string, unknown>>;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface EmbeddedDocumentCreatePersistenceOperation {
  readonly parent?: unknown;
  readonly actor?: unknown;
  readonly actorRef?: ActorRef | string | null;
  readonly embeddedName: string;
  readonly documents: readonly Readonly<Record<string, unknown>>[];
  readonly operation?: Readonly<Record<string, unknown>>;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface DocumentUpdatePersistenceOperation {
  readonly document?: unknown;
  readonly documentRef?: EntityRef | string | null;
  readonly updates: Readonly<Record<string, unknown>>;
  readonly operation?: Readonly<Record<string, unknown>>;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface DocumentDeletePersistenceOperation {
  readonly document?: unknown;
  readonly documentRef?: EntityRef | string | null;
  readonly operation?: Readonly<Record<string, unknown>>;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface ToggleStatusEffectPersistenceOperation {
  readonly actor?: unknown;
  readonly actorRef?: ActorRef | string | null;
  readonly statusId: string;
  readonly active?: boolean;
  readonly operation?: Readonly<Record<string, unknown>>;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface DocumentPersistencePort {
  readonly id: string;
  readonly type: string;
  readonly label: string;
  updateActor(operation: ActorUpdatePersistenceOperation): Promise<PersistenceOperationResult> | PersistenceOperationResult;
  createEmbeddedDocuments(operation: EmbeddedDocumentCreatePersistenceOperation): Promise<PersistenceOperationResult> | PersistenceOperationResult;
  updateDocument(operation: DocumentUpdatePersistenceOperation): Promise<PersistenceOperationResult> | PersistenceOperationResult;
  deleteDocument(operation: DocumentDeletePersistenceOperation): Promise<PersistenceOperationResult> | PersistenceOperationResult;
  toggleStatusEffect?(operation: ToggleStatusEffectPersistenceOperation): Promise<PersistenceOperationResult> | PersistenceOperationResult;
}

export interface ActionReference {
  readonly id: string | null;
  readonly ref?: EntityRef | null;
  readonly uuid: string | null;
  readonly type: string;
  readonly name: string | null;
  readonly slug?: string | null;
  /** The used Item's `flags.wildpath.source.identifier` (a hit Trigger's `event.data.action.identifier`). */
  readonly identifier?: string | null;
  readonly tags: readonly string[];
  readonly cost?: unknown;
  readonly activationCost?: ActivationCost | null;
  readonly metadata: Readonly<Record<string, unknown>>;
}

export interface ActionDefinition {
  readonly schemaVersion: number;
  readonly id: string | null;
  readonly slug: string | null;
  readonly label: string | null;
  readonly category: string;
  readonly tags: readonly string[];
  readonly source: Readonly<Record<string, unknown>> | null;
  readonly origin: ActionOriginDefinition;
  readonly activation: Readonly<Record<string, unknown>> | null;
  readonly costs: ActionCostDefinition;
  readonly range: RangeDefinition | null;
  readonly targeting: TargetingDefinition | null;
  readonly area: AreaDefinition | null;
  readonly attack: AttackDefinition | null;
  readonly save: SaveDefinition | null;
  readonly check: CheckDefinition | null;
  readonly damage: readonly DamageDefinition[];
  /** Damage it deals its own source once its damage is rolled (action-resolution.md: Overchannel's backlash). */
  readonly sourceDamage?: readonly DamageDefinition[];
  readonly healing: readonly HealingDefinition[];
  readonly effects: readonly EffectApplicationDefinition[];
  readonly duration: DurationDefinition | null;
  readonly configuration: readonly Readonly<Record<string, unknown>>[];
  readonly ruleElements: readonly RuleElementDefinition[];
  readonly policies: Readonly<Record<string, unknown>>;
  readonly metadata: Readonly<Record<string, unknown>>;
  /** A reaction's target, picked as it is used (reactions.md). */
  readonly targetChoice?: ReactionTargetChoice | null;
  /** Other Actions of its creature it uses once it completes, paying nothing (action-definitions.md, `usedDefinition`). */
  readonly uses?: readonly ActionUse[];
}

export interface ActionUse {
  /** A definition or Item id, `common:<id>`, or `{{<choice id>}}` naming a `weapons` choice with `each: "attack"`. */
  readonly action: string;
  /** "same": the using Action's completed targets (the default); "pick": one creature in the used Action's reach or range, not an ally. */
  readonly target?: "same" | "pick";
  /** "missed": a reaction's use, only once the attack it answers missed the creature its event names (Glorious Defense). */
  readonly when?: "missed";
  readonly with?: {
    /** "spellcasting" or an ability id. */
    readonly attack?: {readonly ability: string};
    /** Appended, provenance "additional"; a part without a type takes the used Action's first part's. */
    readonly damage?: readonly Readonly<Record<string, unknown>>[];
    /** Appended as the used Action's own. */
    readonly effects?: readonly Readonly<Record<string, unknown>>[];
    /** Prepended: its user answers them as the used Action runs. */
    readonly configuration?: readonly Readonly<Record<string, unknown>>[];
  };
}

export interface ReactionTargetChoice {
  readonly from: "self" | "trigger-source" | "trigger-target" | "creatures";
  /** Feet from the reacting creature, a positive number: required for "creatures". */
  readonly range?: number;
  /** Whether "creatures" offers the reacting creature too. */
  readonly includeSelf?: boolean;
  /** Whether "creatures" leaves out a creature on the reacting creature's side (a used Action's "pick"). */
  readonly notAllied?: boolean;
}

export type ActionChoiceType =
  | "select-one"
  | "select-many"
  | "boolean"
  | "number"
  | "resource"
  | "damage-type"
  | "option";

export interface ActionChoiceSelection {
  readonly id: string;
  readonly type: ActionChoiceType;
  readonly value: unknown;
  readonly values?: readonly unknown[] | null;
  readonly optionId?: string | null;
  readonly label: string | null;
  readonly source: unknown;
  readonly metadata: Readonly<Record<string, unknown>>;
}

export interface ResolvedActionConfiguration {
  readonly id: string;
  readonly actionDefinitionId: string | null;
  readonly schemaVersion: number;
  readonly baseDefinition: ActionDefinition;
  readonly effectiveDefinition: ActionDefinition;
  readonly choices: readonly ActionChoiceSelection[];
  readonly selectedPayments: readonly PaymentOption[];
  readonly selectedPaymentPlan: PaymentOption | null;
  readonly selectedPaymentOptionId: string | null;
  readonly castingLevel: number | null;
  readonly optionSelections: readonly ActionChoiceSelection[];
  readonly selectedDamageTypes: Readonly<Record<string, string>>;
  readonly effectiveActionModes: readonly unknown[];
  readonly appliedConfigurationSources: readonly unknown[];
  readonly payment: {
    readonly discovery: PaymentDiscovery;
    readonly selectedPaymentOptionId: string | null;
    readonly selectedPaymentPlan: PaymentOption | null;
  };
  readonly trace: readonly unknown[];
  readonly metadata: Readonly<Record<string, unknown>>;
}

export type ResolutionStateStatus =
  | "created"
  | "running"
  | "awaiting-configuration"
  | "awaiting-targets"
  | "awaiting-roll"
  | "awaiting-choice"
  | "paused"
  | "ready-to-commit"
  | "committing"
  | "completed"
  | "failed"
  | "cancelled";

export type ResolutionStageStatus =
  | "pending"
  | "running"
  | "waiting"
  | "completed"
  | "skipped"
  | "failed"
  | "cancelled";

export type ResolutionStageResultType =
  | "continue"
  | "wait"
  | "fail"
  | "complete";

export type ResolutionRequestType =
  | "action-configuration"
  | "target-selection"
  | "target-refinement"
  | "roll"
  | "reaction-choice"
  | "choice"
  | (string & {});

export interface ResolutionRequest {
  readonly id: string;
  readonly resolutionId: string | null;
  readonly stageId: string | null;
  readonly type: ResolutionRequestType;
  readonly expectedResponseType: string | null;
  readonly validation: Readonly<Record<string, unknown>>;
  readonly chooser: unknown;
  readonly authority: unknown;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly metadata: Readonly<Record<string, unknown>>;
}

export interface ResolutionResponse {
  readonly requestId: string | null;
  readonly resolutionId: string | null;
  readonly type: ResolutionRequestType | null;
  readonly value: unknown;
  readonly metadata: Readonly<Record<string, unknown>>;
}

export interface ResolutionRequestResponse {
  readonly request: ResolutionRequest;
  readonly response: ResolutionResponse;
}

export interface PromptControlViewModel {
  readonly id: string;
  readonly choiceId?: string;
  readonly type: string;
  readonly choiceType?: string;
  readonly label: string;
  readonly description?: string | null;
  readonly required?: boolean;
  readonly min?: unknown;
  readonly max?: unknown;
  readonly defaultValue?: unknown;
  readonly options: readonly Readonly<Record<string, unknown>>[];
  readonly source?: unknown;
  readonly payment?: unknown;
  readonly stateFingerprint?: string | null;
  readonly metadata: Readonly<Record<string, unknown>>;
}

export interface PromptViewModel {
  readonly schemaVersion: number;
  readonly id: string;
  readonly resolutionId: string | null;
  readonly requestId: string | null;
  readonly requestType: ResolutionRequestType;
  readonly expectedResponseType: string | null;
  readonly title: string;
  readonly required: boolean;
  readonly chooser: unknown;
  readonly authority: unknown;
  readonly controls: readonly PromptControlViewModel[];
  readonly payload: Readonly<Record<string, unknown>>;
  readonly metadata: Readonly<Record<string, unknown>>;
}

export interface ResolutionTraceEntry {
  readonly id: string;
  readonly stageId: string | null;
  readonly status: ResolutionStageStatus;
  readonly result: ResolutionStageResultType;
  readonly code: string;
  readonly reason: string | null;
  readonly requestIds: readonly string[];
  readonly data: Readonly<Record<string, unknown>>;
}

export interface ResolutionAncestryEntry {
  readonly id: string;
  readonly parentId: string | null;
  readonly relationship: string | null;
  readonly sourceEvent: unknown;
  readonly depth: number;
}

export interface ResolutionState {
  readonly schemaVersion: number;
  readonly id: string;
  readonly parentId: string | null;
  readonly relationship: string | null;
  readonly sourceEvent: unknown;
  readonly depth: number;
  readonly maxDepth: number;
  readonly ancestry: readonly ResolutionAncestryEntry[];
  readonly triggerIdentities: readonly string[];
  readonly actionDefinition: ActionDefinition | Readonly<Record<string, unknown>> | null;
  readonly source: unknown;
  readonly origin: unknown;
  readonly actionContext: ActionContext | Readonly<Record<string, unknown>> | null;
  readonly configuration: ResolvedActionConfiguration | Readonly<Record<string, unknown>> | null;
  readonly targets: readonly unknown[];
  readonly targetSet: unknown;
  readonly targetRefinement: unknown;
  readonly rollRequests: readonly ResolutionRequest[];
  readonly rollResults: readonly (RollResult | Readonly<Record<string, unknown>>)[];
  readonly outcomes: Readonly<Record<string, unknown>>;
  readonly results: Readonly<Record<string, unknown>>;
  readonly pendingRequests: readonly ResolutionRequest[];
  readonly requestResponses: Readonly<Record<string, ResolutionRequestResponse>>;
  readonly responses: readonly ResolutionResponse[];
  readonly mutationPlans: readonly MutationPlan[];
  readonly events: readonly AutomationEvent[];
  readonly currentStageId: string | null;
  readonly completedStageIds: readonly string[];
  readonly stageStatuses: Readonly<Record<string, ResolutionStageStatus | string>>;
  readonly status: ResolutionStateStatus;
  readonly trace: readonly ResolutionTraceEntry[];
  readonly validation: readonly unknown[];
  readonly errors: readonly unknown[];
  readonly warnings: readonly unknown[];
  readonly input: Readonly<Record<string, unknown>>;
  readonly metadata: Readonly<Record<string, unknown>>;
}

export interface ResolutionStageResult {
  readonly type: ResolutionStageResultType;
  readonly state?: ResolutionState | null;
  readonly status?: ResolutionStateStatus | null;
  readonly code?: string;
  readonly reason?: string | null;
  readonly requests?: readonly ResolutionRequest[];
  readonly errors?: readonly unknown[];
  readonly data?: Readonly<Record<string, unknown>>;
  readonly trace?: readonly ResolutionTraceEntry[];
  readonly nextStageId?: string | null;
}

export interface ResolutionPipelineStage {
  readonly id: string;
  readonly canRun?: ((state: ResolutionState, services?: unknown) => boolean | {readonly ok?: boolean; readonly value?: boolean; readonly run?: boolean; readonly reason?: string | null}) | null;
  readonly run: (state: ResolutionState, services?: unknown) => ResolutionStageResult | ResolutionState | ResolverFailure;
  readonly metadata: Readonly<Record<string, unknown>>;
}

export type RollRequestId = string;

export type SemanticRollType =
  | "attack"
  | "saving-throw"
  | "ability-check"
  | "skill-check"
  | "damage"
  | "healing"
  | "initiative"
  | "concentration"
  | "death-save"
  | "custom"
  | (string & {});

export type RollMode = "normal" | "advantage" | "disadvantage";

export type RollProvenanceType =
  | "foundry-digital"
  | "manual"
  | "physical"
  | "fake"
  | "imported"
  | "unknown"
  | (string & {});

export interface RollModifier {
  readonly id: string;
  readonly value: number;
  readonly label: string | null;
  readonly source: unknown;
  readonly metadata: Readonly<Record<string, unknown>>;
}

export interface RollProvenance {
  readonly type: RollProvenanceType;
  readonly providerId: string | null;
  readonly method: string | null;
  readonly userRef: EntityRef | string | null;
  readonly authority: unknown;
  readonly source: unknown;
  readonly metadata: Readonly<Record<string, unknown>>;
}

export interface RollDieResult {
  readonly index: number;
  readonly result: number | null;
  readonly active: boolean;
  readonly discarded: boolean;
  readonly rerolled: boolean;
  readonly exploded: boolean;
  readonly critical: boolean;
  readonly fumble: boolean;
  readonly metadata: Readonly<Record<string, unknown>>;
}

export interface RollDieResultGroup {
  readonly id: string;
  readonly number: number;
  readonly faces: number;
  readonly modifiers: readonly string[];
  readonly purpose: string | null;
  readonly results: readonly RollDieResult[];
  readonly source: unknown;
  readonly metadata: Readonly<Record<string, unknown>>;
}

export interface RollProviderReference {
  readonly id: string | null;
  readonly type: RollProvenanceType;
  readonly label: string | null;
}

export interface RollResult {
  readonly schemaVersion: number;
  readonly requestId: RollRequestId;
  readonly resolutionId: string | null;
  readonly type: SemanticRollType;
  readonly total: number;
  readonly natural: number | null;
  readonly dice: readonly RollDieResultGroup[];
  readonly formula: string | null;
  readonly terms: readonly unknown[];
  readonly modifiers: readonly RollModifier[];
  readonly rollMode: RollMode;
  readonly provider: RollProviderReference;
  readonly provenance: RollProvenance;
  readonly validation: {
    readonly ok: boolean;
    readonly code: string;
    readonly reason: string | null;
  };
  readonly raw: unknown;
  readonly metadata: Readonly<Record<string, unknown>>;
}

export interface ActionOriginDefinition {
  readonly type: string;
  readonly ref?: EntityRef | string | null;
  readonly predicate?: Predicate | null;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface ActionCostDefinition {
  readonly allOf?: readonly ActionCostRequirement[];
  readonly anyOf?: readonly (readonly ActionCostRequirement[])[];
}

export interface ActionCostRequirement {
  readonly type?: "actionEconomy" | "resource" | string;
  readonly capability: string | null;
  readonly amount: number;
  readonly unit?: string | null;
  readonly predicate?: Predicate | null;
  readonly source?: unknown;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface RangeDefinition {
  readonly type: string;
  readonly distance?: DistanceDefinition | null;
  readonly normal?: DistanceDefinition | null;
  readonly long?: DistanceDefinition | null;
  readonly unit?: string | null;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface DistanceDefinition {
  readonly type?: string;
  readonly value?: number;
  readonly unit?: string;
}

export interface TargetingDefinition {
  readonly type: string;
  readonly required: boolean;
  readonly count?: ValueExpression | null;
  readonly targetPolicy?: string | null;
  readonly predicate?: Predicate | null;
  readonly eligibilityPolicy: Readonly<Record<string, unknown>>;
  readonly refinementPolicy: Readonly<Record<string, unknown>>;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface AreaDefinition {
  readonly shape: string | null;
  readonly size?: DistanceDefinition | null;
  readonly width?: DistanceDefinition | null;
  readonly placement?: Readonly<Record<string, unknown>> | null;
  readonly persistence?: Readonly<Record<string, unknown>> | null;
  readonly targetPolicy?: Readonly<Record<string, unknown>> | null;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface AttackDefinition {
  readonly type?: string;
  readonly statistic?: string;
  readonly statisticSource?: string;
  readonly ability?: string;
  readonly proficiency?: string;
  readonly rangeMode?: string;
  readonly defenseKey?: string;
  readonly selectors?: readonly string[];
  readonly policy?: Readonly<Record<string, unknown>>;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface SaveDefinition {
  readonly ability?: string;
  readonly saveKey?: string;
  readonly dc: SaveDCDefinition | number;
  readonly dcKey?: string;
  readonly policy?: Readonly<Record<string, unknown>>;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface SaveDCDefinition {
  readonly value?: number;
  readonly dc?: number;
  readonly valueExpression?: ValueExpression;
  readonly expression?: ValueExpression;
  readonly ability?: string;
  readonly source?: unknown;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export type CheckDefinition = Readonly<Record<string, unknown>>;

export interface DamageDefinition {
  readonly id: string;
  readonly expression: ValueExpression | null;
  readonly damageType: string;
  readonly provenance: string;
  readonly scalingCategory: string;
  readonly weaponSizeScalable: boolean;
  readonly outcomePolicy: Readonly<Record<string, unknown>>;
  readonly saveOutcomePolicy?: Readonly<Record<string, unknown>> | string | null;
  readonly predicate?: Predicate | null;
  readonly targetPolicy: string;
  readonly scaling?: Readonly<Record<string, unknown>>;
  readonly source?: unknown;
  readonly tags: readonly string[];
  readonly metadata: Readonly<Record<string, unknown>>;
  /** It ignores its target's Resistance, or Immunity, to its type (Overchannel's backlash). */
  readonly ignoreResistance?: boolean;
  readonly ignoreImmunity?: boolean;
  /** Its type is the first damage type of the event its reaction answers, `damageType` without one (Deflect Attacks' Redirect). */
  readonly damageTypeFrom?: "event";
  /** What a creature its attack missed takes of it, rounded down (Acid Arrow's splash: "half"); absent, nothing. */
  readonly missOutcomePolicy?: "half" | "none" | "full" | number;
  /** Each of its dice showing `on` rolls one more, up to `max` extra dice in all (Sorcerous Burst's 8s, up to its spellcasting modifier). */
  readonly explode?: {readonly on: number; readonly max: ValueExpression | number};
}

export interface HealingDefinition {
  readonly id: string;
  readonly expression: ValueExpression | null;
  readonly healingType: string;
  /** Its total is divided among the creatures it heals as its user chooses (Mass Heal); absent, each gets all of it. */
  readonly divided?: boolean;
  /** Beside `divided`: at most this for each creature, read on it as it is now (Preserve Life's half Hit Point maximum). */
  readonly cap?: ValueExpression;
  readonly targetPolicy: string;
  readonly predicate?: Predicate | null;
  readonly scaling?: Readonly<Record<string, unknown>>;
  readonly source?: unknown;
  readonly tags: readonly string[];
  readonly metadata: Readonly<Record<string, unknown>>;
}

export interface EffectApplicationDefinition {
  readonly id: string;
  readonly type: string;
  readonly ref?: EntityRef | string | null;
  readonly conditionId?: string | null;
  readonly levels?: number;
  readonly application?: Readonly<Record<string, unknown>>;
  readonly duration?: DurationDefinition | null;
  readonly concentration?: unknown;
  readonly saveOutcomePolicy?: Readonly<Record<string, unknown>> | string | null;
  readonly predicate?: Predicate | null;
  readonly source?: unknown;
  readonly origin?: unknown;
  readonly metadata: Readonly<Record<string, unknown>>;
}

export type DurationDefinition = Readonly<Record<string, unknown>>;

export interface PredicateEquals {
  readonly path: string;
  readonly value: unknown;
}

export interface PredicateOneOf {
  readonly path: string;
  readonly values: readonly unknown[];
}

export interface PredicateClause {
  readonly tagsAny?: readonly string[];
  readonly tagsAll?: readonly string[];
  readonly notTagsAny?: readonly string[];
  readonly hasCondition?: string;
  readonly missingCondition?: string;
  readonly equals?: PredicateEquals;
  readonly oneOf?: PredicateOneOf;
}

export interface PredicateAll {
  readonly all: readonly Predicate[];
}

export interface PredicateAny {
  readonly any: readonly Predicate[];
}

export interface PredicateNot {
  readonly not: Predicate;
}

export type Predicate = PredicateClause | PredicateAll | PredicateAny | PredicateNot;

export type ValueExpression =
  | number
  | ConstantValueExpression
  | ContextValueExpression
  | AbilityValueExpression
  | ProficiencyBonusValueExpression
  | CharacterLevelValueExpression
  | ClassLevelValueExpression
  | SpellcastingModifierValueExpression
  | ResourceValueExpression
  | ArithmeticValueExpression
  | UnaryValueExpression
  | DiceValueExpression;

export interface ConstantValueExpression {
  readonly type: "constant";
  readonly value: number;
}

export interface ContextValueExpression {
  readonly type: "context";
  readonly path: string;
}

export interface AbilityValueExpression {
  readonly type: "ability-score" | "abilityScore" | "ability-modifier" | "abilityModifier";
  readonly ability: string;
}

export interface ProficiencyBonusValueExpression {
  readonly type: "proficiency-bonus" | "proficiencyBonus";
}

export interface CharacterLevelValueExpression {
  readonly type: "character-level" | "characterLevel";
}

export interface ClassLevelValueExpression {
  readonly type: "class-level" | "classLevel";
  readonly class?: string;
  readonly classId?: string;
  readonly key?: string;
  readonly slug?: string;
  readonly name?: string;
}

export interface SpellcastingModifierValueExpression {
  readonly type: "spellcasting-modifier" | "spellcastingModifier";
  readonly ability?: string;
}

export interface ResourceValueExpression {
  readonly type: "resource-current" | "resourceCurrent" | "resource-max" | "resourceMax";
  readonly resource?: string;
  readonly resourceId?: string;
  readonly id?: string;
  readonly key?: string;
}

export interface ArithmeticValueExpression {
  readonly type: "add" | "subtract" | "multiply" | "divide" | "min" | "max";
  readonly terms?: readonly ValueExpression[];
  readonly left?: ValueExpression;
  readonly right?: ValueExpression;
  readonly numerator?: ValueExpression;
  readonly denominator?: ValueExpression;
  readonly value?: ValueExpression;
  readonly minus?: ValueExpression;
  readonly round?: "floor" | "ceil" | "round";
}

export interface UnaryValueExpression {
  readonly type: "floor" | "ceil";
  readonly value: ValueExpression;
}

export interface DiceValueExpression {
  readonly type: "dice";
  readonly number?: number;
  readonly count?: number;
  readonly faces?: number;
  readonly sides?: number;
  readonly bonus?: ValueExpression;
  readonly total?: number;
  readonly rolled?: number;
  readonly roll?: number;
  readonly formula?: string;
  readonly evaluation?: "average";
  readonly mode?: "average";
}

export type RuleElementType =
  | "Modifier"
  | "GrantResource"
  | "GrantActionEconomyResource"
  | "GrantResistance"
  | "GrantImmunity"
  | "GrantMovement"
  | "GrantSense"
  | "GrantLanguage"
  | "Trigger"
  | (string & {});

export interface RuleElementDefinition {
  readonly schemaVersion?: number;
  readonly id?: string;
  readonly slug?: string;
  readonly type?: RuleElementType;
  readonly key?: RuleElementType | string;
  readonly rule?: RuleElementType | string;
  readonly label?: string | null;
  readonly name?: string | null;
  readonly data?: Readonly<Record<string, unknown>>;
  readonly predicate?: Predicate | null;
  readonly priority?: number;
  readonly order?: number;
  readonly source?: unknown;
  readonly metadata?: Readonly<Record<string, unknown>>;
  readonly enabled?: boolean;
  readonly suppressed?: boolean;
}

export interface TriggerDefinition {
  readonly id: string;
  readonly kind: string;
  readonly event: Readonly<Record<string, unknown>>;
  readonly predicate: Predicate | null;
  readonly priority: number;
  readonly once: boolean;
  readonly enabled: boolean;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly owner: EntityReference | null;
  readonly reaction: Readonly<Record<string, unknown>> | null;
  readonly metadata: Readonly<Record<string, unknown>>;
}

export interface ActivationRequirement {
  readonly capability: string;
  readonly amount: number;
  readonly unit?: string | null;
}

export interface ActivationCost {
  readonly allOf?: readonly ActivationRequirement[];
  readonly anyOf?: readonly (readonly ActivationRequirement[])[];
  readonly requirements?: readonly ActivationRequirement[];
}

export interface PaymentPlanResource {
  readonly resourceId: string;
  readonly amount: number;
  readonly capability: string;
  readonly unit?: string | null;
  readonly mode: "direct" | "alternative" | string;
  readonly alternativeFor?: string | null;
  readonly policy?: string | null;
  readonly source?: Readonly<Record<string, unknown>> | null;
}

export interface PaymentOption {
  readonly id: string;
  readonly resources: readonly PaymentPlanResource[];
  readonly trace: readonly unknown[];
}

export interface PaymentDiscovery {
  readonly status: "available" | "unavailable" | string;
  readonly code: string;
  readonly options: readonly PaymentOption[];
  readonly failures: readonly unknown[];
}

export interface MutationPlan {
  readonly ok?: boolean;
  readonly type?: string;
  readonly updates?: Readonly<Record<string, unknown>>;
  readonly payments?: readonly unknown[];
  readonly [key: string]: unknown;
}

export interface ResolverFailure<TCode extends string = string> {
  readonly ok: false;
  readonly code: TCode;
  readonly status?: string;
  readonly reason?: string | null;
  readonly errors?: readonly unknown[];
  readonly warnings?: readonly unknown[];
}

export interface ActionContext {
  readonly id: string | null;
  readonly action: ActionReference | null;
  readonly source: EntityReference;
  readonly actorId: string | null;
  readonly tokenId: string | null;
  readonly targets: readonly EntityReference[];
  readonly targetSet: unknown;
  readonly area: unknown;
  readonly resources: readonly unknown[];
  readonly rollMode: string;
  readonly rulesVersion: string | null;
  readonly policies: Readonly<Record<string, unknown>>;
  readonly events: readonly AutomationEvent[];
  readonly metadata: Readonly<Record<string, unknown>>;
}

export interface AutomationEventOptions {
  readonly id?: string | null;
  readonly type: string;
  readonly phase?: string;
  readonly actorId?: string | null;
  readonly tokenId?: string | null;
  readonly source?: EntityRef | Partial<EntityReference> | null;
  readonly targets?: readonly (EntityRef | Partial<EntityReference>)[];
  readonly tags?: readonly string[];
  readonly data?: Readonly<Record<string, unknown>>;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface AutomationEvent {
  readonly id: string | null;
  readonly type: string;
  readonly phase: string;
  readonly actorId: string | null;
  readonly tokenId: string | null;
  readonly source: EntityReference;
  readonly targets: readonly EntityReference[];
  readonly tags: readonly string[];
  readonly data: Readonly<Record<string, unknown>>;
  readonly metadata: Readonly<Record<string, unknown>>;
}
