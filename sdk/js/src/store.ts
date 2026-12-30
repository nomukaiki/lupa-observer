const PREFIX = "lupa.";

/**
 * Small values kept between visits. Falls back to this page's memory when the
 * site asked for that, or when the browser blocks storage.
 */
export class Store {
  private readonly memory = new Map<string, string>();
  private readonly persistent: boolean;

  constructor(persistent: boolean) {
    this.persistent = persistent;
  }

  get(key: string): string | null {
    if (this.persistent) {
      try {
        return localStorage.getItem(PREFIX + key);
      } catch {
        // Blocked: use memory.
      }
    }
    return this.memory.get(key) ?? null;
  }

  /** Whether the next page load will find it: not when the browser blocks storage. */
  keeps(key: string): boolean {
    try {
      return this.persistent && localStorage.getItem(PREFIX + key) !== null;
    } catch {
      return false;
    }
  }

  set(key: string, value: string): void {
    if (this.persistent) {
      try {
        localStorage.setItem(PREFIX + key, value);
        return;
      } catch {
        // Blocked or full: use memory.
      }
    }
    this.memory.set(key, value);
  }

  remove(key: string): void {
    this.memory.delete(key);
    try {
      localStorage.removeItem(PREFIX + key);
    } catch {
      // Blocked: there is nothing to remove.
    }
  }
}
