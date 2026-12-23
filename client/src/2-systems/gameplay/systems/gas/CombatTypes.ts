/**
 * CombatTypes.ts
 *
 * Single source of truth for every data shape used by the GAS pipeline.
 * All interfaces here are JSON-serialisable so a GUI editor can read/write
 * them directly without any code changes.
 *
 * Intentionally zero runtime dependencies — import freely everywhere.
 */

// ── Primitive aliases ─────────────────────────────────────────────────────────

/** Globally unique item instance identifier. */
export type UUID = string;

// ── Lookup-key enumerations ───────────────────────────────────────────────────

/**
 * An ability's LOOK, as one optional block of data.
 *
 * WHY THIS EXISTS. Before it, `_spawnImpactVFX` produced one hard-coded orange
 * 0.12 m sphere with a red light for every ability in the game, and every
 * projectile was the same orange ball. That is not a cosmetic shortcoming — it
 * removes information the player needs. A fire hit, a frost hit and a void hit
 * looked identical, so the player could not tell what had happened to them
 * without reading a status bar, and the game's whole status vocabulary
 * (chilled, burning, shocked, marked) was invisible at the moment of impact,
 * which is the only moment the player is looking.
 *
 * The design rule is INVERTION BY DEFAULT: every field has a fallback derived
 * from `damageType`, so an ability with NO `visual` block at all is still a
 * visibly different colour from a fire ability. The block exists to override
 * that, not to opt into it — because an author who has to remember to style
 * their ability will not do it, and twenty-five unstyled abilities is exactly
 * the state we are fixing.
 */
export interface AbilityVisual {
  // ── Impact ────────────────────────────────────────────────────────────
  /**
   * Mesh used for the impact burst.
   *
   * ONLY SPHERE AND CYLINDER. `'cone'` is deliberately absent even though the
   * engine's `MeshType` union contains it: the renderer has no `case 'cone'`,
   * so it falls through to `default` and becomes a 2 m `BoxGeometry` — a cube
   * where a directional burst was authored. Offering it here would be offering a
   * value that silently produces the wrong object, which is worse than not
   * offering it.
   *
   * `sphere` reads as a blast and `cylinder` as a column.
   */
  impactMesh?: 'sphere' | 'cylinder';
  impactColor?: number;
  impactEmissive?: number;
  /** Radius in meters. Falls back to the delivery's own size, so a mortar is
   *  bigger than a spark without either being authored separately. */
  impactSize?: number;
  impactLifetime?: number;
  /** Point-light intensity. 0 suppresses the light entirely, which matters for
   *  a projectile that hits once a second — twenty-five flickering lights are
   *  a performance problem, not just a mood one. */
  impactLight?: number;

  // ── Cast telegraph ────────────────────────────────────────────────────
  /** True to emit a burst at the caster when the ability is used. */
  cast?: boolean;
  castMesh?: 'sphere' | 'cylinder';
  castColor?: number;
  /**
   * The cast burst's emissive, separate from `castColor`.
   *
   * A separate field rather than reusing the impact's, because a cast flash and
   * the explosion it produces are at their best lit very differently: a cast
   * wants a pale, blown-out core and an impact wants the saturated element
   * colour. Sharing one emissive forces a compromise where neither is right, and
   * the compromise is invisible per ability and very visible in a row of them.
   */
  castEmissive?: number;
  /** Radius in meters, usually a small fraction of the impact size — a cast
   *  flash that is as large as its own explosion hides the explosion. */
  castSize?: number;
  castLifetime?: number;

  // ── Projectile body ───────────────────────────────────────────────────
  projectileColor?: number;
  projectileEmissive?: number;
  /** Radius of the visible mesh, which is SEPARATE from the collision radius.
   *  A visible body larger than the hitbox looks like it missed; smaller looks
   *  like it cheated. */
  projectileVisualSize?: number;

  // ── Feel ──────────────────────────────────────────────────────────────
  /**
   * Camera shake on impact, 0-1.
   *
   * Scaled by the damage actually dealt, so the same ability shakes harder for
   * a bigger number rather than every hit feeling identical. A meteor at full
   * charge and the same meteor on a tap should not feel the same — that is the
   * entire point of charging it.
   */
  shake?: number;
}

/**
 * How an ability's damage looks, per damage type — the whole roster's visual
 * identity, derived rather than authored.
 *
 * A HACKY PLACEHOLDER PALETTE, and it is worth being explicit that it is one.
 * Every value here is a guess at what "Ice" should look like, and guesses like
 * that are what a designer should be overruling — the point of the table is
 * that a designer CAN, per ability, and that until they do nobody is looking
 * at an orange ball and calling it a feature.
 *
 * The table is `Record<DamageType, …>` and therefore TOTAL on purpose. A
 * partial table compiles under a looser type and then fails silently at runtime:
 * every consumer falls back to a colour nobody chose, so two different damage
 * types render identically and the missing entry is invisible until someone
 * notices two abilities that were supposed to look different and don't. Making
 * the compiler enforce completeness is the only cheap way to catch that.
 *
 * The one non-negotiable entry is `Physical`, which is grey-white on purpose: it
 * is the fallback for every non-elemental hit in the game, so it is deliberately
 * the least coloured thing in the table. Anything that should feel elemental
 * must name a type; defaulting physical to something orange would make the
 * entire table lie.
 */
export interface DamageTypeVisual {
  readonly color: number;
  readonly emissive: number;
  /** Base impact radius in meters, before the ability overrides it. */
  readonly size: number;
  /** Point-light intensity. The brightest values are on the explosive types. */
  readonly light: number;
  /** Mesh the impact burst uses. See {@link DamageTypeVisual}. */
  readonly mesh: 'sphere' | 'cylinder';
  /** Camera-shake multiplier for this element. */
  readonly shake: number;
}

