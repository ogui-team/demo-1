// Sprint 1 — c11 RegistryPort (consolidated with RegistryPort2, CQRS read+write)
// Sprint 3 — dependency inversion target for EngineRuntimeApi
import type { SystemRegistryDiagnostics } from '../kernel/SystemRegistry';

export interface RegistryPort {
  add(name: string): void;
  list(): string[];
  get<T = unknown>(name: string): T | undefined;
  getSystem<T = unknown>(name: string): T | null;
  getSystemIds(): string[];
  register<T = unknown>(name: string, system: T, phaseId?: string | null, force?: boolean): void;
  getPhaseOwner(name: string): string | null;
  removePhase(phaseId: string): void;
  getDiagnostics(): SystemRegistryDiagnostics;
}
