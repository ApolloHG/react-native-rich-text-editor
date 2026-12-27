/** Unwind every registration even when an earlier cleanup failed. */
export function runCleanups(callbacks: Iterable<() => void>): void {
    let failure: Error | undefined;

    for (const cleanup of Array.from(callbacks).reverse()) {
        try {
            cleanup();
        } catch (error) {
            failure ??= error instanceof Error ? error : new Error(String(error));
        }
    }

    if (failure) {
        throw failure;
    }
}
