import { runCleanups } from './runCleanups';

const MAX_TIMER_DELAY_MS = 0x7fff_ffff;
const CANCELLED = Symbol('cancelled');

export interface ExtensionTaskOptions<T> {
    /** Delay dispatch until this key has been quiet for the given interval. */
    readonly debounceMs?: number;
    /** Skip dispatch and delivery if the document has advanced since scheduling. */
    readonly ifDocumentUnchanged?: boolean;
    /** Apply a result synchronously while this task still owns its key. */
    readonly onResult?: (value: T) => void;
}

export interface ExtensionTasks {
    /** Aborted when this extension binding is disposed. */
    readonly signal: AbortSignal;
    /** Replaces any pending task with the same key. Cancelled or stale tasks resolve undefined. */
    run<T>(
        key: string,
        task: (signal: AbortSignal) => Promise<T>,
        options?: ExtensionTaskOptions<T>
    ): Promise<T | undefined>;
    cancel(key: string): void;
}

export function createExtensionTasks(getDocumentRevision: () => string | null): {
    tasks: ExtensionTasks;
    dispose: () => void;
} {
    const scope = new AbortController();
    const pending = new Map<string, () => void>();

    function cancel(key: string) {
        const stop = pending.get(key);
        pending.delete(key);
        stop?.();
    }

    async function run<T>(
        key: string,
        task: (signal: AbortSignal) => Promise<T>,
        { debounceMs = 0, ifDocumentUnchanged, onResult }: ExtensionTaskOptions<T> = {}
    ): Promise<T | undefined> {
        if (scope.signal.aborted) {
            return;
        }

        if (typeof key !== 'string' || !key.trim()) {
            throw new TypeError('Expected a nonempty extension task key.');
        }

        if (!Number.isInteger(debounceMs) || debounceMs < 0 || debounceMs > MAX_TIMER_DELAY_MS) {
            throw new RangeError(
                `Expected debounceMs between 0 and ${MAX_TIMER_DELAY_MS} milliseconds.`
            );
        }

        const controller = new AbortController();
        let timer: ReturnType<typeof setTimeout> | undefined;
        let stop!: () => void;

        const cancelled = new Promise<typeof CANCELLED>(resolve => {
            stop = () => {
                if (timer !== undefined) {
                    clearTimeout(timer);
                }

                resolve(CANCELLED);
                controller.abort();
            };
        });

        const previous = pending.get(key);
        // Abort listeners can synchronously schedule a newer task.
        pending.set(key, stop);

        try {
            previous?.();

            if (controller.signal.aborted) {
                return;
            }

            const revision = ifDocumentUnchanged ? getDocumentRevision() : undefined;

            const isCurrent = () =>
                !controller.signal.aborted &&
                (revision === undefined || revision === getDocumentRevision()) &&
                pending.get(key) === stop;

            if (controller.signal.aborted) {
                return;
            }

            if (debounceMs > 0) {
                const delay = new Promise<void>(resolve => {
                    timer = setTimeout(resolve, debounceMs);
                });

                if ((await Promise.race([ cancelled, delay ])) === CANCELLED || !isCurrent()) {
                    return;
                }

                timer = undefined;
            }

            const result = await Promise.race([ cancelled, task(controller.signal) ]);

            if (result === CANCELLED || !isCurrent()) {
                return;
            }

            pending.delete(key);
            onResult?.(result);

            return result;
        } finally {
            if (pending.get(key) === stop) {
                pending.delete(key);
            }
        }
    }

    function dispose() {
        const stops = Array.from(pending.values());
        pending.clear();
        runCleanups([ ...stops, () => scope.abort() ]);
    }

    return { tasks: Object.freeze({ signal: scope.signal, run, cancel }), dispose };
}
