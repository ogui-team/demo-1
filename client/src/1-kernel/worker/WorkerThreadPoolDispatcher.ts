// File: client/src/1-kernel/worker/WorkerThreadPoolDispatcher.ts
// Phase 4 — Worker Thread Pool, Bump Allocator & Kernel Metrics Profiler.
//
// Dispatcher für rechenintensive Aufgaben (Terrain-Mesh, Pathfinding, Wavelets)
// verteilt auf Web-Worker-Threads. Nutzt Transferables / SharedArrayBuffer für
// allokationsfreie Datenübertragung. Keine DOM-Abhängigkeit: der
// Worker-Konstruktor wird injiziert (testbar ohne Browser).
//
// Design rules:
//  - Data-driven only: reine Task-Queues + Worker-Handle, keine DOM/UI-Imports.
//  - Deterministisch: gleiche Task-Eingabe → gleiche Ergebnisse (Worker sind
//    reine Funktionen über ihre Input-Buffers).
//  - Prioritäts-Warteschlange (Array + Splice); niedrigere priority-Zahl zuerst.
//  - Heartbeat-Überwachung pro Worker mit automatischem Failover (Task wird
//    bei toten Workern neu in die Queue gestellt).
//  - Maximale Task-Lebensdauer (maxTaskAgeMs) verhindert hängende Tasks.

export type WorkerId = number;
export type TaskId = number;

export interface Task<Input, _Output> {
  readonly id: TaskId;
  readonly kind: string; // 'terrain_mesh' | 'pathfinding' | 'wavelets' | …
  readonly input: Input;
  readonly transferables?: ArrayBufferLike[]; // Transferable-Objekte (Zero-Copy)
  readonly priority: number; // 0 = hoch, größer = niedriger
  readonly enqueuedAtMs: number;
  readonly maxAgeMs?: number; // Task gilt nach dieser Zeit als verloren
}

export interface TaskResult<Output> {
  readonly taskId: TaskId;
  readonly output: Output;
  readonly durationMs: number;
  readonly workerId: WorkerId;
}

export interface WorkerStats {
  id: WorkerId;
  tasksCompleted: number;
  tasksFailed: number;
  totalTaskTimeMs: number;
  lastHeartbeatMs: number | null;
  alive: boolean;
}

export interface WorkerConstructor {
  new (scriptUrl: string): WorkerLike;
}

export interface WorkerLike {
  postMessage(message: unknown, transfer?: ArrayBufferLike[]): void;
  terminate(): void;
  addEventListener(type: string, listener: (event: unknown) => void): void;
  removeEventListener(type: string, listener: (event: unknown) => void): void;
}

/**
 * Multi-threaded Worker Dispatcher.
 *
 * Verwendet ein Worker-Pool mit fester Größe. Tasks werden in einer
 * Prioritäts-Warteschlange gesammelt und an den ersten freien, lebenden Worker
 * verteilt. Jeder Task wartet auf ein Ergebnis (Promise). Bei Worker-Ausfall
 * (kein Heartbeat innerhalb 3× heartbeatIntervalMs oder explizitem Fehler)
 * wird der Task abgelehnt (der Aufrufer enqueuet neu).
 */
export class WorkerThreadPoolDispatcher<Input, Output> {
  private readonly workers: WorkerLike[] = [];
  private readonly workerToId = new Map<WorkerLike, WorkerId>();
  private readonly workerStats = new Map<WorkerId, WorkerStats>();
  private readonly taskQueue: Task<Input, Output>[] = [];
  private readonly pending = new Map<TaskId, {
    resolve: (value: TaskResult<Output>) => void;
    reject: (reason: unknown) => void;
    enqueuedAtMs: number;
    maxAgeMs?: number | undefined;
    workerId: WorkerId | null;
  }>();

  private _nextTaskId = 1;
  private _nextWorkerId = 1;
  private _heartbeatInterval: ReturnType<typeof setInterval> | null = null;
  private readonly heartbeatIntervalMs: number;
  private readonly defaultMaxTaskAgeMs: number;

