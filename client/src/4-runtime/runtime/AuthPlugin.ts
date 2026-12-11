import type {
  AuthProvider,
  AuthSnapshot,
  AuthState,
  AuthStatus,
  GamePlugin,
  IAuthManager,
  IProfileService,
  OpaqueUserIdentity,
  PluginInitContext,
  UserProfile,
} from '@shared/contracts';
import { setFrontierCharacterLocked } from '../ui/AureliaAttributeAllocator';

const AUTH_MANAGER_SERVICE_ID = 'auth.manager';
const PROFILE_SERVICE_ID = 'profile.service';

/**
 * Client boot phases for the AUTH SEGMENT of boot (S2-T2). The rest of the
 * ticket's chain — WS_CONNECTING → JOIN_ACKED → HYDRATING → WORLD_READY →
 * RUNNING → DISCONNECTED — already lives where it belongs: MultiplayerClient
 * lifecycle events (`networkLifecycle` states) and the join coordinators.
 * One mega-machine spanning menu, socket and world would be a second owner
 * of transitions those subsystems already emit; this phase covers exactly
 * BOOT → AUTH_CHECKING → AUTH_REQUIRED | AUTH_READY, which is the segment
 * this service owns. Illegal transitions throw, mirroring `AuthState`.
 */
export type ClientBootPhase = 'BOOT' | 'AUTH_CHECKING' | 'AUTH_REQUIRED' | 'AUTH_READY';

const BOOT_PHASE_TRANSITIONS: Record<ClientBootPhase, ReadonlyArray<ClientBootPhase>> = {
  BOOT: ['AUTH_CHECKING', 'AUTH_READY'],
  AUTH_CHECKING: ['AUTH_REQUIRED', 'AUTH_READY'],
  AUTH_REQUIRED: ['AUTH_READY'],
  AUTH_READY: ['AUTH_CHECKING', 'AUTH_READY'],
};

const GUEST_ID_STORAGE_KEY = 'sdk.auth.guestId';
const PROFILE_STORAGE_KEY = 'sdk.auth.profile';
const JWT_STORAGE_KEY = 'sdk.auth.jwt';

interface OAuthCallbackResponse {
  ok: boolean;
  provider?: AuthProvider;
  created?: boolean;
  identitySnapshot?: OpaqueUserIdentity;
  gameApiJwt?: string;
  sessionId?: string | null;
  error?: string;
}

class AuthService implements IAuthManager {
  readonly id = AUTH_MANAGER_SERVICE_ID;

  private status: AuthStatus = {
    state: 'ANONYMOUS',
    provider: null,
    locked: false,
    updatedAt: Date.now(),
  };

  private identity: OpaqueUserIdentity | null = null;
  private profile: UserProfile | null = null;
  private readonly listeners = new Set<(snapshot: AuthSnapshot) => void>();
  private readonly waiters = new Set<(snapshot: AuthSnapshot) => void>();
  private bootPhase: ClientBootPhase = 'BOOT';
  private readonly bootPhaseListeners = new Set<(phase: ClientBootPhase) => void>();
  private initializePromise: Promise<void> | null = null;

  constructor(private readonly context: PluginInitContext) {}

  getBootPhase(): ClientBootPhase {
    return this.bootPhase;
  }

  onBootPhaseChanged(handler: (phase: ClientBootPhase) => void): () => void {
    this.bootPhaseListeners.add(handler);
    handler(this.bootPhase);
    return () => {
      this.bootPhaseListeners.delete(handler);
    };
  }

  private setBootPhase(next: ClientBootPhase): void {
    if (next === this.bootPhase) return;
    if (!BOOT_PHASE_TRANSITIONS[this.bootPhase].includes(next)) {
      throw new Error(`Illegal boot phase transition: ${this.bootPhase} -> ${next}`);
    }
    this.bootPhase = next;
    for (const listener of this.bootPhaseListeners) {
      listener(next);
    }
  }

  initialize(): Promise<void> {
    if (this.initializePromise) return this.initializePromise;
    this.initializePromise = this.initializeOnce();
    return this.initializePromise;
  }

