import { WEAPON_PRESETS, getAuthoritativeWeaponRule } from '@shared/contracts'
import { emptyPhysicalArmor, physicalTotal, resolvePhysicalDamage } from '@engine/1-kernel/gameplay/PhysicalDamage'

/**
 * AP-1: every physical weapon carries a blunt/pierce/slash split.
 *
 * THE INVARIANT THAT MATTERS
 * --------------------------
 * `damage === physicalTotal(physical)` per pellet. The client's
 * `HealthSystem.applyDamage` uses the split for per-class armour, while the
 * server's `getAuthoritativeWeaponRule` returns `damage * pellets` and never
 * reads `physical`. If a preset's split did not add up to `damage`, the server
 * and the client would disagree about the same shot.
 *
 * The split is DERIVED from one class table in `weapons.ts`, not copied onto
 * each preset, so the two cannot drift.
 */
describe('WEAPON_PRESETS physical splits (AP-1)', () => {
  const physicalPresets = Object.entries(WEAPON_PRESETS).filter(([, def]) => def.physical)
  const types = ['blunt', 'pierce', 'slash'] as const

  it('keeps the server parity invariant: damage === physicalTotal(physical)', () => {
    expect(physicalPresets.length).toBeGreaterThan(20)
    for (const [key, def] of physicalPresets) {
      expect(physicalTotal(def.physical!), `${key} damage vs split`).toBe(def.damage)
    }
  })

  it('uses exactly one non-zero damage class per physical preset', () => {
    for (const [key, def] of physicalPresets) {
      const split = def.physical!
      const nonZero = types.filter((type) => split[type] > 0)
      expect(nonZero, `${key} classes`).toHaveLength(1)
    }
  })

  it('resolves to the same total against an empty armour profile', () => {
    for (const [key, def] of physicalPresets) {
      const result = resolvePhysicalDamage(def.physical!, emptyPhysicalArmor())
      expect(result.final, key).toBe(physicalTotal(def.physical!))
    }
  })

  it('a pierce preset is reduced more by pierce armour than by slash armour', () => {
    const piercePreset = Object.values(WEAPON_PRESETS).find(
      (def) => def.physical && def.physical.pierce > 0,
    )!
    const split = piercePreset.physical!
    const pierceArmor = {
      flat: { blunt: 0, pierce: 5, slash: 0 },
      percent: { blunt: 0, pierce: 0, slash: 0 },
    }
    const slashArmor = {
      flat: { blunt: 0, pierce: 0, slash: 5 },
      percent: { blunt: 0, pierce: 0, slash: 0 },
    }
    expect(resolvePhysicalDamage(split, pierceArmor).final)
      .toBeLessThan(resolvePhysicalDamage(split, slashArmor).final)
  })

  it('leaves non-physical presets on the scalar path', () => {
    for (const key of ['grenadeLauncher', 'flareGun', 'plasmaCarbine', 'fireStaff']) {
      expect(WEAPON_PRESETS[key].physical, key).toBeUndefined()
    }
  })

  it('the authoritative rule keeps the per-pellet split unscaled', () => {
    const rule = getAuthoritativeWeaponRule('shotgun')!
    const preset = WEAPON_PRESETS.shotgun
    // `damage` is scaled by pellets for the server's scalar path; the split is
    // per-pellet because the client fires one `applyDamage` per pellet.
    expect(rule.damage).toBe(preset.damage * (preset.pellets ?? 1))
    expect(rule.physical!.pierce).toBe(preset.damage)
  })
})