  constructor(
    workerCount: number,
    workerCtor: WorkerConstructor,
    scriptUrl: string,
    options: {
      heartbeatIntervalMs?: number;
      maxTaskAgeMs?: number;
    } = {},
  ) {
    if (!Number.isInteger(workerCount) || workerCount < 1) {
      throw new RangeError('WorkerThreadPoolDispatcher: workerCount must be >= 1');
    }
    this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? 1000;
    this.defaultMaxTaskAgeMs = options.maxTaskAgeMs ?? 30000;

    for (let i = 0; i < workerCount; i += 1) {
      const worker = new workerCtor(scriptUrl);
      const id = this._nextWorkerId++;
      this.workers.push(worker);
      this.workerToId.set(worker, id);
      this.workerStats.set(id, {
        id,
        tasksCompleted: 0,
        tasksFailed: 0,
        totalTaskTimeMs: 0,
        lastHeartbeatMs: null,
        alive: true,
      });
      worker.addEventListener('message', (event: unknown) =>
        this._onWorkerMessage(id, event),
      );
      worker.addEventListener('error', () => this._onWorkerError(id));
    }

    if (typeof setInterval !== 'undefined') {
      this._heartbeatInterval = setInterval(
        () => this._tickHeartbeat(),
        this.heartbeatIntervalMs,
      );
    }
  }

  /** Anzahl der Worker im Pool. */
  get workerCount(): number {
    return this.workers.length;
  }

  /** Tasks aktuell in der Warteschlange (noch nicht verarbeitet). */
  get queuedTaskCount(): number {
    return this.taskQueue.length;
  }

  /** Tasks aktuell in Bearbeitung (an Worker gesendet, Ergebnis ausstehend). */
  get inFlightTaskCount(): number {
    return this.pending.size;
  }

  /** Statistik aller Worker (readonly-Kopie). */
  get stats(): ReadonlyArray<WorkerStats> {
    return [...this.workerStats.values()].map((s) => ({ ...s }));
  }

  /**
   * Enqueue a task. Returns a Promise that resolves with the TaskResult when
   * a worker completes it, or rejects on failure/timeout.
   */
  enqueue(task: Omit<Task<Input, Output>, 'id' | 'enqueuedAtMs'>): Promise<TaskResult<Output>> {
    const id = this._nextTaskId++;
    const now = Date.now();
    const fullTask: Task<Input, Output> = {
      ...task,
      id,
      enqueuedAtMs: now,
      maxAgeMs: task.maxAgeMs ?? this.defaultMaxTaskAgeMs,
    };

    // Priority-Insertion: niedrigere priority-Zahl zuerst.
    let insertAt = this.taskQueue.length;
    for (let i = 0; i < this.taskQueue.length; i += 1) {
      if (this.taskQueue[i].priority > fullTask.priority) {
        insertAt = i;
        break;
      }
    }
    this.taskQueue.splice(insertAt, 0, fullTask);

    const promise = new Promise<TaskResult<Output>>((resolve, reject) => {
      this.pending.set(id, {
        resolve,
        reject,
        enqueuedAtMs: now,
        maxAgeMs: fullTask.maxAgeMs,
        workerId: null,
      });
    });

    this._dispatch();
    return promise;
  }

  /** Manuell einen Heartbeat für einen Worker senden (wird vom Worker beantwortet). */
  heartbeat(workerId: WorkerId): void {
    const stats = this.workerStats.get(workerId);
    if (stats) {
      stats.lastHeartbeatMs = Date.now();
      stats.alive = true;
    }
  }

  /** Einen Worker gezielt als tot markieren (Failover-Test). */
  markWorkerDead(workerId: WorkerId): void {
    const stats = this.workerStats.get(workerId);
    if (stats) {
      stats.alive = false;
      this.workerBusy.delete(workerId);
      for (const [taskId, entry] of this.pending) {
        if (entry.workerId === workerId) {
          entry.reject(new Error(`WorkerThreadPoolDispatcher: worker ${workerId} marked dead`));
          this.pending.delete(taskId);
        }
      }
      this._dispatch();
    }
  }

  /** Alle Worker beenden und Heartbeat stoppen. */
  shutdown(): void {
    if (this._heartbeatInterval !== null) {
      clearInterval(this._heartbeatInterval);
      this._heartbeatInterval = null;
    }
    for (const worker of this.workers) {
      worker.terminate();
    }
    for (const [, entry] of this.pending) {
      entry.reject(new Error('WorkerThreadPoolDispatcher: shutdown'));
    }
    this.pending.clear();
    this.taskQueue.length = 0;
  }

  // ─── internals ───────────────────────────────────────────────────

