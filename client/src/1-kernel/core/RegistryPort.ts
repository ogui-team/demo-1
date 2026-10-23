// Sprint 1 — c11 RegistryPort (consolidated with RegistryPort2, CQRS read+write)
export interface RegistryPort { add(name: string): void; list(): string[]; }
