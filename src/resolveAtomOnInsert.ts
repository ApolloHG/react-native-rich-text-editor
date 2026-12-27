import { AtomUpdateAttrsError, collectAtomInstances, type AtomInstance } from './atomInstances';
import { schemaValuesEqual, type AtomNodeDefinition } from './atoms';
import { resolveAtomAttrsUpdate } from './atomUpdates';
import type { EditorExtensionConfig } from './EditorExtension';

export interface ResolveAtomOnInsertOptions<Attrs> {
    readonly resolve: (
        attrs: Readonly<Attrs>,
        signal: AbortSignal
    ) => Promise<Partial<Attrs> | undefined>;
    readonly onError: (error: unknown, attrs: Readonly<Attrs>) => void;
}

/** Resolve new local occurrences only. Ambiguous IDs and changes spanning multiple origins are skipped. */
export function resolveAtomOnInsert<Attrs, Input>(
    atom: AtomNodeDefinition<Attrs, Input>,
    { resolve, onError }: ResolveAtomOnInsertOptions<NoInfer<Attrs>>
): NonNullable<EditorExtensionConfig['document']> {
    const types = new Set([ atom.name ]);

    return ({ handle: { bridge }, tasks }) => {
        function read() {
            const { voidBlocks, documentVersion } = bridge.renderState();
            const instances = new Map<string, AtomInstance | null>();

            for (const instance of collectAtomInstances(voidBlocks, types)) {
                if (
                    instance.nodeType === atom.name &&
                    instance.hasStableKey &&
                    instance.key.trim()
                ) {
                    instances.set(instance.key, instances.has(instance.key) ? null : instance);
                }
            }

            return { instances, documentVersion };
        }

        let previous = bridge.getState().documentState === 'AwaitRemote' ? undefined : read();

        function start({ key, attrs }: AtomInstance) {
            const original = attrs as Readonly<Attrs>;

            void tasks
                .run(key, signal => resolve(original, signal), {
                    onResult(update) {
                        if (update === undefined) {
                            return;
                        }

                        const { instances, documentVersion } = read();
                        const current = instances.get(key);

                        if (!current || !schemaValuesEqual(attrs, current.attrs)) {
                            return;
                        }

                        const result = bridge.applyCommand({
                            baseDocumentRevision: documentVersion,
                            command: {
                                type: 'updateNodeAttrs',
                                docPos: current.docPos,
                                attrs: resolveAtomAttrsUpdate(current.attrs, update),
                            },
                        });

                        if (result.type !== 'transaction') {
                            throw new AtomUpdateAttrsError(
                                'not-applicable',
                                'Unable to update the resolved atom.'
                            );
                        }
                    },
                })
                .catch(error => {
                    if (!tasks.signal.aborted) {
                        onError(error, original);
                    }
                });
        }

        return {
            onChange({ documentRevision, origin }) {
                const before = previous;
                const next = read();
                previous = next;

                if (!before) {
                    return;
                }

                for (const [ key, instance ] of before.instances) {
                    if (
                        instance &&
                        !schemaValuesEqual(instance.attrs, next.instances.get(key)?.attrs)
                    ) {
                        tasks.cancel(key);
                    }
                }

                // A coalesced change exposes only its last origin, so it cannot establish local insertion.
                if (
                    (origin !== 'nativeView' && origin !== 'jsApi') ||
                    next.documentVersion !== documentRevision ||
                    BigInt(documentRevision) !== BigInt(before.documentVersion) + 1n
                ) {
                    return;
                }

                for (const [ key, instance ] of next.instances) {
                    if (instance && !before.instances.has(key)) {
                        start(instance);
                    }
                }
            },
        };
    };
}
