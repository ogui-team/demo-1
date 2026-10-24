// Sprint 4 — SnapshotPort inversion target (lives in 0-foundation per layer order)
// Generic snapshot storage/query port. Network layer depends on this, not concrete storage classes.
export interface SnapshotPort<TRecord = unknown> {
  save(snapshot: TRecord): void;
  filter(predicate: (record: TRecord) => boolean): TRecord[];
}