export const DAMAGE_TYPE_VISUALS: Readonly<Record<DamageType, DamageTypeVisual>> = {
  // Grey-white, on purpose. See the interface doc.
  Physical:  { color: 0xd8d4cc, emissive: 0x8a857c, size: 0.35, light: 2.5,  mesh: 'sphere',   shake: 0.35 },
  Fire:      { color: 0xff5a1e, emissive: 0xff2a00, size: 0.55, light: 9,    mesh: 'sphere',   shake: 0.5 },
  Ice:       { color: 0x7fd8ff, emissive: 0x2a9ddb, size: 0.45, light: 5,    mesh: 'sphere',   shake: 0.3 },
  Lightning: { color: 0xfff2a8, emissive: 0xffdd44, size: 0.30, light: 12,   mesh: 'sphere',   shake: 0.45 },
  Poison:    { color: 0x9fd44a, emissive: 0x4d8f1e, size: 0.50, light: 3,    mesh: 'sphere',   shake: 0.2 },
  Arcane:    { color: 0xc08cff, emissive: 0x7a3ddb, size: 0.40, light: 6,    mesh: 'sphere',   shake: 0.3 },
  Holy:      { color: 0xffe9b0, emissive: 0xffc94d, size: 0.65, light: 10,   mesh: 'cylinder', shake: 0.4 },
  Shadow:    { color: 0x6b3f8f, emissive: 0x2a0f45, size: 0.50, light: 2,    mesh: 'sphere',   shake: 0.35 },
  /**
   * Explosion. Hot, wide and the highest shake in the table.
   *
   * NOT the same as Fire, and the difference is the whole reason it exists:
   * Fire is a sustained element you apply to something, Explosion is an event
   * that happens near you. Fire's green-leaning orange would make a grenade and
   * a flame-lance interchangeable, and the counterplay to those two is nothing
   * alike.
   */
  Explosion: { color: 0xffb347, emissive: 0xff4d00, size: 0.85, light: 16,   mesh: 'sphere',   shake: 0.85 },
  /**
   * Chaos. Nothing in the registry uses it yet, and it is here because it is a
   * member of the `DamageType` union and a palette that silently omits a member
   * makes every consumer of it fall back to a look it never asked for.
   *
   * Deliberately the ugliest colour in the table — a sour, shifting violet-green
   * that reads as "wrong" without saying why. That is the design intent of the
   * damage type, and a placeholder that looked tasteful would rob whoever picks
   * this up of the cue.
   */
  Chaos:     { color: 0xb6ff4a, emissive: 0x4d0f6b, size: 0.45, light: 7,    mesh: 'sphere',   shake: 0.5 },
};

/**
 * How an ability delivers its payload.
 * `Charge` and `Beam` are the two newest members and both were added for the
 * same reason: the ability's IDENTITY is its silhouette, and neither could be
 * expressed by any of the original four.
 *
 *  - `Charge` spans MULTIPLE FRAMES with player input in the middle. Every other
 *    delivery resolves in one frame from one call, so a held ability is not a
 *    variation on them — it is a different lifecycle, and modelling it as one
 *    would have meant threading a state machine through the cast pipeline that
 *    three of the five would never use.
 *  - `Beam` is instant and single-frame like a hitscan, but it is placed by
 *    RANGE-ALONG-A-RAY from above rather than by direction from the caster. The
 *    difference is the whole silhouette: one descends, the other is fired.
 */
export type AbilityDelivery =
  | 'Hitscan'
  | 'Projectile'
  | 'AoE'
  | 'Summon'
  /** Held, aimed, released. Multi-frame. See `ChargeConfig`. */
  | 'Charge'
  /** Strikes downward from above onto a point. See `BeamConfig`. */
  | 'Beam';

/** Lifecycle of a Gameplay Effect. */
export type EffectKind = 'Instant' | 'Duration' | 'Passive';

/** Elemental / physical damage categories. */
export type DamageType =
  | 'Physical'
  | 'Fire'
  | 'Lightning'
  | 'Poison'
  | 'Arcane'
  | 'Explosion'
  | 'Ice'
  | 'Holy'
  | 'Shadow'
  | 'Chaos';

/**
 * Every numeric attribute a player (or summon) can have.
 * Add new keys here and the AttributeContainer picks them up automatically.
 */
export type AttributeKey =
  | 'Health'
  | 'MaxHealth'
  | 'Mana'
  | 'MaxMana'
  | 'ManaRegen'          // mana per second restored by the regen tick
  | 'MoveSpeed'
  | 'DamageMultiplier'    // 1.0 = base, >1 = bonus
  | 'CooldownReduction'  // 0.0 = none, 0.5 = 50% faster
  | 'Armor'
  | 'AttackSpeed'        // multiplier on fire-rate (1.0 = base)
  | 'Shield'             // absorb layer — drains before HP
  | 'MaxShield'          // max absorb capacity
  | 'Resistance'         // 0..1 elemental damage reduction
  | 'CritChance'         // 0..1 probability of a critical hit
  | 'CritDamage'         // multiplier applied on crit (1.5 = +50%)
  | 'LifeSteal'          // 0..1 fraction of damage restored as health
  // ── Diablo 2 primary attributes (Aurelia Frontier character creation) ────
  // These are the D2 allocation attributes. They are the SOURCE values the
  // derived stats above are computed from, and they are seeded by
  // `AttributeContainer.setBase` from `ICharacterProfile`, never written by
  // a modifier. Adding them here means `snapshot()` resolves them with no
  // change: it iterates `Object.keys(this.base)`.
  | 'Strength'           // melee damage, carry capacity
  | 'Dexterity'          // ranged damage, crit chance, move speed
  | 'Vitality'           // MaxHealth
  | 'Energy'             // MaxMana, mana regen
  // ── Per-element resistances (character stats screen, DISPLAY-ONLY) ────────
  // Diablo-2 style per-element rows on the sheet. NOTHING in the damage
  // pipeline consults them yet — the docblock on the sheet is the contract that
  // says so, and a combat system adopting them adds its read here rather than
  // re-deriving them. Default 0 in DEFAULT_ATTRIBUTES so every pre-existing
  // entity resolves byte-identically.
  | 'FireResistance'     // 0..1 reduction of Fire damage
  | 'LightningResistance'// 0..1 reduction of Lightning damage
  | 'IceResistance'      // 0..1 reduction of Ice damage
  | 'PoisonResistance';  // 0..1 reduction of Poison damage

/** How an AttributeModifier is combined with the existing value. */
export type ModifierOp =
  | 'Add'            // flat addition  (+15)
  | 'MultiplyBase'   // multiplies the BASE value before flat adds (×1.15)
  | 'MultiplyTotal'; // multiplies the fully-resolved value last (×1.1)

/** Drop rarity tier. Drives affix count and roll quality. */
export type Rarity = 'Common' | 'Magic' | 'Rare' | 'Unique' | 'Legendary';

/** Equipment slot a player can have an item in. */
export type EquipSlot = 'Primary' | 'Secondary' | 'Spellbook' | 'None';

/** Broad category of an item (used for loot filter / UI grouping). */
export type ItemCategory =
  | 'Weapon'
  | 'Tome'
  | 'Offhand'
  | 'Consumable'
  | 'Accessory';

/** Resource consumed when using an ability. */
export type CostType = 'Mana' | 'Ammo' | 'Health';

// ── Effect / Buff templates ───────────────────────────────────────────────────

/**
 * A single stat change inside an EffectTemplate.
 * Fully serialisable — the GUI can expose each field as a form control.
 */
export interface AttributeModifier {
  attribute: AttributeKey;
  op:        ModifierOp;
  /** The numeric magnitude of the change. */
  value:     number;
}

/**
 * Defines a reusable Gameplay Effect (buff / debuff / stat stick).
 *
 * - `Instant`  — applied once when triggered.
 * - `Duration` — applied for `duration` seconds, optionally ticking every
 *               `tickInterval` seconds (useful for DoTs / HoTs).
 * - `Passive`  — applied for as long as the source item is equipped.
 */
export interface EffectTemplate {
  id:           string;
  label:        string;
  kind:         EffectKind;

