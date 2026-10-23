// Breaks SkySystem ↔ CameraState cycle — sky owns its own state
export interface SkyStatePort {
  setFogDensity(d: number): void;
  getFogDensity(): number;
}
