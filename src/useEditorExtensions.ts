import { useMemo } from 'react';
import { createExtensionTasks } from './ExtensionTasks';
import { runCleanups } from './runCleanups';
import {
    EXTENSION_EVENTS,
    type EditorExtension,
    type ExtensionEvent,
    type ExtensionCommands,
    type ExtensionInstance,
    type ExtensionState,
} from './EditorExtension';
import { EXTENSION_KEY } from './extensionRegistry';
import { DEFAULT_EDITOR_TOOLBAR_ITEMS } from './EditorToolbarItems';
import { NATIVE_EDITOR_DOCUMENT_HANDLE_DESCRIPTORS } from './NativeEditorDocumentHandle';
import { mergeExtensionPresentation } from './extensionPresentation';
import type { RichTextEditorDocumentProps, RichTextEditorRef } from './RichTextEditorTypes';
import type { ResolvedDocumentSchema } from './schemas';
import type { NativeEditorDocumentHandle } from './NativeEditorDocumentHandle';

type BoundExtension = ExtensionInstance<any, ExtensionCommands>;

function createRuntime(handle: NativeEditorDocumentHandle, ordered: readonly EditorExtension[]) {
    const deliveries = new Map<ExtensionEvent, symbol>();
    const instances = new Map<symbol, BoundExtension>();

    const subscribed = EXTENSION_EVENTS.filter(event =>
        ordered.some(({ config }) => config[event]));

    function get<Storage, Commands extends ExtensionCommands>(
        extension: EditorExtension<Storage, Commands>
    ) {
        const instance = instances.get(extension[EXTENSION_KEY]);

        if (!instance || handle.isDestroyed) {
            throw new Error(`Extension '${extension.name}' is not active in this editor.`);
        }

        return instance as ExtensionInstance<Storage, Commands>;
    }

    function mount(
        editor: RichTextEditorRef,
        descriptor: ResolvedDocumentSchema,
        readState: () => ExtensionState
    ) {
        const cleanups: (() => void)[] = [];
        let active = true;

        function assertActive() {
            if (!active || handle.isDestroyed) {
                throw new Error('This extension binding is not active in the editor.');
            }
        }

        function getState() {
            assertActive();

            return readState();
        }

        const dispose = () => {
            active = false;
            unsubscribe();
            instances.clear();
            deliveries.clear();
            runCleanups(cleanups.splice(0));
        };

        const unsubscribe = handle.bridge._addDestroyListener(dispose);

        try {
            for (const extension of ordered) {
                const { config } = extension;

                const { tasks, dispose: cancelTasks } = createExtensionTasks(
                    () => handle.bridge.getState().documentRevision
                );

                cleanups.push(cancelTasks);

                const context = {
                    editor, descriptor, getState, tasks, storage: config.createStorage?.(),
                };

                const commands: ExtensionCommands = config.commands?.(context) ?? {};

                const guarded = Object.entries(commands).map(([ name, command ]) => {
                    if (typeof command !== 'function') {
                        throw new Error(
                            `Expected a function for command '${extension.name}.${name}'.`
                        );
                    }

                    return [
                        name,
                        (...args: never[]) => {
                            assertActive();

                            return command(...args);
                        },
                    ];
                });

                assertActive();

                const instance: BoundExtension = Object.freeze({
                    ...context,
                    commands: Object.freeze(Object.fromEntries(guarded)),
                });

                cleanups.splice(-1, 0, () => config.onDestroy?.(instance));
                instances.set(extension[EXTENSION_KEY], instance);

                config.onCreate?.(instance);

                if (handle.isDestroyed) {
                    break;
                }
            }
        } catch (error) {
            dispose();
            throw error;
        }

        return dispose;
    }

    function events(props: RichTextEditorDocumentProps) {
        return Object.fromEntries(
            subscribed.map(event => {
                const host: ((...args: never[]) => void) | undefined = props[event];

                return [
                    event,
                    (...args: never[]) => {
                        const delivery = Symbol();
                        deliveries.set(event, delivery);

                        for (const extension of ordered) {
                            const instance = instances.get(extension[EXTENSION_KEY]);

                            if (instance && !handle.isDestroyed) {
                                const listener = extension.config[event] as
                                    | ((context: BoundExtension, ...args: never[]) => void)
                                    | undefined;

                                listener?.(instance, ...args);

                                // A synchronous edit can reenter this callback with newer content.
                                if (deliveries.get(event) !== delivery) {
                                    return;
                                }
                            }
                        }

                        host?.(...args);
                    },
                ];
            })
        );
    }

    return { get, mount, events };
}

export type EditorExtensionRuntime = ReturnType<typeof createRuntime>;

export function useEditorExtensions(props: RichTextEditorDocumentProps) {
    const {
        documentHandle, theme, atoms, addons, toolbarItems,
    } = props;

    const resolved = NATIVE_EDITOR_DOCUMENT_HANDLE_DESCRIPTORS.get(documentHandle)?.extensions;

    const runtime = useMemo(
        () => resolved && createRuntime(documentHandle, resolved.ordered),
        [ resolved, documentHandle ]
    );

    const presentation = useMemo(
        () => mergeExtensionPresentation(resolved, { theme, atoms, addons }),
        [ resolved, theme, atoms, addons ]
    );

    const items = useMemo(() => {
        if (!resolved?.toolbarItems.length) {
            return toolbarItems;
        }

        return [ ...(toolbarItems ?? DEFAULT_EDITOR_TOOLBAR_ITEMS), ...resolved.toolbarItems ];
    }, [ resolved, toolbarItems ]);

    return {
        runtime,
        props: runtime
            ? { ...props, ...presentation, toolbarItems: items, ...runtime.events(props) }
            : props,
    };
}
