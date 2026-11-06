interface StorageLockState {
  activeCreations: number;
  waitingCreations: number;
  configActive: boolean;
  waitingConfig: number;
  waiters: Set<() => void>;
}

export class ArtifactStorageLock {
  private readonly states = new Map<string, StorageLockState>();

  private state(projectId: string): StorageLockState {
    let state = this.states.get(projectId);
    if (!state) {
      state = {
        activeCreations: 0,
        waitingCreations: 0,
        configActive: false,
        waitingConfig: 0,
        waiters: new Set(),
      };
      this.states.set(projectId, state);
    }
    return state;
  }

  private wakeWaiters(projectId: string, state: StorageLockState): void {
    for (const resolve of state.waiters) {
      state.waiters.delete(resolve);
      resolve();
    }
    if (
      state.activeCreations === 0 &&
      state.waitingCreations === 0 &&
      !state.configActive &&
      state.waitingConfig === 0 &&
      state.waiters.size === 0
    ) {
      this.states.delete(projectId);
    }
  }

  async acquireWorkerCreation(projectId: string): Promise<() => void> {
    const state = this.state(projectId);
    state.waitingCreations += 1;
    try {
      while (state.configActive || state.waitingConfig > 0) {
        await new Promise<void>((resolve) => state.waiters.add(resolve));
      }
      state.activeCreations += 1;
    } finally {
      state.waitingCreations -= 1;
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      state.activeCreations -= 1;
      this.wakeWaiters(projectId, state);
    };
  }

  async acquireConfiguration(projectId: string): Promise<() => void> {
    const state = this.state(projectId);
    state.waitingConfig += 1;
    try {
      while (state.configActive || state.activeCreations > 0) {
        await new Promise<void>((resolve) => state.waiters.add(resolve));
      }
      state.configActive = true;
    } finally {
      state.waitingConfig -= 1;
    }

    let released = false;
    return () => {
      if (released) return;
      released = true;
      state.configActive = false;
      this.wakeWaiters(projectId, state);
    };
  }
}
