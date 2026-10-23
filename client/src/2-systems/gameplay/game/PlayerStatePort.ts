// Breaks PlayerState ↔ ReplicatedPlayerState cycle
export interface PlayerStatePort {
  sync(state: unknown): void;
  getSnapshot(): unknown;
}
