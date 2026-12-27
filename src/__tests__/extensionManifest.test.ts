import { defineExtension } from '../EditorExtension';
import {
    loadExtensionManifest,
    resolveExtensionManifest,
    type ExtensionCatalog,
    type ExtensionManifest,
} from '../extensionManifest';
import { isPlainRecord } from '../JsonObject';

const MANIFEST_URL = 'https://editor.example.test/extensions.json';
const UNAVAILABLE = 503;
const basic = defineExtension({ name: 'basic' });

const highlight = defineExtension({ color: 'yellow' }, ({ color }) => ({
    name: 'highlight',
    theme: { marks: { highlight: { backgroundColor: color } } },
}));

const configureHighlight = jest.fn((options: unknown) => {
    if (
        !isPlainRecord(options) ||
        Object.keys(options).length !== 1 ||
        typeof options.color !== 'string'
    ) {
        throw new TypeError('Expected a highlight color.');
    }

    return highlight.configure({ color: options.color });
});

const catalog: ExtensionCatalog = { basic, highlight: configureHighlight };
const highlightEntry = { id: 'highlight', options: { color: 'pink' } };
const manifest: ExtensionManifest = { version: 1, extensions: [ highlightEntry, { id: 'basic' } ] };

beforeEach(() => configureHighlight.mockClear());

describe('extension manifest resolution', () => {
    it('keeps server order and local identities while letting the catalog validate configuration', () => {
        const [ configured, base ] = resolveExtensionManifest(manifest, catalog);

        expect(base).toBe(basic);
        expect(configured.config.theme?.marks?.highlight).toEqual({ backgroundColor: 'pink' });
        expect(highlight.options.color).toBe('yellow');
        expect(configureHighlight.mock.calls).toEqual([ [ highlightEntry.options ] ]);

        const invalid = { id: 'highlight', options: { color: 'red', allowHTML: true } };

        expect(() =>
            resolveExtensionManifest({ version: 1, extensions: [ invalid ] }, catalog)).toThrow('Expected a highlight color.');
    });

    it.each([
        [ 'unsupported version', { ...manifest, version: 2 } ],
        [ 'unknown field', { ...manifest, source: MANIFEST_URL } ],
        [ 'object instead of list', { version: 1, extensions: highlightEntry } ],
        [ 'inherited version', Object.assign(Object.create({ version: 1 }), { extensions: [] }) ],
    ])('rejects a manifest with %s', (_, value) => {
        expect(() => resolveExtensionManifest(value, catalog)).toThrow(TypeError);
        expect(configureHighlight).not.toHaveBeenCalled();
    });

    it.each([
        [ 'duplicate ID', { id: 'highlight' } ],
        [ 'unknown ID', { id: 'plugin' } ],
        [ 'inherited catalog method', { id: 'toString' } ],
        [ 'surrounding whitespace', { id: ' basic' } ],
        [ 'unrecognized key', { id: 'basic', url: MANIFEST_URL } ],
        [ 'source code', { id: 'basic', code: 'alert()' } ],
        [ 'static extension options', { id: 'basic', options: {} } ],
        [ 'inherited ID', Object.create({ id: 'basic' }) ],
    ])('detects %s before invoking any factory', (_, entry) => {
        const value = { version: 1, extensions: [ highlightEntry, entry ] };
        expect(() => resolveExtensionManifest(value, catalog)).toThrow(TypeError);
        expect(configureHighlight).not.toHaveBeenCalled();
    });

    it.each([
        [ 'null', null ],
        [ 'array', [] ],
        [ 'non-finite number', { opacity: Infinity } ],
        [ 'function', { callback: jest.fn() } ],
        [ 'embedded script', { nested: [ { script: 'run()' } ] } ],
        [ 'prototype key', JSON.parse('{"__proto__":{"color":"red"}}') ],
        [ 'inherited data', Object.create({ color: 'red' }) ],
    ])('blocks %s in options before it reaches the catalog', (_, options) => {
        const value = { version: 1, extensions: [ { id: 'highlight', options } ] };
        expect(() => resolveExtensionManifest(value, catalog)).toThrow(TypeError);
        expect(configureHighlight).not.toHaveBeenCalled();
    });

    it('does not invoke getters or resolve inherited catalog extensions', () => {
        const get = jest.fn(() => highlightEntry.options);

        const entry = Object.defineProperty({ id: 'highlight' }, 'options', {
            enumerable: true,
            get,
        });

        expect(() =>
            resolveExtensionManifest({ version: 1, extensions: [ entry ] }, catalog)).toThrow(TypeError);

        expect(() => resolveExtensionManifest(manifest, Object.create(catalog))).toThrow('Unknown');
        expect(get).not.toHaveBeenCalled();
        expect(configureHighlight).not.toHaveBeenCalled();
    });
});

describe('extension manifest loading', () => {
    it('fetches just the configured JSON endpoint without credentials and forwards cancellation', async() => {
        const { signal } = new AbortController();
        const request = jest.fn().mockResolvedValue({ ok: true, json: async() => manifest });

        const extensions = await loadExtensionManifest(MANIFEST_URL, catalog, {
            fetch: request,
            signal,
        });

        expect(extensions.map(extension => extension.name)).toEqual([ 'highlight', 'basic' ]);

        expect(request.mock.calls).toEqual([
            [
                MANIFEST_URL,
                { signal, credentials: 'omit', headers: { Accept: 'application/json' } },
            ],
        ]);
    });

    it('ignores aborted responses even when the injected transport completes JSON decoding', async() => {
        const controller = new AbortController();

        const request = jest.fn().mockResolvedValue({
            ok: true,
            json: async() => {
                controller.abort();

                return manifest;
            },
        });

        const options = { signal: controller.signal, fetch: request };

        await expect(loadExtensionManifest(MANIFEST_URL, catalog, options)).rejects.toMatchObject({
            name: 'AbortError',
        });

        await expect(loadExtensionManifest(MANIFEST_URL, catalog, options)).rejects.toMatchObject({
            name: 'AbortError',
        });

        expect(request).toHaveBeenCalledTimes(1);
        expect(configureHighlight).not.toHaveBeenCalled();
    });

    it('rejects embedded credentials and reports HTTP or parser failures without private response data', async() => {
        const json = jest.fn().mockRejectedValue(new SyntaxError('private response data'));

        const request = jest
            .fn()
            .mockResolvedValueOnce({ ok: false, status: UNAVAILABLE, json })
            .mockResolvedValueOnce({ ok: true, json });

        const load = (url: string) => loadExtensionManifest(url, catalog, { fetch: request });

        await expect(load('https://token@editor.example.test/')).rejects.toThrow(
            'without embedded credentials'
        );

        expect(request).not.toHaveBeenCalled();
        await expect(load(MANIFEST_URL)).rejects.toThrow(`HTTP ${UNAVAILABLE}`);
        expect(json).not.toHaveBeenCalled();
        await expect(load(MANIFEST_URL)).rejects.toThrow(/^Invalid extension manifest JSON\.$/);
        expect(configureHighlight).not.toHaveBeenCalled();
    });
});