  private _dispatch(): void {
    // Versuche, wartende Tasks an freie (lebende) Worker zu verteilen.
    let qi = 0;
    while (qi < this.taskQueue.length) {
      const task = this.taskQueue[qi];
      const now = Date.now();
      if (now - task.enqueuedAtMs > task.maxAgeMs!) {
        this.taskQueue.splice(qi, 1);
        const entry = this.pending.get(task.id);
        if (entry) {
          entry.reject(
            new Error(
              `WorkerThreadPoolDispatcher: task ${task.id} expired (maxAge ${task.maxAgeMs}ms)`,
            ),
          );
          this.pending.delete(task.id);
        }
        continue;
      }

      // Finde ersten freien, lebenden Worker.
      let chosen: WorkerId | null = null;
      for (const worker of this.workers) {
        const id = this.workerToId.get(worker);
        if (id === undefined) continue;
        if (this.workerBusy.has(id)) continue;
        const stats = this.workerStats.get(id);
        if (stats && stats.alive) {
          chosen = id;
          break;
        }
      }

      if (chosen === null) break; // kein Worker verfügbar

      this.taskQueue.splice(qi, 1);
      const entry = this.pending.get(task.id);
      if (!entry) continue;
      entry.workerId = chosen;
      this.workerBusy.add(chosen);

      const worker = this.workers.find((w) => this.workerToId.get(w) === chosen)!;
      worker.postMessage(task, task.transferables);
      qi = 0; // von vorne prüfen, da sich Queue geändert hat
    }
  }

  private readonly workerBusy = new Set<WorkerId>();

  private _onWorkerMessage(workerId: WorkerId, event: unknown): void {
    const msg = event as { data?: unknown };
    const data = msg?.data as {
      taskId?: TaskId;
      output?: Output;
      error?: string;
      durationMs?: number;
      heartbeat?: boolean;
    } | undefined;
    if (!data) return;

    // Heartbeat-Antwort vom Worker.
    if (data.heartbeat) {
      this.heartbeat(workerId);
      return;
    }

    const taskId = data.taskId;
    if (taskId === undefined) return;

    const entry = this.pending.get(taskId);
    if (!entry) return; // unbekannt / bereits aufgelöst

    this.workerBusy.delete(workerId);
    const stats = this.workerStats.get(workerId);
    if (stats) {
      stats.tasksCompleted += 1;
      stats.totalTaskTimeMs += data.durationMs ?? 0;
    }

    // Worker meldete einen Fehler → Task ablehnen (Failover).
    if (data.error) {
      this.pending.delete(taskId);
      entry.reject(new Error(`WorkerThreadPoolDispatcher: worker ${workerId} error: ${data.error}`));
      this._dispatch();
      return;
    }

    const result: TaskResult<Output> = {
      taskId,
      output: data.output as Output,
      durationMs: data.durationMs ?? 0,
      workerId,
    };

    this.pending.delete(taskId);
    entry.resolve(result);

    // Nächste Tasks verteilen (ein Worker wurde frei).
    this._dispatch();
  }

  private _onWorkerError(workerId: WorkerId): void {
    const stats = this.workerStats.get(workerId);
    if (stats) {
      stats.alive = false;
      stats.tasksFailed += 1;
    }
    this.workerBusy.delete(workerId);

    // Alle Tasks, die an diesen Worker gebunden waren, ablehnen (Failover).
    for (const [taskId, entry] of this.pending) {
      if (entry.workerId === workerId) {
        entry.reject(new Error(`WorkerThreadPoolDispatcher: worker ${workerId} failed`));
        this.pending.delete(taskId);
      }
    }
    this._dispatch();
  }

  private _tickHeartbeat(): void {
    const now = Date.now();
    for (const [_id, stats] of this.workerStats) {
      if (
        stats.lastHeartbeatMs === null ||
        now - stats.lastHeartbeatMs > this.heartbeatIntervalMs * 3
      ) {
        stats.alive = false;
      }
    }
    // Tasks an toten Workers ablehnen und abgelaufene Tasks ablehnen (Failover).
    for (const [taskId, entry] of this.pending) {
      if (entry.workerId !== null) {
        // Zuerst: abgelaufene Tasks ablehnen.
        if (now - entry.enqueuedAtMs > entry.maxAgeMs!) {
          entry.reject(
            new Error(
              `WorkerThreadPoolDispatcher: task ${taskId} expired (maxAge ${entry.maxAgeMs}ms)`,
            ),
          );
          this.pending.delete(taskId);
          this.workerBusy.delete(entry.workerId);
          continue;
        }
        const stats = this.workerStats.get(entry.workerId);
        if (stats && !stats.alive) {
          entry.reject(
            new Error(`WorkerThreadPoolDispatcher: worker ${entry.workerId} dead`),
          );
          this.pending.delete(taskId);
        }
      }
    }
    this._dispatch();
  }
}
