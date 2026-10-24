// Sprint 1 — c11 RegistryPort (consolidated with RegistryPort2, CQRS read+write)
// Sprint 3 — dependency inversion target for EngineRuntimeApi
// Sprint 4 — Interface Segregation: query vs admin split

/** Read/query port for standard runtime consumers. No mutation surface. */
export interface RegistryPort {
  hasSystem(name: string): boolean;
  get<T = unknown>(name: string): T | undefined;
  getSystem<T = unknown>(name: string): T | null;
  getSystemIds(): string[];
  getPhaseOwner(name: string): string | null;
  getDiagnostics(): Record<string, unknown>;
}

/** Admin/lifecycle port for composition roots and PublicSystemRegistry.
 *  Extends RegistryPort with mutation methods.
 */
export interface RegistryAdminPort extends RegistryPort {
  add(name: string): void;
  list(): string[];
  register<T = unknown>(name: string, system: T, phaseId?: string | null, force?: boolean): void;
  unregister(name: string): boolean;
  removePhase(phaseId: string): void;
  getAllSystems(): Map<string, unknown>;
}