  /**
   * Seconds the effect lasts (`Duration` only).
   * 0 or omitted = permanent while the source is active.
   */
  duration?:     number;

  /**
   * Seconds between each application of `modifiers` (`Duration`+DoT only).
   * Omitted = apply once on start, not repeatedly.
   */
  tickInterval?: number;

  /** The stat changes this effect applies. */
  modifiers:    AttributeModifier[];

  /** Tag strings useful for conditional logic, e.g. 'Rooted', 'OnFire'. */
  tags?:        string[];

  /** UI icon asset key. */
  iconKey?:     string;

  /** Human-readable tooltip. */
  description?: string;
}

// ── Ability templates ─────────────────────────────────────────────────────────

// ── Reactions: what a hit does BESIDES damage ────────────────────────────────

/**
 * The kinds of on-hit / on-cast behaviour an ability can compose.
 *
 * WHY THIS EXISTS. Ten abilities that each hard-code their own knockback, their
 * own chain and their own lifesteal are ten abilities that cannot be combined:
 * "a bolt that pulls and burns" is not expressible, because neither template
 * does both and there is no way to say so. A reaction list turns each of those
 * behaviours into a PART, and the ability template into a list of parts.
 *
 * The test of whether this layer is worth its weight is that adding a property
 * to every ability in the game requires editing ONE switch, not one template per
 * ability. Everything below is declared data.
 *
 * Deliberately NOT here: anything that is a stat change. `onHitEffectIds` and
 * `EffectTemplate` already cover slow, chill, stun and DoT, and a second way to
 * say the same thing is a second thing to get wrong.
 */
export type ReactionKind =
  /** Push the target away from the caster along the hit direction. */
  | 'knockback'
  /** Drag the target TOWARD the caster. The inverse of knockback, not a smaller one. */
  | 'pull'
  /** Damage that jumps to further targets, each jump weakened. */
  | 'chain'
  /** Heal the caster for a fraction of the damage just dealt. */
  | 'lifesteal'
  /** Grant the caster a shield for `duration` seconds. */
  | 'shield'
  /** Extra damage against targets below a health fraction. */
  | 'execute'
  /** The target takes increased damage from the caster while the mark lasts. */
  | 'mark'
  /** Bonus crit chance for this ability, folded into the damage roll. */
  | 'critBonus'
  /** Move the caster to just short of the target. */
  | 'blink'
  /** Leave a lingering damage field where the hit landed. */
  | 'hazard'
  /** Apply a status to the CASTER on hit — a self-buff built from a reaction. */
  | 'selfEffect';

/**
 * One composable behaviour. Pure data; the semantics live in
 * `AbilitySystem._runReactions`.
 *
 * FIELDS ARE SHARED ACROSS KINDS AND ONLY THE ONES THAT MEAN SOMETHING FOR A
 * GIVEN KIND ARE READ. That is deliberate: a per-kind discriminated union would
 * be more type-safe, and it would also mean every new reaction kind changes the
 * shape of every ability template that uses it, which is exactly the coupling
 * this layer exists to remove. `amount` means metres for knockback, targets for
 * chain, crit points for critBonus, and seconds for shield.
 */
export interface AbilityReaction {
  kind: ReactionKind;

  /**
   * Magnitude, unit depends on `kind`:
   *   knockback / pull  — metres of velocity
   *   chain             — extra targets beyond the first (see `count`)
   *   critBonus         — flat crit points, 0.2 = +20 %
   *   shield            — shield points
   */
  amount?: number;
  /**
   * Fraction of the damage dealt, 0-1, for `lifesteal`.
   */
  fraction?: number;
  /**
   * `chain`: how many ADDITIONAL targets the jump reaches beyond the first.
   *
   * Not `amount`, because the two would mean different things and the whole
   * point of the shared-field layout is that a field means one thing. `amount`
   * on a chain is also read as a fallback so an author who guessed the field name
   * gets two jumps instead of a compile error — which is worse in one specific
   * way and better in another: a silent default is recoverable by reading the
   * resolved value, and a hard error is not discoverable until someone decides
   * the ability is finished.
   */
  count?: number;
  /** Search radius in meters for `chain`. */
  radius?: number;
  /** Seconds, for `shield` and `mark`. */
  duration?: number;
  /**
   * Damage multiplier applied to each successive chain jump, 0-1.
   *
   * Without falloff a chain is a damage AMPLIFIER: three targets at full damage
   * is three times the output of one, which is not a property anyone means to
   * author. 0.7 makes the second jump 70 % and the third 49 %.
   */
  falloff?: number;
  /** Health fraction below which `execute` triggers, 0-1. */
  threshold?: number;
  /** Damage multiplier `execute` grants, e.g. 2 for double damage. */
  multiplier?: number;
  /** `EffectTemplate` ids for `selfEffect` (caster) or `mark` (target). */
  effectIds?: string[];
  /**
   * Upward bias for `knockback`, 0-1. Zero is a flat shove that slides the target
   * along the ground; a small lift is what makes a hit read as a launch rather
   * than a nudge.
   */
  lift?: number;
}

/**
 * The abstract INPUT a player presses, and nothing about what it does.
 *
 * WHY THIS EXISTS. `handlePointerDown` used to ask "is there a spellbook item?"
 * and fall through to "fire the weapon" — two hardcoded branches in the hottest
 * input path in the game. That shape does not survive its second item: passive
 * trinkets, sprint, a secondary ability bound to the same button as a weapon, and
 * a consumable that wants the click if nothing else can use it, are four more
 * branches, and every one of them lands in the file that routes input.
 *
 * Naming the SLOT instead of the item is what stops that. Adding a fourth thing
 * that answers to left-click becomes a new `ArmedEntry`, and the input path does
 * not change at all.
 */
export type GameplayInputSlot =
  /** Primary fire. Weapon, primary ability, whatever is armed highest. */
  | 'primary'
  /** Secondary fire. Off-hand weapon, off-hand ability. */
  | 'secondary'
  /** An alternate bound to the same button as primary (interact-with-world). */
  | 'alternate';

/**
 * The default priorities.
 *
 * PUBLISHED rather than inlined at the call sites because the whole point is that
 * there are no call sites. An item overrides them with `inputPriority`, and this
 * is what it is measured against.
 *
 * The numbers are SPREAD, not adjacent, on purpose. Two abilities with the same
 * priority would need a tie-break rule and that rule would be a second thing to
 * get wrong; with a gap, an author who picks a number between two defaults is
 * unambiguously placing themselves between them, and two items that land on the
 * same number is a decision rather than an accident.
 */
export const INPUT_PRIORITY = {
  /** A weapon. Lowest, because a weapon is almost always the fallback. */
  weapon: 10,
  /** A bound consumable or interaction. Above a weapon: pressing it is intent. */
  utility: 40,
  /** A secondary ability. Above a utility, below a primary. */
  secondaryAbility: 60,
  /** A primary ability. Highest common value. */
  primaryAbility: 100,
} as const;