  private async initializeOnce(): Promise<void> {
    const profileFromStorage = this.readProfileFromStorage();
    const jwt = this.readJwtFromStorage();

    // JWT/session artifacts are only consumed by the auth module.
    // Runtime and kernel only ever see opaque identity metadata.
    if (profileFromStorage && jwt) {
      // A cached session is a CLAIM, not a fact: the previous behaviour
      // settled AUTHENTICATED from localStorage alone, so an expired token
      // rode into the WebSocket handshake and came back as a rejection the
      // player could neither see nor act on. Validate against the server
      // first (`POST /auth/refresh` mints-or-401s); the auth lock stays
      // unsettled until it answers, which is what `waitForLock` is for.
      this.setBootPhase('AUTH_CHECKING');
      await this.validateStoredSession(jwt, profileFromStorage);
      return;
    }

    this.ensureGuestIdentity('Initialized guest identity');
  }

  /**
   * Settle a cached account session against the server.
   *
   *  - 200: trust the SERVER's snapshot (new JWT persisted, identity from
   *    the response, not from the cache that asked to be trusted).
   *  - 401: the stored credential is dead. Clear jwt+profile immediately
   *    and fall back to a clean guest — carrying a stale `usr_…` identity
   *    forward would file the player under an account they no longer hold.
   *  - anything else (offline, 5xx, non-JSON from a wrong-origin fallback):
   *    keep the cached session. Absence of an answer is not an answer;
   *    the WebSocket handshake's own AUTH_EXPIRED path remains the net.
   */
  private async validateStoredSession(jwt: string, cachedProfile: UserProfile): Promise<void> {
    const fallbackToCache = (reason: string): void => {
      console.warn(`[AuthPlugin] Stored-session validation inconclusive (${reason}); keeping cached identity.`);
      this.setAuthenticated(cachedProfile, 'Stored session kept (server unreachable during validation)');
    };

    try {
      const baseUrl = this.resolveAuthHttpBaseUrl();
      if (!baseUrl || typeof window === 'undefined') {
        fallbackToCache('no auth base URL');
        return;
      }
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 2500);
      let response: Response;
      try {
        response = await fetch(`${baseUrl}/auth/refresh`, {
          method: 'POST',
          credentials: 'include',
          headers: { Authorization: `Bearer ${jwt}` },
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timeoutId);
      }

      // `historyApiFallback` serves index.html with HTTP 200 for unknown
      // paths, so content-type is the only honest gate (see
      // `refreshCharacterLock` for the same rule).
      const contentType = response.headers.get('content-type') ?? '';
      if (!contentType.includes('application/json')) {
        fallbackToCache(`non-JSON response (status ${response.status})`);
        return;
      }

      if (response.status === 401) {
        this.clearStoredAuthArtifacts();
        this.setBootPhase('AUTH_REQUIRED');
        this.ensureGuestIdentity('Stored session rejected by server (401); cleared to guest');
        return;
      }
      if (!response.ok) {
        fallbackToCache(`unexpected status ${response.status}`);
        return;
      }

      const body = await response.json() as {
        ok?: boolean;
        gameApiJwt?: string;
        identitySnapshot?: { userId?: string; isGuest?: boolean; permissions?: string[]; provider?: string } | null;
      };
      const snapshot = body.identitySnapshot;
      if (!body.ok || typeof body.gameApiJwt !== 'string' || !body.gameApiJwt || !snapshot || typeof snapshot.userId !== 'string' || !snapshot.userId) {
        fallbackToCache('malformed refresh response');
        return;
      }

      this.persistJwt(body.gameApiJwt);
      const provider: AuthProvider =
        snapshot.provider === 'google' || snapshot.provider === 'discord' ? snapshot.provider : cachedProfile.provider;
      const profile: UserProfile = {
        userId: snapshot.userId,
        provider,
        displayName: cachedProfile.displayName,
        avatarUrl: cachedProfile.avatarUrl,
        isGuest: snapshot.isGuest !== false,
        permissions: Array.isArray(snapshot.permissions)
          ? snapshot.permissions.filter((permission): permission is string => typeof permission === 'string')
          : cachedProfile.permissions,
        progressionSummary: cachedProfile.progressionSummary,
      };
      this.persistProfile(profile);
      this.setAuthenticated(profile, 'Validated stored session against server');
    } catch (error) {
      fallbackToCache(error instanceof Error ? error.message : 'network failure');
    }
  }

