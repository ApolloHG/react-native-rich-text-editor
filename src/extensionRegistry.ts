import type { EditorExtensions } from './EditorExtension';
import type { ResolvedExtensions, createExtensionRegistry } from './extensionResolution';
import type { SchemaDefinition } from './schemas';

export const EXTENSION_KEY = Symbol('EditorExtension.key');
export const CREATE_EXTENSION_REGISTRY = Symbol('EditorExtension.createRegistry');

/** Descriptors supply the compiler so headless documents without extensions stay lightweight. */
export function resolveExtensions(
    entries?: EditorExtensions,
    base?: SchemaDefinition
): ResolvedExtensions | undefined {
    let registry: ReturnType<typeof createExtensionRegistry> | undefined;

    function register(list: EditorExtensions) {
        if (!Array.isArray(list)) {
            throw new Error('Expected an array of extensions.');
        }

        for (const extension of list as EditorExtensions) {
            if (extension == null || extension === false) {
                continue;
            }

            if (typeof extension[EXTENSION_KEY] !== 'symbol') {
                throw new Error('Expected an extension created by defineExtension().');
            }

            registry ??= extension[CREATE_EXTENSION_REGISTRY]();
            registry.add(extension);

            if (extension.config.extensions !== undefined) {
                register(extension.config.extensions);
            }
        }
    }

    if (entries !== undefined) {
        register(entries);
    }

    return registry?.resolve(base);
}
