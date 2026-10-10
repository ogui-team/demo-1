/**
 * FrontierQuestRuntime — RE-EXPORT SHELL.
 *
 * The implementation moved to
 * `packages/shared-contracts/src/gameplay/quest-runtime.ts` on 2026-10-02.
 *
 * It was written for the server and lived in `server/src/actor/`, which was
 * correct while the server was the only authority. It stopped being correct the
 * moment singleplayer needed quests too: with the runtime server-only, the quest
 * panel had nothing to render outside a session and honestly said "not in a
 * session". That was true but it was a hole — singleplayer is a mode, not an
 * absence.
 *
 * The fix was not a second state machine. The runtime already had every piece of
 * world access behind an injected port and imported no engine, so it was pure
 * rules — which is exactly what a shared package is for. The server now imports
 * the same file the client does, and the two cannot drift.
 *
 * This shell stays so `GameSession` and its test need no import change.
 */

export {
  FrontierQuestRuntime,
  type FrontierQuestRuntimePorts,
} from '@shared/contracts';