  async login(provider: AuthProvider): Promise<boolean> {
    if (provider === 'guest') {
      this.ensureGuestIdentity('Guest login requested');
      return true;
    }

    // Real OAuth: redirect the browser to the server-side initiate route.
    // The server will redirect to the provider, receive the code, exchange it,
    // create a session, and redirect back to /?auth_jwt=<token>.
    if (typeof window !== 'undefined') {
      const base = this.resolveAuthHttpBaseUrl();
      window.location.href = `${base}/auth/${provider}`;
    }

    // Return false so the caller knows the flow is async (page will reload).
    return false;
  }

  async logout(): Promise<boolean> {
    try {
      await fetch(`${this.resolveAuthHttpBaseUrl()}/auth/logout`, {
        method: 'POST',
        credentials: 'include',
      });
    } catch {
      // Keep local logout deterministic even if backend is unavailable.
    }
    this.clearStoredAuthArtifacts();
    this.ensureGuestIdentity('Logged out to guest profile');
    return true;
  }

  applyServerIdentitySnapshot(snapshot: OpaqueUserIdentity, provider: AuthProvider | null = null): void {
    const nextProvider = provider ?? (snapshot.isGuest ? 'guest' : this.status.provider ?? 'google');
    const profile: UserProfile = {
      userId: snapshot.userId,
      provider: nextProvider,
      displayName: snapshot.userId,
      isGuest: snapshot.isGuest,
      permissions: [...snapshot.permissions],
    };
    this.persistProfile(profile);
    this.setAuthenticated(profile, 'Applied authoritative identity snapshot from server');
  }

  getProfile(): UserProfile | null {
    return this.profile;
  }

  getStatus(): AuthStatus {
    return { ...this.status };
  }

  getIdentity(): OpaqueUserIdentity | null {
    if (!this.identity) {
      return null;
    }
    return {
      userId: this.identity.userId,
      isGuest: this.identity.isGuest,
      permissions: [...this.identity.permissions],
    };
  }

  isLocked(): boolean {
    return this.status.locked;
  }

