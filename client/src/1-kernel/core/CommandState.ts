export type DeepReadonly<T> = {
  readonly [K in keyof T]: T[K] extends Function
    ? T[K]
    : T[K] extends Array<infer U>
    ? ReadonlyArray<DeepReadonly<U>>
    : T[K] extends object
    ? DeepReadonly<T[K]>
    : T[K];
};

export const SYSTEM_TICK_TOKEN = Symbol('CORE_SYSTEM_TICK_TOKEN');

export class HermeticStateStore<TState extends object> {
  private readonly _state: TState;

  constructor(initialState: TState) {
    this._state = initialState;
  }

  public get view(): DeepReadonly<TState> {
    return this._state as DeepReadonly<TState>;
  }

  public getWritableInternalState(token: symbol): TState {
    if (token !== SYSTEM_TICK_TOKEN) {
      throw new Error('Security Violation: Direct state write access denied outside tick execution context.');
    }
    return this._state;
  }
}
