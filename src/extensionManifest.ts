import type { EditorExtension } from './EditorExtension';
import { EXTENSION_KEY } from './extensionRegistry';
import { isPlainRecord } from './JsonObject';

const MANIFEST_VERSION = 1;
const MANIFEST_KEYS = [ 'version', 'extensions' ];

const RESERVED_FIELDS = new Set([
    '__proto__',
    'prototype',
    'constructor',
    'code',
    'script',
    'eval',
]);

export interface ExtensionManifest {
    readonly version: typeof MANIFEST_VERSION;
    readonly extensions: readonly {
        readonly id: string;
        readonly options?: Readonly<Record<string, unknown>>;
    }[];
}

/** Only local factories can configure an extension. Each factory must validate its own options. */
export type ExtensionCatalog = Readonly<
    Record<string, EditorExtension | ((options: unknown) => EditorExtension)>
>;

export interface LoadExtensionManifestOptions {
    readonly signal?: AbortSignal;
    readonly fetch?: typeof fetch;
}

function validateManifestData(value: unknown) {
    const pending = [ value ];
    const seen = new WeakSet<object>();

    while (pending.length) {
        const item = pending.pop();

        if (
            item === null ||
            typeof item === 'string' ||
            typeof item === 'boolean' ||
            Number.isFinite(item)
        ) {
            continue;
        }

        if (typeof item !== 'object' || seen.has(item)) {
            throw new TypeError('Expected finite, acyclic extension manifest JSON.');
        }

        seen.add(item);
        const prototype = Object.getPrototypeOf(item);
        const keys = Reflect.ownKeys(item);

        if (Array.isArray(item)) {
            if (
                prototype !== Array.prototype ||
                keys.pop() !== 'length' ||
                keys.length !== item.length
            ) {
                throw new TypeError('Expected a dense extension manifest array.');
            }
        } else if (prototype !== null && prototype !== Object.prototype) {
            throw new TypeError('Expected plain extension manifest objects.');
        }

        for (const [ index, key ] of keys.entries()) {
            const field = Object.getOwnPropertyDescriptor(item, key);

            if (
                typeof key !== 'string' ||
                RESERVED_FIELDS.has(key) ||
                (Array.isArray(item) && key !== String(index)) ||
                !field?.enumerable ||
                !('value' in field)
            ) {
                throw new TypeError('Invalid extension manifest field.');
            }

            pending.push(field.value);
        }
    }
}

export function resolveExtensionManifest(
    value: unknown,
    catalog: ExtensionCatalog
): readonly EditorExtension[] {
    validateManifestData(value);

    if (
        !isPlainRecord(value) ||
        Object.keys(value).length !== MANIFEST_KEYS.length ||
        !MANIFEST_KEYS.every(key => Object.prototype.hasOwnProperty.call(value, key)) ||
        value.version !== MANIFEST_VERSION ||
        !Array.isArray(value.extensions)
    ) {
        throw new TypeError('Expected a version 1 extension manifest with an extensions array.');
    }

    const ids = new Set<string>();

    const entries = value.extensions.map((entry: unknown) => {
        if (
            !isPlainRecord(entry) ||
            Object.keys(entry).some(key => key !== 'id' && key !== 'options')
        ) {
            throw new TypeError('Invalid extension manifest entry.');
        }

        const id: unknown = Object.getOwnPropertyDescriptor(entry, 'id')?.value;
        const options: unknown = Object.getOwnPropertyDescriptor(entry, 'options')?.value;

        if (typeof id !== 'string' || !id || id.trim() !== id || ids.has(id)) {
            throw new TypeError('Invalid or duplicate extension manifest id.');
        }

        ids.add(id);

        const local = Object.getOwnPropertyDescriptor(catalog, id)?.value as
            ExtensionCatalog[string] | undefined;

        if (!local) {
            throw new TypeError('Unknown extension manifest id.');
        }

        if (options !== undefined && (typeof local !== 'function' || !isPlainRecord(options))) {
            throw new TypeError('Extension options require a local factory and a JSON object.');
        }

        return { local, options };
    });

    // Validate the complete manifest before invoking application code.
    return entries.map(({ local, options }) => {
        const extension = typeof local === 'function' ? local(options) : local;

        if (typeof extension?.[EXTENSION_KEY] !== 'symbol') {
            throw new TypeError('Expected a local extension created by defineExtension().');
        }

        return extension;
    });
}

function checkSignal(signal?: AbortSignal) {
    if (signal?.aborted) {
        throw Object.assign(new Error('Extension manifest request aborted.'), {
            name: 'AbortError',
        });
    }
}

export async function loadExtensionManifest(
    url: string,
    catalog: ExtensionCatalog,
    { signal, fetch: request = fetch }: LoadExtensionManifestOptions = {}
): Promise<readonly EditorExtension[]> {
    checkSignal(signal);

    if (typeof url !== 'string' || !/^https?:\/\/[^/?#@\\\s]+(?:[/?#]|$)/i.test(url)) {
        throw new TypeError('Expected an HTTP(S) manifest URL without embedded credentials.');
    }

    const response = await request(url, {
        signal,
        credentials: 'omit',
        headers: { Accept: 'application/json' },
    });

    checkSignal(signal);

    if (!response.ok) {
        throw new Error(`Extension manifest request failed (HTTP ${response.status}).`);
    }

    let value: unknown;

    try {
        value = await response.json();
    } catch (error) {
        if (error instanceof SyntaxError) {
            // eslint-disable-next-line preserve-caught-error -- Parser errors may include private response data.
            throw new SyntaxError('Invalid extension manifest JSON.');
        }

        throw error;
    }

    checkSignal(signal);

    return resolveExtensionManifest(value, catalog);
}
