/**
 * 2-systems/gameplay/systems/interaction/GrabRelease.ts
 * Grab/drop state machine with press-edge detection.
 *
 * Used by: Jigsaw (q4_jigsaw) — grab/drop is an explicit state machine.
 */

export type GrabState = 'idle' | 'grabbing' | 'held' | 'releasing';

export interface GrabReleaseConfig {
  /** Whether a held item can be grabbed again without release. Default false. */
  allowReGrab: boolean;
}

export const DEFAULT_GRAB_RELEASE_CONFIG: GrabReleaseConfig = {
  allowReGrab: false,
};

export interface GrabReleaseResult {
  state: GrabState;
  /** True on the frame the grab was pressed (edge). */
  grabPressed: boolean;
  /** True on the frame the grab was released (edge). */
  grabReleased: boolean;
}

export class GrabRelease {
  private readonly config: Required<GrabReleaseConfig>;
  private state: GrabState = 'idle';
  private wasPressed = false;

  constructor(config: GrabReleaseConfig = DEFAULT_GRAB_RELEASE_CONFIG) {
    this.config = { ...DEFAULT_GRAB_RELEASE_CONFIG, ...config };
  }

  /**
   * Update the state machine for one frame.
   * @param pressed Whether the grab button is currently pressed.
   */
  update(pressed: boolean): GrabReleaseResult {
    const grabPressed = pressed && !this.wasPressed;
    const grabReleased = !pressed && this.wasPressed;
    this.wasPressed = pressed;

    let stateChanged = false;

    switch (this.state) {
      case 'idle':
        if (grabPressed) {
          this.state = 'grabbing';
          stateChanged = true;
        }
        break;
      case 'grabbing':
        this.state = 'held';
        stateChanged = true;
        break;
      case 'held':
        if (grabReleased) {
          this.state = 'releasing';
          stateChanged = true;
        }
        break;
      case 'releasing':
        this.state = 'idle';
        stateChanged = true;
        break;
    }

    return {
      state: this.state,
      grabPressed,
      grabReleased,
    };
  }

  getState(): GrabState {
    return this.state;
  }

  isHeld(): boolean {
    return this.state === 'held';
  }

  reset(): void {
    this.state = 'idle';
    this.wasPressed = false;
  }
}