  async waitForLock(timeoutMs = 3000): Promise<AuthSnapshot> {
    if (this.status.locked) {
      return this.snapshot();
    }

    return new Promise<AuthSnapshot>((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.waiters.delete(onLocked);
        reject(new Error('Auth lock timed out before initialization completed'));
      }, Math.max(1, timeoutMs));

      const onLocked = (snapshot: AuthSnapshot) => {
        if (!snapshot.status.locked) {
          return;
        }
        clearTimeout(timeout);
        this.waiters.delete(onLocked);
        resolve(snapshot);
      };

      this.waiters.add(onLocked);
    });
  }

  onStatusChanged(handler: (snapshot: AuthSnapshot) => void): () => void {
    this.listeners.add(handler);
    handler(this.snapshot());
    return () => {
      this.listeners.delete(handler);
    };
  }

  dispose(): void {
    this.listeners.clear();
    this.waiters.clear();
    this.bootPhaseListeners.clear();
  }

  private ensureGuestIdentity(reason: string): void {
    const guestId = this.getOrCreateGuestId();
    const profile: UserProfile = {
      userId: guestId,
      provider: 'guest',
      displayName: `Guest-${guestId.slice(-6)}`,
      isGuest: true,
      permissions: ['play'],
      progressionSummary: {
        level: 1,
      },
    };

    this.persistProfile(profile);
    this.setAuthenticated(profile, reason);
  }

  private setAuthenticated(profile: UserProfile, reason: string): void {
    this.profile = profile;
    this.identity = {
      userId: profile.userId,
      isGuest: profile.isGuest,
      permissions: [...profile.permissions],
    };

    this.transition('AUTHENTICATED', profile.provider, true, reason);
    this.setBootPhase('AUTH_READY');
  }

  private transition(state: AuthState, provider: AuthProvider | null, locked: boolean, reason: string): void {
    const current = this.status.state;
    const validTransitions: Record<AuthState, ReadonlyArray<AuthState>> = {
      ANONYMOUS: ['AUTHENTICATING', 'AUTHENTICATED'],
      AUTHENTICATING: ['ANONYMOUS', 'AUTHENTICATED'],
      AUTHENTICATED: ['AUTHENTICATING', 'ANONYMOUS', 'AUTHENTICATED'],
    };

    if (!validTransitions[current].includes(state) && current !== state) {
      throw new Error(`Illegal auth transition: ${current} -> ${state}`);
    }

    this.status = {
      state,
      provider,
      locked,
      updatedAt: Date.now(),
      reason,
    };

    const snapshot = this.snapshot();
    this.context.eventBus.emit('auth:changed', {
      status: snapshot.status,
      identity: snapshot.identity,
      profile: snapshot.profile
        ? {
            userId: snapshot.profile.userId,
            provider: snapshot.profile.provider,
            displayName: snapshot.profile.displayName,
            avatarUrl: snapshot.profile.avatarUrl,
            isGuest: snapshot.profile.isGuest,
          }
        : null,
    });

    for (const listener of this.listeners) {
      listener(snapshot);
    }

    for (const waiter of this.waiters) {
      waiter(snapshot);
    }
  }

  private snapshot(): AuthSnapshot {
    return {
      status: { ...this.status },
      identity: this.getIdentity(),
      profile: this.profile
        ? {
            ...this.profile,
            permissions: [...this.profile.permissions],
            progressionSummary: this.profile.progressionSummary
              ? { ...this.profile.progressionSummary }
              : undefined,
          }
        : null,
    };
  }

  private getOrCreateGuestId(): string {
    const existing = this.readLocalStorageValue(GUEST_ID_STORAGE_KEY);
    if (existing && existing.startsWith('guest_')) {
      return existing;
    }

    const generated = `guest_${this.generateStableSuffix()}`;
    this.writeLocalStorageValue(GUEST_ID_STORAGE_KEY, generated);
    return generated;
  }

  private readProfileFromStorage(): UserProfile | null {
    const raw = this.readLocalStorageValue(PROFILE_STORAGE_KEY);
    if (!raw) {
      return null;
    }

    try {
      const parsed = JSON.parse(raw) as Partial<UserProfile>;
      if (!parsed || typeof parsed.userId !== 'string' || typeof parsed.displayName !== 'string') {
        return null;
      }

      const provider: AuthProvider =
        parsed.provider === 'google' || parsed.provider === 'discord' ? parsed.provider : 'guest';

      return {
        userId: parsed.userId,
        provider,
        displayName: parsed.displayName,
        avatarUrl: typeof parsed.avatarUrl === 'string' ? parsed.avatarUrl : undefined,
        isGuest: parsed.isGuest !== false,
        permissions: Array.isArray(parsed.permissions)
          ? parsed.permissions.filter((permission): permission is string => typeof permission === 'string')
          : ['play'],
        progressionSummary:
          parsed.progressionSummary && typeof parsed.progressionSummary === 'object'
            ? { ...parsed.progressionSummary }
            : undefined,
      };
    } catch {
      return null;
    }
  }

  private persistProfile(profile: UserProfile): void {
    this.writeLocalStorageValue(PROFILE_STORAGE_KEY, JSON.stringify(profile));
  }

  private readJwtFromStorage(): string | null {
    return this.readLocalStorageValue(JWT_STORAGE_KEY);
  }

  private persistJwt(token: string): void {
    this.writeLocalStorageValue(JWT_STORAGE_KEY, token);
  }

  private clearStoredAuthArtifacts(): void {
    this.deleteLocalStorageValue(JWT_STORAGE_KEY);
    this.deleteLocalStorageValue(PROFILE_STORAGE_KEY);
  }

  private readLocalStorageValue(key: string): string | null {
    if (typeof window === 'undefined' || !window.localStorage) {
      return null;
    }

    try {
      return window.localStorage.getItem(key);
    } catch {
      return null;
    }
  }

  private writeLocalStorageValue(key: string, value: string): void {
    if (typeof window === 'undefined' || !window.localStorage) {
      return;
    }

    try {
      window.localStorage.setItem(key, value);
    } catch {
      // Ignore storage failures in restricted environments.
    }
  }

  private deleteLocalStorageValue(key: string): void {
    if (typeof window === 'undefined' || !window.localStorage) {
      return;
    }

    try {
      window.localStorage.removeItem(key);
    } catch {
      // Ignore storage failures in restricted environments.
    }
  }

  private generateStableSuffix(): string {
    const randomPart = Math.random().toString(36).slice(2, 10);
    const timePart = Date.now().toString(36);
    return `${timePart}${randomPart}`;
  }

  private collectOAuthPayload(provider: Extract<AuthProvider, 'google' | 'discord'>): {
    providerUserId: string;
    email: string;
    displayName: string;
  } | null {
    const stableSuffix = this.generateStableSuffix().slice(0, 10);
    const fallbackHandle = `${provider}_player_${stableSuffix}`;
    const configuredHandle = this.readLocalStorageValue(`sdk.auth.${provider}.handle`)?.trim() || '';
    const displayName = configuredHandle || this.profile?.displayName || fallbackHandle;
    const configuredEmail = this.readLocalStorageValue(`sdk.auth.${provider}.email`)?.trim().toLowerCase() || '';
    const email = configuredEmail && configuredEmail.includes('@')
      ? configuredEmail
      : `${fallbackHandle}@example.local`;
    const providerUserId = `${provider}_${email.replace(/[^a-z0-9]/gi, '_')}`;

    return {
      providerUserId,
      email,
      displayName,
    };
  }

  private resolveAuthHttpBaseUrl(): string {
    // 1. Build-time env variable (set in render.yaml / webpack EnvironmentPlugin)
    const fromEnv = (process.env.SERVER_HTTP_URL ?? '').trim();
    if (fromEnv) {
      return fromEnv.replace(/\/$/, '');
    }

    if (typeof window === 'undefined' || typeof window.location === 'undefined') {
      return '';
    }

    // 2. Runtime query override: ?serverHttpUrl=https://...
    try {
      const params = new URLSearchParams(window.location.search);
      const fromQuery = params.get('serverHttpUrl')?.trim();
      if (fromQuery) {
        return fromQuery.replace(/\/$/, '');
      }
    } catch {
      // Fallback to inferred host below.
    }

    // 3. Same host (production: client and server are on the same origin on Render)
    const { protocol, hostname, port } = window.location;
    const isDefaultPort = !port || port === '80' || port === '443';
    if (isDefaultPort) {
      return `${protocol}//${hostname}`.replace(/\/$/, '');
    }

    // 4. Local dev: client on :3000, server on :8080
    return `${protocol}//${hostname}:8080`.replace(/\/$/, '');
  }

  private tryParseOAuthResponse(raw: string): OAuthCallbackResponse {
    try {
      return JSON.parse(raw) as OAuthCallbackResponse;
    } catch {
      return {
        ok: false,
        error: raw.slice(0, 180) || 'OAuth callback returned non-JSON response',
      };
    }
  }

  /**
   * Ask the server whether this player's character has been played, and cache the answer.
   *
   * WHY THIS LIVES HERE
   * -------------------
   * A character is editable until it has been played, and that fact lives on the server. Without
   * this, a fresh browser opens the character screen editable, the player edits, hosts, and gets
   * the server's sheet back — a silent revert on the first launch, fixed only from the second
   * join onward by the coordinator's own refresh. This is what makes the FIRST launch behave.
   *
   * The character screen cannot do this itself: it is a synchronous DOM constructor, and a
   * control whose enabled state depends on a request that has not answered is a control that
   * flickers. So the auth layer asks once the identity is known and the screen reads the cache.
   *
   * NEVER GUESSES, IN EITHER DIRECTION
   * ---------------------------------
   * A failure leaves the cache untouched. Defaulting to "locked" would make the game unplayable
   * for a player who is merely offline, for a reason they can do nothing about and cannot see;
   * defaulting to "unlocked" is the pre-existing behaviour and merely postpones the correction.
   * Absence of an answer is not an answer, and the honest thing to do with it is nothing.
   *
   * `404` IS an answer, though — it means the server has no character for this identity, which is
   * "not locked" and must actively CLEAR the cache. Otherwise a player who signed out and in as
   * somebody else kept a stale lock from the previous identity and got a read-only sheet for a
   * character that does not exist yet.
   *
   * KNOWN LIMIT: a character screen opened DURING the auth window reads the cache before this
   * resolves and opens editable. Closing that needs a subscription the screen can unsubscribe
   * from, which is more machinery than the failure is worth — the worst case is today's
   * behaviour, corrected a moment later by the join path.
   */
  async refreshCharacterLock(): Promise<void> {
    const baseUrl = this.resolveAuthHttpBaseUrl();
    if (!baseUrl || typeof window === 'undefined') return;

    try {
      const response = await fetch(`${baseUrl}/auth/characters`, {
        method: 'GET',
        credentials: 'include',
      });
      // `historyApiFallback` serves index.html with HTTP 200 for every unknown path, so a 200 is
      // not evidence the endpoint exists. Content-type is the only honest gate — and parsing it
      // without checking is how "no character" and "the SPA swallowed my request" end up
      // indistinguishable.
      if (!response.headers.get('content-type')?.includes('application/json')) {
        return;
      }
      if (response.status === 404) {
        setFrontierCharacterLocked(false);
        return;
      }
      if (!response.ok) return;

      const body = await response.json() as { character?: { playedAt?: unknown } | null };
      const playedAt = body.character?.playedAt;
      // `playedAt` is `null` for unplayed. A shape that has never heard of the field is treated
      // as unlocked, because that is what every record written before the field existed means —
      // and refusing to lock over a missing field would make the lock unreleasable.
      setFrontierCharacterLocked(typeof playedAt === 'number');
    } catch (error) {
      // Offline, DNS failure, server restarting. See "NEVER GUESSES": do nothing.
      console.info('[AuthPlugin] Could not read the character lock from the server; leaving it as cached.', error);
    }
  }
}

