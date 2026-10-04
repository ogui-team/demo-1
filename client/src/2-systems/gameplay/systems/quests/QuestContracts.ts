/**
 * QuestContracts — RE-EXPORT SHELL.
 *
 * The definitions moved to `packages/shared-contracts/src/gameplay/quest-contracts.ts`
 * on 2026-10-02, when quests became server-authoritative: the server adjudicates
 * progress and payout, so both sides need the same shapes and a second copy of
 * them is how the rules drift apart.
 *
 * This file stays so that no existing import had to change. There are four of
 * them and all four would otherwise have been a churn-only edit:
 *   - `QuestSystem.ts` in this directory
 *   - `test/client/QuestSystem.test.ts`
 *   - (transitively) `AureliaEconomyService` and `FrontierLootCatalogSuite`
 *
 * A shell rather than a deletion because `QuestSystem`'s own state machine stayed
 * on the client — it reads the engine clock through the time shim and registers
 * with the system context, neither of which belongs in a contracts package. The
 * split is: shapes and content are shared, behaviour that needs the engine clock
 * is not.
 */

export {
  QUEST_DAILY_PERIOD_MS,
  QUEST_ACTION_OK,
  areObjectivesComplete,
  createInitialQuestProgress,
  questDayIndex,
  questMillisUntilDailyReset,
  questRefusal,
  type KillObjective,
  type QuestActionResult,
  type QuestCadence,
  type QuestDefinition,
  type QuestId,
  type QuestNpcId,
  type QuestObjective,
  type QuestProgress,
  type QuestRejection,
  type QuestReward,
  type QuestRewardItem,
  type QuestState,
  type QuestView,
  type VisitObjective,
} from '@shared/contracts';