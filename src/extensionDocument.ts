import type { EditorExtension } from './EditorExtension';
import { createExtensionTasks, type ExtensionTasks } from './ExtensionTasks';
import type { NativeEditorDocumentHandle } from './NativeEditorDocumentHandle';
import type { NativeEditorDocumentChangeEvent } from './useNativeEditor';
import { runCleanups } from './runCleanups';
import type { ResolvedDocumentSchema } from './schemas';

export interface ExtensionDocumentContext {
    readonly handle: NativeEditorDocumentHandle;
    readonly descriptor: ResolvedDocumentSchema;
    readonly tasks: ExtensionTasks;
}

export interface ExtensionDocumentHooks {
    /** Receives the latest committed revision after synchronous edits settle across all views. */
    onChange?: (event: NativeEditorDocumentChangeEvent) => void;
    onDestroy?: () => void;
}

export interface DocumentExtensionBinding {
    scheduleChange(revision?: string): void;
    subscribe(refresh: (revision: string) => void): () => void;
}

export function mountDocumentExtensions(
    handle: NativeEditorDocumentHandle,
    descriptor: ResolvedDocumentSchema,
    ordered: readonly EditorExtension[],
    room: boolean
) {
    const { bridge, editorId } = handle;
    const cleanups: (() => void)[] = [];
    const observers: ((event: NativeEditorDocumentChangeEvent) => void)[] = [];
    const bindings = new Set<(revision: string) => void>();
    const readRevision = () => bridge.getState().documentRevision;
    const initial = bridge.getState();
    let revision = initial.documentState === 'AwaitRemote' ? null : initial.documentRevision;
    let scheduled = false;

    function deliver() {
        scheduled = false;

        if (handle.isDestroyed) {
            return;
        }

        const state = bridge.getState();

        if (state.documentState === 'AwaitRemote' || state.documentRevision === revision) {
            return;
        }

        revision = state.documentRevision;
        const event = { editorId, documentRevision: revision, origin: state.documentOrigin };

        for (const refresh of bindings) {
            refresh(revision);
        }

        for (const observer of observers) {
            if (handle.isDestroyed || scheduled) {
                return;
            }

            observer(event);
        }
    }

    function scheduleChange(next?: string) {
        if (!scheduled && !handle.isDestroyed && next !== revision) {
            scheduled = true;
            void Promise.resolve().then(deliver);
        }
    }

    bridge._extensionBinding = {
        scheduleChange,
        subscribe(refresh) {
            bindings.add(refresh);

            return () => bindings.delete(refresh);
        },
    };

    bridge._addDestroyListener(() => {
        bridge._extensionBinding = undefined;
        bindings.clear();
        observers.length = 0;
        runCleanups(cleanups);
    });

    if (room) {
        cleanups.push(
            handle.addCollaborationTransportListener(event => {
                if (event.kind === 'state' && event.state.documentState !== 'AwaitRemote') {
                    scheduleChange(event.state.documentRevision);
                }
            })
        );
    }

    for (const { config } of ordered) {
        if (!config.document) {
            continue;
        }

        const { tasks, dispose } = createExtensionTasks(readRevision);
        cleanups.push(dispose);
        const hooks = config.document({ handle, descriptor, tasks });

        if (handle.isDestroyed) {
            hooks?.onDestroy?.();
            throw new Error(`Extension '${config.name}' destroyed its document during setup.`);
        }

        if (hooks?.onDestroy) {
            cleanups.splice(-1, 0, hooks.onDestroy);
        }

        if (hooks?.onChange) {
            observers.push(hooks.onChange);
        }
    }
}