/**
 * One thing that answers to an input slot, resolved once at equip.
 *
 * Flat and three fields because it lives in a preallocated array that the press
 * path scans: every byte here is one the GC is not asked to find later.
 */
export interface ArmedEntry {
  readonly abilityId: string;
  readonly priority: number;
  /**
   * The item that registered this, or null when nothing owns it.
   *
   * Carried so the press path can stamp ownership without a second lookup — the
   * grant map exists, but reading it per press is a map lookup on the hot path
   * for a value that only changes at equip, which is the whole trade this type
   * is making.
   */
  readonly sourceItemId: string | null;
}

/**
 * What a press should do.
 *
 * A frozen constant per outcome rather than a fresh object per press, because
 * `resolveInput` runs on the click and `{ kind, abilityId }` on every click is a
 * per-click allocation for a value that has exactly two or three shapes.
 */
export type InputResolution =
  | { readonly kind: 'ability'; readonly abilityId: string; readonly sourceItemId: string | null }
  | { readonly kind: 'weapon' };

/**
 * The "nothing on that slot can fire, use the weapon" answer.
 *
 * A SINGLE shared instance, and the reason it is not a getter is that a getter
 * would allocate. It is frozen so a caller cannot mutate the shared value and
 * affect every other caller, which is the failure mode of an exported mutable
 * singleton and the reason this is not simply `export const INPUT_FIRE_WEAPON = {...}`.
 */
export const INPUT_SHOULD_FIRE_WEAPON: InputResolution = Object.freeze({ kind: 'weapon' as const });

/**
 * The "this ability" answer.
 *
 * A function because there is no way to have a frozen constant per ability: the
 * set is open. The object it returns is frozen and constructed ON THE PRESS PATH,
 * which is the one allocation this design still has.
 *
 * It is accepted deliberately, and the alternative is worse: returning the
 * `ArmedEntry` itself would hand callers a mutable reference into the ability
 * system's own array, and every consumer would have to be trusted not to write
 * to it. One frozen three-field object per click is cheap; a shared mutable
 * array element is a bug that surfaces as "someone's priority changed itself".
 */
export function INPUT_ARMED_ABILITY(abilityId: string, sourceItemId: string | null): InputResolution {
  return Object.freeze({ kind: 'ability' as const, abilityId, sourceItemId });
}

/** Config blob specific to Hitscan delivery. */
export interface HitscanConfig {
  range:    number;
  spread?:  number;
  pellets?: number;   // shotgun-style multi-hit
}

/**
 * How a projectile's position is produced each frame.
 * THIS IS THE FIELD THAT MAKES NON-LINEAR ABILITIES EXPRESSIBLE. Before it
 * existed, `update()` did one thing:
 *
 *     position += direction * speed * dt
 *
 * and `direction` was written once at spawn and never touched again. That single
 * constraint is what ruled out every ability whose interesting part is *where the
 * projectile goes over time* rather than *where it was aimed* — homing missiles,
 * orbiting wards, a drone that hovers in front of its owner. All three are just a
 * different function of (time, anchor) feeding the same `position` field, so they
 * are modelled here rather than as three new delivery types. A delivery type is
 * "how the damage is applied"; a motion is "how the thing travels", and the two
 * axes are independent — a homing projectile still resolves its impact the way
 * any projectile does.
 */
export type ProjectileMotion =
  /** Straight line, direction fixed at spawn. The default and the original. */
  | 'linear'
  /**
   * Steers toward a live target, re-aiming every frame up to a turn rate.
   *
   * The turn rate is what makes it *semi*-homing: an unconstrained missile that
   * snaps onto its target's exact position every frame is indistinguishable from
   * a hitscan with a delay, and a player sidestepping cannot beat it. A bounded
   * turn rate means a fast target can be outrun, which is the whole skill.
   */
  | 'homing'
  /**
   * Circling a fixed radius around the CASTER, advancing its angle each frame.
   *
   * Position is parametric (`anchor + rotate(offset, angle)`) rather than
   * integrated, so it does not drift and does not need a velocity. An orbiting
   * ward is therefore a projectile with a very long `lifetime` and a contact
   * radius, not a special case of anything.
   */
  | 'orbit'
  /**
   * Pinned to a fixed offset from the CASTER, in the caster's local frame.
   *
   * The hovering turret. Unlike `orbit` the offset does not rotate, and with
   * `anchorFollowsFacing` it rotates with the caster's aim instead of the world,
   * so "45° up and to the right of where I am looking" is expressible.
   */
  | 'anchor';

/** Config blob specific to Projectile delivery. */
export interface ProjectileConfig {
  speed:        number;
  lifetime:     number;
  /**
   * Collision and contact radius of the projectile body, in meters.
   *
   * WAS DEAD until the motion work. `_spawnProjectile` hard-coded 0.2 for
   * everything, so this field existed, was authored per ability, and was ignored
   * — which meant a 0.05 sniper round and a 0.9 siege orb hit identically. It
   * also doubles as the `maxHits: 0` contact radius, so a projectile is never
   * smaller than the thing that should stop it.
   */
  radius:       number;
  splashRadius?: number;
  splashDamage?: number;
  gravityScale?: number;
  /** EntityManager mesh key for the visual representation. */
  assetKey?:    string;

  // ── Motion ────────────────────────────────────────────────────────────
  /**
   * Movement model. Omitted means `linear`, which is every ability that existed
   * before this field and therefore every ability in the registry today.
   */
  motion?:       ProjectileMotion;
  /**
   * `homing`: degrees per second the direction may be turned toward the target.
   * Omitted or 0 means the projectile does not steer at all, so a `motion:
   * 'homing'` with no turn rate degrades to linear rather than to a hitscan.
   */
  turnRateDegPerSec?: number;
  /**
   * `homing`: how far from the projectile to look for a target, in meters.
   * A missile that can acquire something a kilometre away is not a missile.
   */
  homingSearchRadius?: number;
  /**
   * `homing`: how long to keep steering after losing sight of the target,
   * in seconds. 0 = give up the moment the target dies or leaves the search
   * radius, which for a burst of missiles means missiles that were in flight
   * vanish. The default is deliberately non-zero: a missile that disappears the
   * instant its target dies looks like a bug, not like a mechanic.
   */
  homingLoseTargetSeconds?: number;
  /**
   * `orbit`: radius around the caster, in meters.
   */
  orbitRadius?: number;
  /**
   * `orbit`: rotation rate in degrees per second. NEGATIVE orbits the other way,
   * which is the only way to author two wards that counter-rotate.
   */
  orbitSpeedDegPerSec?: number;
  /**
   * `orbit`: height above the caster's own position, in meters. Separate from
   * the radius so a ward can circle at knee height or overhead without the
   * authoring having to express that as a 3D radius.
   */
  orbitHeight?: number;
  /**
   * `orbit`: starting angle in degrees. This is how one ability spawns N
   * evenly-spaced wards instead of N co-located ones: they share every number
   * except this, and get `phase + i * 360 / N`.
   */
  orbitPhaseDeg?: number;
  /**
   * `anchor`: offset from the caster in its local frame, in meters.
   * Positive Y is up, positive Z is forward when `anchorFollowsFacing` is set.
   */
  anchorOffset?: { x: number; y: number; z: number };
  /**
   * `anchor`: rotate `anchorOffset` with the caster's aim direction instead of
   * keeping it in world axes. False (the default) means the offset is absolute,
   * so an offset of (0, 2, -1.5) is always "up and slightly north".
   */
  anchorFollowsFacing?: boolean;

