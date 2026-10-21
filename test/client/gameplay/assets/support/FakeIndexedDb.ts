/**
 * A minimal, honest stand-in for IndexedDB.
 *
 * WHY A STUB AND NOT `fake-indexeddb`
 * -----------------------------------
 * The point of the IndexedDB backend is that its CODE PATH runs — the object
 * stores are created, the transactions commit, the records come back. A stub
 * that implements the handful of calls the backend makes proves exactly that,
 * and it proves it inside this repository's own test run with no new
 * dependency. A stub that is too forgiving would prove nothing, so this one
 * throws on any call the backend does not make: an unexpected call is a bug
 * in the backend, and the test should say so.
 *
 * IT IS NOT A REAL DATABASE. It has no persistence, no transactions that roll
 * back, and no indexing. It is a TEST DOUBLE for the shape the backend uses.
 */

type Handler = ((event?: unknown) => void) | null;

class FakeRequest<T = unknown> {
  onsuccess: Handler = null;
  onerror: Handler = null;
  result!: T;
  error: unknown = null;

  constructor(private readonly produce: () => T) {
    // Asynchronous on purpose: the backend assigns `onsuccess` AFTER the call
    // that creates the request, so a synchronous resolution would resolve a
    // promise nobody is listening to yet.
    setTimeout(() => {
      try {
        this.result = this.produce();
        this.onsuccess?.();
      } catch (error) {
        this.error = error;
        this.onerror?.();
      }
    }, 0);
  }
}

class FakeObjectStore {
  private readonly records = new Map<string, unknown>();

  constructor(private readonly name: string) {}

  get(key: string): FakeRequest<unknown> {
    return new FakeRequest(() => this.records.get(String(key)));
  }

  put(value: unknown, key: string): FakeRequest<unknown> {
    return new FakeRequest(() => {
      this.records.set(String(key), value);
      return key;
    });
  }

  delete(key: string): FakeRequest<unknown> {
    return new FakeRequest(() => {
      this.records.delete(String(key));
      return undefined;
    });
  }

  clear(): FakeRequest<unknown> {
    return new FakeRequest(() => {
      this.records.clear();
      return undefined;
    });
  }

  getAll(): FakeRequest<unknown[]> {
    return new FakeRequest(() => [...this.records.values()]);
  }

  getAllKeys(): FakeRequest<string[]> {
    return new FakeRequest(() => [...this.records.keys()]);
  }

  /** The store's own name — used only to make an unexpected store loud. */
  get storeName(): string {
    return this.name;
  }
}

class FakeTransaction {
  oncomplete: Handler = null;
  onerror: Handler = null;
  onabort: Handler = null;
  error: unknown = null;

  constructor(private readonly stores: Map<string, FakeObjectStore>) {
    setTimeout(() => {
      this.oncomplete?.();
    }, 1);
  }

  objectStore(name: string): FakeObjectStore {
    const store = this.stores.get(name);
    if (!store) {
      throw new Error(`[FakeIndexedDb] No object store named '${name}'.`);
    }
    return store;
  }
}

class FakeDatabase {
  readonly objectStoreNames: { contains: (name: string) => boolean; length: number };

  constructor(readonly stores: Map<string, FakeObjectStore>) {
    this.objectStoreNames = {
      contains: (name: string) => stores.has(name),
      get length() {
        return stores.size;
      },
    };
  }

  createObjectStore(name: string): FakeObjectStore {
    const store = new FakeObjectStore(name);
    this.stores.set(name, store);
    return store;
  }

  transaction(storeNames: string | string[], _mode?: string): FakeTransaction {
    const names = Array.isArray(storeNames) ? storeNames : [storeNames];
    const selected = new Map<string, FakeObjectStore>();
    for (const name of names) {
      const store = this.stores.get(name);
      if (!store) {
        throw new Error(`[FakeIndexedDb] No object store named '${name}'.`);
      }
      selected.set(name, store);
    }
    return new FakeTransaction(selected);
  }
}

/**
 * A factory that behaves like `globalThis.indexedDB`.
 *
 * `open` fires `onupgradeneeded` first (so the backend creates its stores)
 * and then `onsuccess`, which is the order a real database uses.
 */
export class FakeIndexedDbFactory {
  readonly databases = new Map<string, Map<string, FakeObjectStore>>();
  openCount = 0;

  open(name: string, _version: number): any {
    this.openCount += 1;
    const request: any = {
      onsuccess: null,
      onerror: null,
      onupgradeneeded: null,
      onblocked: null,
      result: null as FakeDatabase | null,
      error: null,
    };

    setTimeout(() => {
      let stores = this.databases.get(name);
      if (!stores) {
        stores = new Map<string, FakeObjectStore>();
        this.databases.set(name, stores);
      }
      const database = new FakeDatabase(stores);
      request.result = database;
      request.onupgradeneeded?.();
      request.onsuccess?.();
    }, 0);

    return request;
  }
}

/**
 * A factory that always fails, so the fallback path can be exercised.
 */
export class FailingIndexedDbFactory {
  open(_name: string, _version: number): any {
    const request: any = {
      onsuccess: null,
      onerror: null,
      onupgradeneeded: null,
      onblocked: null,
      result: null,
      error: new Error('[FakeIndexedDb] open refused'),
    };
    setTimeout(() => {
      request.onerror?.();
    }, 0);
    return request;
  }
}
