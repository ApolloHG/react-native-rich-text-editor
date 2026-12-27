import {
    createV2LocalHandle,
    deferred,
    V2_DOC_B,
    V2_DOC_C,
    V2_INITIAL_DOC,
} from './helpers/NativeRichTextEditorFixture';
import { createExtensionTasks } from '../ExtensionTasks';

const SEARCH = 'mention-search';
const SAVE = 'draft-save';
const DEBOUNCE_MS = 120;

describe('extension tasks', () => {
    it('debounces a search across keystrokes without delaying saves or reading revisions', async() => {
        const revision = jest.fn();
        const { tasks, dispose } = createExtensionTasks(revision);
        const search = jest.fn((query: string) => Promise.resolve([ query ]));
        const onResult = jest.fn();
        const options = { debounceMs: DEBOUNCE_MS, onResult };
        const first = tasks.run(SEARCH, () => search('al'), options);
        jest.advanceTimersByTime(DEBOUNCE_MS / 2);
        const next = tasks.run(SEARCH, () => search('alice'), options);

        await expect(first).resolves.toBeUndefined();
        await expect(tasks.run(SAVE, () => Promise.resolve('saved'))).resolves.toBe('saved');
        await jest.advanceTimersByTimeAsync(DEBOUNCE_MS - 1);
        expect(search).not.toHaveBeenCalled();
        await jest.advanceTimersByTimeAsync(1);
        await expect(next).resolves.toEqual([ 'alice' ]);
        expect(search.mock.calls).toEqual([ [ 'alice' ] ]);
        expect(onResult.mock.calls).toEqual([ [ [ 'alice' ] ] ]);
        expect(revision).not.toHaveBeenCalled();
        dispose();
    });

    it('settles replaced requests immediately and drops late replies from clients ignoring abort', async() => {
        const { tasks, dispose } = createExtensionTasks(() => null);
        const slow = deferred<string>();
        const firstRequest = jest.fn((_signal: AbortSignal) => slow.promise);
        const onResult = jest.fn();
        const first = tasks.run(SEARCH, firstRequest, { onResult });
        const second = tasks.run(SEARCH, () => Promise.resolve('alice'), { onResult });

        expect(firstRequest.mock.calls[0][0].aborted).toBe(true);
        await expect(first).resolves.toBeUndefined();
        await expect(second).resolves.toBe('alice');
        slow.resolve('obsolete');
        await slow.promise;
        expect(onResult.mock.calls).toEqual([ [ 'alice' ] ]);
        dispose();
    });

    it('cancels pending and running work on disposal, including a client that rejects on abort', async() => {
        const { tasks, dispose } = createExtensionTasks(() => null);
        const delayed = jest.fn();
        const aborted = jest.fn();
        tasks.signal.addEventListener('abort', aborted);
        const pending = tasks.run(SEARCH, delayed, { debounceMs: DEBOUNCE_MS });
        const save = deferred<string>();

        const running = tasks.run(SAVE, signal => {
            signal.addEventListener('abort', () => save.reject(new Error('aborted by client')));

            return save.promise;
        });

        dispose();
        dispose();
        expect(tasks.signal.aborted).toBe(true);
        expect(aborted).toHaveBeenCalledTimes(1);
        expect(jest.getTimerCount()).toBe(0);
        await expect(save.promise).rejects.toThrow('aborted by client');
        await expect(Promise.all([ running, pending ])).resolves.toEqual([ undefined, undefined ]);
        await expect(tasks.run(SEARCH, delayed)).resolves.toBeUndefined();
        expect(delayed).not.toHaveBeenCalled();
    });

    it('checks the scheduled document revision before dispatch and before applying a reply', async() => {
        const handle = createV2LocalHandle(V2_INITIAL_DOC);

        const { tasks, dispose } = createExtensionTasks(
            () => handle.bridge.getState().documentRevision
        );

        const reply = deferred<string>();
        const check = jest.fn(() => reply.promise);
        const apply = jest.fn();
        const options = { ifDocumentUnchanged: true, onResult: apply };

        try {
            const pending = tasks.run(SEARCH, check, { ...options, debounceMs: DEBOUNCE_MS });
            handle.bridge.replaceDocument({ setJson: V2_DOC_B, history: 'undoableBoundary' });
            await jest.advanceTimersByTimeAsync(DEBOUNCE_MS);
            await expect(pending).resolves.toBeUndefined();
            expect(check).not.toHaveBeenCalled();
            const running = tasks.run(SEARCH, check, options);
            expect(check).toHaveBeenCalledTimes(1);
            handle.bridge.replaceDocument({ setJson: V2_DOC_C, history: 'undoableBoundary' });
            reply.resolve('stale annotation');
            await expect(running).resolves.toBeUndefined();
            expect(apply).not.toHaveBeenCalled();

            await expect(
                tasks.run(SEARCH, () => Promise.resolve('current'), options)
            ).resolves.toBe('current');

            expect(apply.mock.calls).toEqual([ [ 'current' ] ]);
        } finally {
            dispose();
            handle.destroy();
        }
    });

    it('keeps the newest request when abort listeners schedule work synchronously', async() => {
        const { tasks, dispose } = createExtensionTasks(() => null);
        const slow = deferred<string>();
        const skipped = jest.fn();
        const followup = jest.fn(() => slow.promise);
        let latest!: Promise<string | undefined>;

        const first = tasks.run(SEARCH, signal => {
            signal.addEventListener('abort', () => {
                latest = tasks.run(SEARCH, followup);
            });

            return slow.promise;
        });

        await expect(tasks.run(SEARCH, skipped)).resolves.toBeUndefined();
        expect(skipped).not.toHaveBeenCalled();
        expect(followup).toHaveBeenCalledTimes(1);
        tasks.cancel(SEARCH);
        await expect(first).resolves.toBeUndefined();
        await expect(latest).resolves.toBeUndefined();
        expect(tasks.signal.aborted).toBe(false);
        slow.resolve('cancelled');
        dispose();
    });

    it('propagates active failures even when named AbortError, and errors from applying a reply', async() => {
        const { tasks, dispose } = createExtensionTasks(() => null);
        const failure = Object.assign(new Error('upstream timeout'), { name: 'AbortError' });
        const invalidReply = new TypeError('invalid suggestion');
        await expect(tasks.run(SEARCH, () => Promise.reject(failure))).rejects.toBe(failure);

        await expect(
            tasks.run(SEARCH, () => Promise.resolve('malformed'), {
                onResult() {
                    throw invalidReply;
                },
            })
        ).rejects.toBe(invalidReply);

        dispose();
    });
});
