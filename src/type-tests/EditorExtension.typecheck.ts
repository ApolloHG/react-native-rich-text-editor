import { defineAtomNode, defineExtension, type RichTextEditorRef, type EditorExtensions } from '../index';
import { loadExtensionManifest, resolveAtomOnInsert } from '../extensions';

const defaults = { prefix: '#' };

const stamp = defineExtension(defaults, ({ prefix }) => ({
    name: 'stamp',
    createStorage() {
        return { count: 0 };
    },
    commands: ({ editor, storage }) => ({
        add(label: string) {
            editor.insertText(prefix + label);

            return ++storage.count;
        },
    }),
    onToolbarAction({ commands, storage }, key) {
        const total: number = commands.add(key);
        storage.count = total;
    },
}));

const configured = stamp.configure({ prefix: '@' });

const extensions: EditorExtensions = [ configured, defineExtension({ name: 'other' }) ];

declare const editor: RichTextEditorRef;

const count: number = editor.extension(stamp).commands.add('alice');
const stored: number = editor.extension(configured).storage.count;

void [ count, stored, extensions ];
// @ts-expect-error Command arguments come from the registered definition.
editor.extension(stamp).commands.add(1);
// @ts-expect-error Storage belongs to its extension.
void editor.extension(stamp).storage.missing;
// @ts-expect-error Unregistered methods are not inferred as callable.
void editor.extension(stamp).commands.remove;
// @ts-expect-error Configuration preserves option types.
stamp.configure({ prefix: false });
const label = defineExtension(defaults, options => ({ name: options.prefix }));
// @ts-expect-error Configurable extensions without commands have no callable methods.
void editor.extension(label).commands.insert;

editor.transaction([
    { type: 'toggleMark', markType: 'bold' },
    { type: 'insertText', text: 'Hello' },
], { history: 'boundary', baseDocumentRevision: '3' });

// @ts-expect-error Batches cannot contain nested batches.
editor.transaction([ { type: 'batch', commands: [] } ]);
// @ts-expect-error History cannot be silently bypassed by an extension.
editor.transaction([ { type: 'splitBlock' } ], { history: 'skip' });
// @ts-expect-error Node-scoped interception only supports engine commands.
defineExtension({ name: 'invalid', behaviorRules: [ { kind: 'command', command: 'invalid', action: { type: 'block' } } ] });

declare function fetchPreview(url: string, signal: AbortSignal): Promise<{ title: string }>;
declare function reportError(error: unknown): void;
declare const manifestUrl: string;

const preview = defineAtomNode({
    name: 'linkPreview',
    attrs: { url: { type: 'string' }, title: { default: '' } },
    html: { tag: 'aside', staticAttrs: { 'data-type': 'link-preview' } },
    component: () => null,
});

const previews = defineExtension({
    name: 'previews',
    atoms: [ preview ],
    behaviorRules: [
        { kind: 'pasteNode', match: 'https://[^ ]+', nodeType: preview.name, attr: 'url' },
    ],
    document: resolveAtomOnInsert(preview, {
        resolve: ({ url }, signal) => fetchPreview(url, signal),
        onError: reportError,
    }),
});

const configuredExtensions: Promise<EditorExtensions> = loadExtensionManifest(manifestUrl, { previews });
void configuredExtensions;

resolveAtomOnInsert(preview, {
    // @ts-expect-error A resolver cannot return a numeric title for a string attribute.
    resolve: () => Promise.resolve({ title: 5 }),
    onError: reportError,
});