class ProfileService implements IProfileService {
  readonly id = PROFILE_SERVICE_ID;

  constructor(private readonly auth: AuthService) {}

  async loadProfile(): Promise<UserProfile | null> {
    return this.auth.getProfile();
  }

  async refreshProfile(): Promise<UserProfile | null> {
    return this.auth.getProfile();
  }

  getCachedProfile(): UserProfile | null {
    return this.auth.getProfile();
  }

  dispose(): void {
    // No external resources are held by this scaffold implementation.
  }
}

export class AuthPlugin implements GamePlugin {
  readonly id = 'auth-plugin';
  readonly name = 'Auth Plugin';
  readonly version = '0.3.2';
  readonly description = 'Identity runtime service with guest bootstrap, auth state lock, and opaque kernel metadata.';

  private context: PluginInitContext | null = null;

  init(context: PluginInitContext): void {
    this.context = context;

    const authService = new AuthService(context);
    const profileService = new ProfileService(authService);

    // Pick up JWT returned from OAuth redirect-back (e.g. /?auth_jwt=<token>).
    this.applyJwtFromUrl(authService);

    authService.initialize();

    if (typeof window !== 'undefined') {
      // The character lock refresh is CHAINED onto the auth lock rather than fired beside it, so
      // it runs exactly once, exactly when the identity is settled, and inside the same 3s budget
      // `runAfterAuthLock` already applies before a join. That budget is why this is safe to be
      // here at all: a server that is slow or absent delays the menu by at most what it already
      // delayed it by, and the join proceeds regardless.
      //
      // THE LOCK'S RESOLVED VALUE IS PASSED THROUGH, not discarded. `__authLockReady` is typed
      // and asserted elsewhere as resolving to a defined value, and a bare
      // `.then(() => refresh())` would resolve to `undefined` — silently redefining a global
      // contract to match a new implementation. Nothing in production reads the value, which is
      // exactly why changing it would be invisible until it was not.
      //
      // And it CANNOT REJECT because of the refresh. `refreshCharacterLock` already swallows its
      // own failures; this is the belt to that braces, because a gate that every join waits on
      // rejecting because an optional side-request failed is a new failure mode nobody asked for.
      // The budget was 1ms because settle used to be synchronous (cached
      // profile + JWT → AUTHENTICATED inline). Validation is now async, so
      // the lock waits the same 3s the join path already budgets
      // (`runAfterAuthLock`); validation itself aborts at 2.5s and falls
      // back to the cached identity rather than leaving the lock unsettled.
      (window as unknown as { __authLockReady: Promise<unknown> | null }).__authLockReady = authService.waitForLock(3000).then(async (lock) => {
        try {
          await authService.refreshCharacterLock();
        } catch {
          /* the character lock is an optimisation; the auth lock is not */
        }
        return lock;
      });
      (window as any).__applyServerIdentitySnapshot = (snapshot: OpaqueUserIdentity, provider?: AuthProvider | null) => {
        authService.applyServerIdentitySnapshot(snapshot, provider ?? null);
      };
    }

    context.sdk.registerService(AUTH_MANAGER_SERVICE_ID, authService);
    context.sdk.registerService(PROFILE_SERVICE_ID, profileService);

    context.logger.log('[AuthPlugin] Registered auth and profile services');
  }