  // ── Contact and travel ────────────────────────────────────────────────
  /**
   * How many distinct targets this projectile may hit before it expires.
   *
   * Omitted or 1 = the historical behaviour: first contact destroys it. A
   * piercing projectile sets 2 or more; an orbiting ward wants
   * `maxHits: 0`, meaning "never expire from contact" — an unbounded count that
   * the `lifetime` alone terminates, which is the only way a ward can be a
   * damageable thing that also keeps existing.
   */
  maxHits?: number;
  /**
   * Whether the anti-sniping travel cap despawns this projectile.
   *
   * DEFAULT TRUE, because the cap exists to stop widescreen sniping and a
   * per-ability opt-out is exactly what a future item would use to undo it. It
   * is an explicit field rather than an implicit "non-linear motions are exempt"
   * rule ONLY because the distinction is too important to be inferred: an
   * orbiting ward is not a sniping exploit, and a homing missile with a 20 m
   * search radius arguably is. `motion: 'orbit'` and `'anchor'` default to
   * exempt, since their `distanceTravelled` grows around a loop and the cap
   * would kill them after a few revolutions for no reason at all.
   */
  obeyTravelCap?: boolean;

  // ── Burst: several projectiles from one cast ──────────────────────────
  /**
   * How many projectiles ONE cast produces.
   *
   * Omitted or 1 = one projectile, which is the historical behaviour. Higher
   * values spawn the extra shots from the same ability rather than from a
   * separate ability that exists only to be cast N times in a loop: a loop would
   * put N cooldown checks and N network sends behind one button press, and each
   * of those is a place where the shots could disagree about whether the cast was
   * allowed at all.
   */
  burstCount?: number;
  /**
   * `burst: 'radial'` spreads the shots evenly around the cast direction;
   * `'sequential'` fires them one behind another down the same line; `'spread'`
   * widens each one symmetrically by `burstSpreadDeg`.
   */
  burstPattern?: 'radial' | 'sequential' | 'spread';
  /** `burst: 'spread'`: total cone width in degrees, shared around the aim. */
  burstSpreadDeg?: number;
  /**
   * Seconds between shots in a `sequential` burst. Also staggers the visual of
   * a `radial` burst so N orbs do not appear in the same frame, which at burst
   * sizes like 12 reads as one object rather than as twelve.
   */
  burstIntervalSec?: number;
  /**
   * Ability id each shot in a `sequential` burst should be. Lets one button
   * press cycle a combo without three separate cooldowns for the player to
   * manage, and it is the only way a "volley" can be a single authored unit.
   */
  burstAbilityIds?: string[];

  // ── Emit: a projectile that casts other projectiles ───────────────────
  /**
   * Ability id this projectile casts on a timer, from its own position.
   *
   * This is what makes the hovering turret expressible: the turret is an
   * `anchor` projectile that never damages anything itself, and it fires a
   * separate ability downward every `emitIntervalSec`. The alternative — a
   * summon with AI — needs a whole second system, and there is a dead
   * `summonAI` component in this codebase that has never had a reader.
   *
   * Re-entrancy is the risk: `emit` calls back into `executeAbility`, so a
   * naive implementation lets a projectile emit one that emits one that emits
   * one. `AbilitySystem` therefore enforces a one-level budget per cast frame.
   */
  emitAbilityId?:      string;
  emitIntervalSec?:    number;
  /**
   * Stop emitting after this many. Omitted or 0 = until the lifetime ends.
   *
   * Resolved to `Infinity` at spawn, because the emit step tests this number
   * directly and a literal 0 would read as "already spent" — an emitter that
   * fires zero times, which is the hardest kind of authoring mistake to spot
   * because everything else about the ability works.
   */
  emitMaxCount?:       number;
  /**
   * Direction the shots leave in, in the emitter's own frame. Omitted = straight
   * down. `y: -1` is "down", which is the authored case: a drone hovering above
   * the player raining shards is the reason this field exists at all.
   */
  emitDirection?:      { x: number; y: number; z: number };
}

/** Config blob specific to AoE delivery. */
export interface AoEConfig {
  /** Geometry used for target acquisition. Defaults to 'sphere'. */
  shape?:         'sphere' | 'ring' | 'cone';
  radius:        number;
  /** Inner radius used by `shape: 'ring'`. */
  innerRadius?:  number;
  /** Max range used by `shape: 'cone'` (defaults to radius when omitted). */
  range?:        number;
  /** Full cone angle in degrees for `shape: 'cone'`. */
  angleDeg?:     number;
  /** Seconds the AoE zone persists. 0 = instant burst. */
  duration?:     number;
  /** Tick rate for persistent AoE (DoT zone). */
  tickInterval?: number;
  falloff?:      'linear' | 'none';
}

/**
 * Config blob specific to a CHARGED ability — one that is held rather than
 * pressed.
 *
 * WHY THIS EXISTS AND WHY IT IS NOT JUST A LONG WIND-UP
 * ------------------------------------------------------
 * A wind-up is the system waiting. A charge is the SYSTEM AND THE PLAYER waiting:
 * the button is down, the reticle is live, the player is choosing a target while
 * the ability's damage is still growing, and the only thing that ends the charge
 * is their thumb leaving the button. Modelling that as "a very long cast time"
 * would be wrong in three specific ways that are all visible from outside:
 *
 *   1. The damage has to scale with HOW LONG, not reach a maximum at some
 *      arbitrary point. A 3 s wind-up is the same 3 s no matter what.
 *   2. The player has to be able to ABORT, and an abort has to cost something —
 *      usually the whole charge, which is what makes releasing early a decision.
 *   3. The movement penalty has to apply only while charging, and to be
 *      VISIBLE, so the player can feel the commitment.
 *
 * So this is a small state machine living on the caster, driven by
 * `AbilitySystem.startCharge` / `updateCharge` / `releaseCharge`, not a timer.
 */
