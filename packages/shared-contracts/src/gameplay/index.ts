export * from './archetypes';
export * from './constants';
export * from './entity';
export * from './equipment';
export * from './frontier-archetypes';
export * from './frontier-pack';
// Quests became server-authoritative on 2026-10-02, so the shapes and the
// authored content moved here for the same reason the zone table did: the server
// has to READ them, and a second copy of the definitions on each side is how the
// rules drift apart. `QuestSystem`'s state machine stayed in the client because it
// reads the engine clock — see the header of `quest-contracts.ts`.
export * from './quest-contracts';
export * from './frontier-quests';
// The quest RULES, not just their shapes. One implementation, run by whichever
// owns the session: the server in multiplayer, the client in singleplayer. Two
// authorities must not have two copies of a progression rule — that is how two
// players in one session end up with different quest logs.
export * from './quest-runtime';
export * from './session';
export * from './weapons';
export * from './world-production';