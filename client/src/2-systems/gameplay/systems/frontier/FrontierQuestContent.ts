/**
 * FrontierQuestContent — RE-EXPORT SHELL.
 *
 * The authored quests moved to `packages/shared-contracts/src/gameplay/frontier-quests.ts`
 * on 2026-10-02, when quests became server-authoritative. The server now owns the
 * rules, so the server has to know what the quests ARE; keeping a second copy of
 * this table in the client and a third in the server is precisely the duplication
 * this project keeps paying for elsewhere (the plus-band table, the two item
 * catalogs, the two gold vocabularies).
 *
 * This file stays so that no existing import had to change:
 *   - `test/client/QuestSystem.test.ts`, which asserts every reward id exists in
 *     the client fallback catalog and respects its `maxStack`
 *   - `AureliaEconomyService.ts`, which re-exports `DAILY_WEAPON_STEP_PRICE_GOLD`
 *     because the vendor is where a player asks what the smith wants for it
 *
 * Note the re-export is explicit rather than `export *`. A named list means a new
 * export added to the shared module does not silently appear here, and it keeps
 * the diff of this shell reviewable when the shared module gains something.
 */

export {
  DAILY_WEAPON_STEP_PRICE_GOLD,
  FRONTIER_CLIENT_ENEMY_FAMILIES,
  FRONTIER_DAILY,
  FRONTIER_KILL_LADDER,
  FRONTIER_QUESTS,
  FRONTIER_REFINE_ELIXIR_ID,
  FRONTIER_SERVER_ENEMY_FAMILIES,
  SUNWELL_BOARD_NPC_ID,
  SUNWELL_SMITH_NPC_ID,
  resolveQuestEnemyFamily,
} from '@shared/contracts';