export interface ChargeConfig {
  /** Seconds of holding for full charge. The cap, not a cast time. */
  maxSeconds:     number;
  /**
   * Damage multiplier at ZERO hold, before any charge.
   *
   * Above 0 so a mis-click still costs a cooldown. At exactly 0 a tap is a
   * wasted button press, which reads as a bug rather than as a deliberate
   * "you released too early".
   */
  minScale:       number;
  /** Damage multiplier at full charge. */
  maxScale:       number;
  /**
   * Seconds between the release and the effect.
   *
   * The telegraphs the charge is FOR: the player has already aimed for two
   * seconds, and a burst that lands on the same frame as the release gives them
   * nothing to do with the information they spent that time gathering. This is
   * the "kleine cast zeit" — long enough to be a commitment, short enough that
   * the charge was not wasted.
   */
  releaseDelay:   number;
  /**
   * How much of normal movement the player keeps while charging, 0-1.
   *
   * Multiplicative on the caster's own speed, not an absolute set — a 0.35
   * should leave a fast character fast and a slow one slow. An absolute value
   * would flatten the difference between a Dash-build and a heavy.
   */
  moveScale:      number;
  /**
   * Radius the player may aim within, in meters. The charge resolves against
   * this clamp, so an ability cannot be used to strike a target across the map
   * no matter where the reticle is.
   */
  aimRange:       number;
  /**
   * Whether the effect lands AT the aim point or ON whatever the aim point
   * hits. Ground-targeted (a meteor) wants the former; a charged lance wants the
   * latter, because landing on empty air would be the most disappointing possible
   * outcome for two seconds of holding.
   */
  targetMode:     'ground' | 'entity';
  /**
   * Radius of the effect when released, in meters. Scaled by the charge so a
   * tap is a small pop and a full hold is a crater — a fixed radius would make
   * the charge worth nothing but the damage number.
   */
  radius:         number;
  /**
   * How much the radius grows with charge, as a fraction of `radius` at full
   * charge. 0 = the radius never changes.
   */
  radiusGrowth?:  number;
  /**
   * Knockback applied on release, in m/s at full charge. Scales with the charge
   * like everything else, so a tap does not launch anyone.
   */
  knockback?:     number;
  /**
   * Whether the charge may be held while the caster takes damage. False (the
   * default) interrupts on damage, which is the standard reason to commit to a
   * short charge instead of a long one.
   */
  holdThroughDamage?: boolean;
}

/** Config blob specific to a BEAM — a strike that falls FROM somewhere. */
export interface BeamConfig {
  /**
   * Where the beam starts, in metres above the struck point.
   *
   * Above, never "from the player": a beam that starts at the caster and ends
   * at the ground is a line, not a descent, and the silhouette the player reads
   * is "something fell on that spot" only when the line comes from off-screen.
   * 40 m is above the frontier's structures and off most cameras, which is what
   * makes it read as sky rather than as a spell.
   */
  fromHeight:     number;
  /** Impact radius in meters. Small by nature: a beam is precise, a nova is not. */
  radius:         number;
  /**
   * Seconds the visual persists after the strike. Purely cosmetic, but the beam
   * is the ability's entire silhouette, so cutting it early makes the ability
   * look like it did nothing.
   */
  lingerSeconds:  number;
  /**
   * Whether the beam follows the first target it finds along the ray or lands
   * exactly where the player pointed.
   *
   * `true` makes it a guided strike and the aim forgiving; `false` makes it a
   * placed one and the aim exact. The default is `false` because an ability that
   * solves its own targeting is an ability whose silhouette the player cannot
   * predict, and a telegraph you cannot predict is not a telegraph.
   */
  seekTarget?:    boolean;
  /** Visual width of the beam in meters, for the line geometry. */
  width?:         number;
  /** Seconds between the visual appearing and the damage landing. */
  strikeDelay?:   number;
}

  /** Config blob specific to Summon delivery. */
  export interface SummonConfig {
  assetKey:    string;
  /** Optional AI context label (e.g. 'pet', 'totem', 'minion'). */
  spawnContext?: string;
  /** Maximum simultaneous summons the caster may have alive. */
  maxCount:    number;
  /** Seconds before the summon despawns. 0 = alive until killed. */
  lifetime:    number;
  maxHealth:   number;
  damagePerHit:number;
  attackRange: number;
  moveSpeed:   number;
  /** EffectTemplate ids applied to the summon entity on spawn. */
  spawnEffectIds?: string[];
}

/**
 * Defines an active ability (what happens when the player clicks / fires).
 *
 * `delivery` determines which of `hitscan`, `projectile`, `aoe`, or `summon`
 * config blobs is actually used at runtime.
 */
export interface AbilityTemplate {
  id:       string;
  label:    string;
  delivery: AbilityDelivery;

  /** Base damage before any attribute multipliers. */
  damage:     number;
  damageType: DamageType;

  /** Resource cost per use. */
  cost:     number;
  costType: CostType;

  /**
   * When costType is 'Mana', the cost is read as this fraction of the caster's
   * MaxMana instead of a flat value. A high-INT caster therefore pays more total
   * mana but draws from a larger pool — the cost "reacts with the mana the
   * character totally has" rather than pinning every caster to a 100-mana floor.
   * Undefined keeps the legacy flat cost.
   */
  costPctOfMaxMana?: number;

  /** Seconds before this ability can fire again (base value, reduced by CooldownReduction). */
  cooldown: number;

  /**
   * Optional shared cooldown bucket.
   * If set, all abilities in the same group share the same cooldown timer.
   */
  cooldownGroup?: string;

  /**
   * Optional linked groups that should also start cooling down when this
   * ability is used.
   */
  linkedCooldownGroups?: string[];

  /**
   * Optional conditional cooldown multipliers keyed by caster tags.
   * Example: { Berserk: 0.75, Exhausted: 1.2 }
   */
  cooldownTagMultipliers?: Record<string, number>;

  /**
   * String tags that must all be present on the caster for the ability to
   * fire (e.g. `['HasAmmo', 'NotReloading']`).
   */
  requiredTags?: string[];

  /** EffectTemplate ids applied to the *target* on successful hit. */
  onHitEffectIds?:  string[];

  /** EffectTemplate ids applied to the *caster* on cast (regardless of hit). */
  onCastEffectIds?: string[];

  /**
   * Behaviours composed onto a HIT, in order.
   *
   * This is the modular layer. Every entry is a part, and the ability is the
   * list — so "a bolt that chains to three, marks what it hits and pulls it
   * closer" is three lines of data rather than a new delivery type and a new
   * branch in the impact path.
   *
   * ORDER MATTERS and is honoured: a `lifesteal` listed after a `chain` heals
   * for the chain's damage too, and a `mark` listed before a `chain` marks the
   * chain's secondary targets as well. An author who needs the other order can
   * write it, and the order in the array IS the order they get.
   */
  reactions?: AbilityReaction[];

  /**
   * Behaviours composed onto the CAST, whether or not it hit anything.
   *
   * Separate from `reactions` rather than a `onHit: false` flag per entry,
   * because the two have genuinely different failure modes: a cast reaction that
   * fires on hit only is a lifesteal that pays out when you miss, and a flag per
   * entry is one more thing to forget on the entry you forgot it on.
   */
  castReactions?: AbilityReaction[];