  private applyJwtFromUrl(authService: AuthService): void {
    if (typeof window === 'undefined') return;
    try {
      const params = new URLSearchParams(window.location.search);
      const jwt = params.get('auth_jwt');
      const err = params.get('auth_error');

      if (err) {
        console.warn('[AuthPlugin] OAuth error from server:', err);
        // Strip from URL so it doesn't persist on reload.
        params.delete('auth_error');
        const clean = params.toString() ? `?${params.toString()}` : '';
        window.history.replaceState({}, '', `${window.location.pathname}${clean}`);
        return;
      }

      if (!jwt) return;

      // Decode JWT payload (base64url, part 1).
      const parts = jwt.split('.');
      if (parts.length !== 3) return;
      const payload = JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/'))) as {
        sub?: string;
        guest?: boolean;
        permissions?: string[];
        provider?: string;
        sid?: string | null;
      };

      if (!payload.sub) return;

      const provider: AuthProvider =
        payload.provider === 'google' || payload.provider === 'discord' ? payload.provider : 'guest';

      const profile: UserProfile = {
        userId: payload.sub,
        provider,
        displayName: payload.sub,
        isGuest: Boolean(payload.guest),
        permissions: Array.isArray(payload.permissions) ? payload.permissions : ['play'],
      };

      authService['persistJwt'](jwt);
      authService['persistProfile'](profile);
      // Will be applied as part of initialize() which runs after this.
      authService['writeLocalStorageValue'](PROFILE_STORAGE_KEY, JSON.stringify(profile));
      authService['writeLocalStorageValue'](JWT_STORAGE_KEY, jwt);

      // Strip jwt from URL so it doesn't linger in browser history.
      params.delete('auth_jwt');
      const clean = params.toString() ? `?${params.toString()}` : '';
      window.history.replaceState({}, '', `${window.location.pathname}${clean}`);

      console.log(`[AuthPlugin] Applied OAuth return JWT for provider: ${provider}`);
    } catch (e) {
      console.warn('[AuthPlugin] Failed to apply auth_jwt from URL', e);
    }
  }

  dispose(): void {
    if (!this.context) {
      return;
    }

    this.context.sdk.unregisterService(PROFILE_SERVICE_ID);
    this.context.sdk.unregisterService(AUTH_MANAGER_SERVICE_ID);

    if (typeof window !== 'undefined') {
      (window as any).__authLockReady = null;
      (window as any).__applyServerIdentitySnapshot = null;
    }

    this.context = null;
  }
}