  /**
   * The `sourceItemId` stamped onto every projectile this ability creates.
   *
   * THE ZERO-LEAK KEY. A long-lived projectile outlives the thing that made it:
   * an orbiting ward authored to last 30 s, or a turret that has 40 s of
   * emissions left, will still be alive when the player unequips the item that
   * granted it. Without this stamp there is no way to answer "which of these
   * live projectiles belong to the item that just left the hand", and the
   * answer has to be a number or a visual orphan — a ring of shards still
   * circling a player who no longer has the ability that made them, dealing
   * damage on contact.
   *
   * Explicitly `null` rather than omitted for a cast that is NOT item-bound, so
   * "this projectile was never tied to an item" and "this projectile's item id
   * was not recorded" cannot be confused by a cleanup pass that groups by id.
   */
  sourceItemId?:  string | null;

  // ── Delivery-specific config (one must be provided) ─────────────────────
  hitscan?:   HitscanConfig;
  projectile?: ProjectileConfig;
  aoe?:        AoEConfig;
  summon?:     SummonConfig;
  /**
   * Present for a CHARGED ability. Its presence is what makes an ability
   * hold-to-cast rather than press-to-cast, and the cast pipeline checks for it
   * BEFORE the cooldown is charged — see `AbilitySystem.startCharge`.
   */
  charge?:     ChargeConfig;
  /** Present for a beam — a strike that descends onto a point. */
  beam?:       BeamConfig;
  /** This ability's look. Optional; see {@link AbilityVisual}. */
  visual?:     AbilityVisual;

  // ── UI metadata ──────────────────────────────────────────────────────────
  iconKey?:     string;
  description?: string;
  /** Animation clip to play on the caster when this ability fires. */
  animClip?:    string;

  /**
   * A projectile's SOUND, and which VFX presets its spawn and impact play.
   *
   * WHY THIS BLOCK EXISTS
   * ---------------------
   * The fireball was the only projectile with audio and with spawn/impact
   * events, and all three were keyed off `abilityId === 'ability_fireball'` —
   * in the emitter, in the VFX consumer, and again in the VFX consumer's
   * sibling handler. Six special cases to describe one ability's feedback, and
   * a second projectile ability had to be written into four places to get any.
   *
   * This is the same shape as {@link AbilityVisual}: the block exists to OVERRIDE
   * defaults rather than to opt in, defaults are derived from `damageType`, and
   * an author who has to remember to style an ability will not. An ability with
   * no block still gets its element's colour and a generic impact burst.
   *
   * `spawnPreset` / `impactPreset` are VfxSystem preset NAMES, not clusters, so
   * the block names a cue and the VFX layer owns what the cue is — the same
   * division as `iconKey`.
   */
  projectileFeedback?: ProjectileFeedback;
}

/** Sound and VFX cues for a projectile ability. See {@link AbilityTemplate.projectileFeedback}. */
export interface ProjectileFeedback {
  /** VfxSystem preset played where the projectile appears. */
  spawnPreset?: string;
  /** VfxSystem preset played where it lands. */
  impactPreset?: string;
  /** Looping sound carried by the projectile entity while it flies. */
  flySound?: {
    key: string;
    volume: number;
    /** Oscillator fallback for a key with no registered buffer. */
    toneHz: number;
    waveform: 'sine' | 'square' | 'sawtooth' | 'triangle';
    maxDist: number;
  };
  /** One-shot played at the impact position. */
  impactSound?: {
    key: string;
    volume: number;
    toneHz: number;
    toneDurationMs: number;
    waveform: 'sine' | 'square' | 'sawtooth' | 'triangle';
    maxDist: number;
  };
}

// ── Item templates ────────────────────────────────────────────────────────────

/**
 * Defines an item *base type* (the blueprint for loot drops).
 * An `ItemTemplate` never has a UUID — it's the read-only definition.
 * At runtime, `ItemInstance` objects are created from it.
 */
export interface ItemTemplate {
  id:       string;
  label:    string;
  category: ItemCategory;

  /** Which player slot this item occupies when equipped. */
  equipSlot: EquipSlot;

  /**
   * `AbilityTemplate` id that fires when the player activates this item.
   *
   * `null` means the item has NO activatable ability: it is either a direct-fire
   * weapon (melee swings, hitscan projectiles — the swing lands through the
   * weapon definition's range/damage, not an ability) or a non-activatable item
   * such as ammunition, a health pack or an elixir, which the toolbar equips
   * and consumes directly. `null` is a valid, meaningful value here, not a
   * missing one — consumers branch on it (`AbilitySystem` skips the ability
   * lookup and `DataRegistryIntegrity` excludes these from the resolve check).
   */
  activeAbilityId: string | null;

  /**
   * `AbilityTemplate` ids this item GRANTS rather than fires.
   *
   * DIFFERENT FROM `activeAbilityId` IN KIND, not in degree. An active ability
   * is one the item casts when its slot is activated; a granted one is cast
   * directly and is bound to the item only for as long as the item is equipped.
   * That distinction is what `sourceItemId` and the zero-leak cleanup are built
   * on: a granted ability's world objects — orbiting wards, a hovering turret,
   * its shards — must be the ITEM's to destroy, and an item that merely fires a
   * spell has nothing to clean up.
   *
   * The grant is registered by `AbilitySystem.grantItemAbilities` on equip and
   * dropped by `releaseItemAbilities` on unequip. `ItemInstanceSystem` and the
   * inventory layer never learn that GAS exists; they announce the equip and
   * the wiring layer decides what it means.
   */
  grantedAbilities?: string[];

  /**
   * `ConditionTag` ids this item GRANTS while equipped (e.g. `'HasFireball'` so
   * the fireball tome's `requiredTags` gate lets the projectile fire).
   *
   * Granted by `GASBridge.onPickup` on equip; read by
   * `AbilitySystem._passesCastGate` at fire time alongside effect tags.
   */
  grantedConditionTags?: string[];

  /**
   * Which abstract input this item answers to.
   *
   * OPTIONAL, and undefined means "does not answer to a button at all" — which
   * is the correct answer for a passive, a piece of armour and a material. Those
   * are not waiting for a press that never comes; they are not in the input path
   * at all, and pretending otherwise would put every passive in the running for a
   * slot it can never win.
   */
  inputSlot?: GameplayInputSlot;

  /**
   * Wins against lower-priority items on the same slot.
   *
   * Omitted means `INPUT_PRIORITY.primaryAbility` for a granted ability, which is
   * the common case and means an author normally writes nothing here.
   *
   * The comparison is STRICT and resolved ONCE, at equip: a tie keeps
   * registration order, which is the order the player put their things on, and
   * which is therefore a defensible answer to a question the data did not answer.
   * Resolving a tie by sorting on `itemUuid` would be deterministic and wrong —
   * it would make a player's choice depend on a UUID neither of them can see.
   */
  inputPriority?: number;

  /**
   * `EffectTemplate` ids that are ALWAYS applied when the item is equipped
   * (regardless of affixes).  Think of these as the item's base stats.
   */
  passiveEffectIds: string[];

  /**
   * Pool of `EffectTemplate` ids that CAN randomly roll as affixes on a
   * dropped instance.  The loot roller picks from this list.
   */
  affixPool?: string[];

  // ── Ammo / magazine plumbing (bridged from WeaponSystem) ─────────────────
  magazineSize?:   number;
  reserveAmmoCap?: number;
  reloadTime?:     number;

  // ── Loot table metadata ───────────────────────────────────────────────────
  /** Higher weight = more common in the loot table. */
  dropWeight?: number;
  /** Minimum player level for this template to appear in drops. */
  minLevel?:   number;

  // ── UI ────────────────────────────────────────────────────────────────────
  iconKey?:     string;
  description?: string;
  /**
   * Declared 3-D mesh asset key. NOT read by any renderer today — dropped items
   * spawn from `pickup_*` prefabs and the UI uses 2-D `iconKey`s. Kept for a
   * future item-model renderer; `AssetIntegrityValidator` deliberately does not
   * validate it (67 false alarms for keys nothing draws).
   */
  meshKey?:     string;
}

// ── Item instances ────────────────────────────────────────────────────────────

/** Quality tier of a rolled affix (drives the roll multiplier range). */
export type AffixTier = 'Minor' | 'Major' | 'Exalted';

/**
 * A single randomised affix on an `ItemInstance`.
 * References an `EffectTemplate` and carries an individual roll multiplier
 * so the UI can display the exact rolled stat value.
 */
export interface ItemAffix {
  /** `EffectTemplate` id. */
  templateId:     string;
  tier:           AffixTier;
  /**
   * Multiplier applied to all modifier *values* in the referenced template.
   * 1.0 = exact template value.  Generated at drop time.
   */
  rollMultiplier: number;
}

/**
 * A unique, network-safe item instance.
 *
 * - `uuid`       : globally unique, generated at drop time, persisted cross-session.
 * - `templateId` : foreign key into `DataRegistry.itemTemplates`.
 * - `affixes`    : rolled at drop time; immutable after creation (for item integrity).
 */
export interface ItemInstance {
  uuid:       UUID;
  templateId: string;
  level:      number;
  rarity:     Rarity;

  /** Randomised affixes generated when this instance was dropped / created. */
  affixes: ItemAffix[];

  /**
   * If set, overrides the parent template's `activeAbilityId`.
   * Useful for unique items with custom abilities.
   */
  abilityIdOverride?: string | null;

  // ── Runtime ammo state (ephemeral — reset on load) ────────────────────────
  currentAmmo?: number;
  reserveAmmo?: number;

  /** Server timestamp (ms) of the last state sync for conflict resolution. */
  lastModified?: number;
}

// ── Inventory layout ──────────────────────────────────────────────────────────

/** Map from slot name to the UUID of the equipped instance (if any). */
export type EquipSlotMap = Partial<Record<EquipSlot, UUID>>;

/** Full inventory state for one player. */
export interface PlayerInventory {
  playerId:        string;
  /** UUIDs of instances in the backpack (ordered). */
  backpack:        UUID[];
  /** Equipped items by slot. */
  equipped:        EquipSlotMap;
  maxBackpackSize: number;
}

// ── Attribute container snapshot ─────────────────────────────────────────────

/**
 * The fully-resolved attribute values for one entity after all modifiers are
 * applied.  Read-only snapshot exposed by `AttributeContainer.snapshot()`.
 */
export interface AttributeSnapshot {
  Health:             number;
  MaxHealth:          number;
  Mana:               number;
  MaxMana:            number;
  ManaRegen:          number;
  MoveSpeed:          number;
  DamageMultiplier:   number;
  CooldownReduction:  number;
  Armor:              number;
  AttackSpeed:        number;
  // Extended attributes
  Shield:             number;
  MaxShield:          number;
  Resistance:         number;
  CritChance:         number;
  CritDamage:         number;
  LifeSteal:          number;
  // D2 primary attributes. See the AttributeKey union for why they live here.
  Strength:           number;
  Dexterity:          number;
  Vitality:           number;
  Energy:             number;
  // Per-element resistances (display-only; see the AttributeKey docblock).
  FireResistance:       number;
  LightningResistance:  number;
  IceResistance:        number;
  PoisonResistance:     number;
}

/** Base attribute values before any modifiers. */
export const DEFAULT_ATTRIBUTES: AttributeSnapshot = {
  Health:            100,
  MaxHealth:         100,
  Mana:              100,
  MaxMana:           100,
  // 2 mana/s base: a 30-cost ability recharges in 15 s without investment, which makes Energy
  // (and +ManaRegen affixes) the lever for caster builds rather than a tax on every cast.
  ManaRegen:         2.0,
  MoveSpeed:           5,
  DamageMultiplier:    1.0,
  CooldownReduction:   0.0,
  Armor:               0,
  AttackSpeed:         1.0,
  // Extended
  Shield:              0,
  MaxShield:           0,
  Resistance:          0.0,
  CritChance:          0.05,
  CritDamage:          1.5,
  LifeSteal:           0.0,  // D2 primaries. Zero is the correct neutral: an entity that never went
  // through character creation must resolve to exactly the pre-Milestone-2
  // numbers, so the existing modes are byte-identical after this change.
  Strength:             0,
  Dexterity:            0,
  Vitality:             0,
  Energy:               0,
  // Zero is the display-only neutral: no combat system reads these yet, and a
  // pre-existing entity must resolve exactly as it did before the union grew.
  FireResistance:       0,
  LightningResistance:  0,
  IceResistance:        0,
  PoisonResistance:     0,
};

// ── Network action payloads ───────────────────────────────────────────────────

export interface EquipItemPayload {
  playerId: string;
  itemUuid: UUID;
  slot:     EquipSlot;
}

export interface UnequipItemPayload {
  playerId: string;
  slot:     EquipSlot;
}

export interface UseAbilityPayload {
  playerId:  string;
  abilityId: string;
  origin:    { x: number; y: number; z: number };
  direction: { x: number; y: number; z: number };
  targetId?: string;
}

export interface ItemDropPayload {
  playerId:   string;
  instance:   ItemInstance;
  /** World position where the item dropped. */
  position:   { x: number; y: number; z: number };
}

// ── Callback type helpers ─────────────────────────────────────────────────────

export type AbilityHitCallback = (event: {
  casterId:  string;
  abilityId: string;
  targetId:  string;
  damage:    number;
  point:     { x: number; y: number; z: number };
}) => void;

export type AbilityMissCallback = (event: {
  casterId:  string;
  abilityId: string;
  origin:    { x: number; y: number; z: number };
  direction: { x: number; y: number; z: number };
}) => void;

export type AbilityFireCallback = (event: {
  casterId:  string;
  abilityId: string;
  origin:    { x: number; y: number; z: number };
  direction: { x: number; y: number; z: number };
}) => void;

export type EquipChangeCallback = (event: {
  playerId:  string;
  slot:      EquipSlot;
  itemUuid:  UUID | null;
}) => void;
