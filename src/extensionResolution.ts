import type { EditorExtension } from './EditorExtension';
import { mountDocumentExtensions } from './extensionDocument';
import { EXTENSION_KEY } from './extensionRegistry';
import { normalizeEditorAddons } from './EditorAddonNormalization';
import { mergeTheme, uniqueAtoms, type ExtensionPresentation } from './extensionPresentation';
import type { EditorTheme } from './EditorTheme';
import type { EditorToolbarItem } from './EditorToolbarTypes';
import { composeExtensionSchema } from './extensionSchema';
import { defaultSchema, type SchemaDefinition } from './schemas';

const DEFAULT_PRIORITY = 100;

export function createExtensionRegistry() {
    const byName = new Map<string, EditorExtension>();
    const keys = new Set<symbol>();

    return {
        add(extension: EditorExtension) {
            const key = extension[EXTENSION_KEY];

            if (byName.has(extension.name) || keys.has(key)) {
                throw new Error(`Duplicate extension '${extension.name}'.`);
            }

            keys.add(key);
            byName.set(extension.name, extension);
        },
        resolve(base: SchemaDefinition = defaultSchema) {
            return compileExtensions(orderedExtensions(byName), base);
        },
    };
}

function orderedExtensions(byName: Map<string, EditorExtension>): EditorExtension[] {
    const pending = Array.from(byName.values()).sort(
        (left, right) =>
            (right.config.priority ?? DEFAULT_PRIORITY) - (left.config.priority ?? DEFAULT_PRIORITY)
    );

    for (const { name, config } of pending) {
        for (const required of config.requires ?? []) {
            if (!byName.has(required)) {
                throw new Error(`Extension '${name}' requires missing extension '${required}'.`);
            }
        }
    }

    const ordered: EditorExtension[] = [];

    while (pending.length) {
        const next = pending.findIndex(
            ({ config }) => config.requires?.every(name => !byName.has(name)) ?? true
        );

        if (next < 0) {
            throw new Error(
                `Extension dependency cycle involving ${Array.from(byName.keys()).join(', ')}.`
            );
        }

        const [ extension ] = pending.splice(next, 1);
        byName.delete(extension.name);
        ordered.push(extension);
    }

    return ordered;
}

export interface ResolvedExtensions extends ExtensionPresentation {
    readonly mountDocument?: typeof mountDocumentExtensions;
    readonly ordered: readonly EditorExtension[];
    readonly toolbarItems: readonly EditorToolbarItem[];
    readonly schema?: SchemaDefinition;
}

function compileExtensions(ordered: EditorExtension[], base: SchemaDefinition): ResolvedExtensions {
    const configs = ordered.map(extension => extension.config);
    const atoms = uniqueAtoms(configs.flatMap(config => config.atoms ?? []));
    const addons = configs.flatMap(config => config.addons ?? []);
    const { mentions } = normalizeEditorAddons(addons);

    const hasSchema =
        mentions != null ||
        atoms.length > 0 ||
        configs.some(
            ({ nodes, marks, attributes }) =>
                nodes !== undefined || marks !== undefined || attributes !== undefined
        );

    const schema = hasSchema
        ? composeExtensionSchema(base, configs, atoms, mentions != null)
        : undefined;

    const theme = configs.reduceRight<EditorTheme | undefined>(
        (result, config) => mergeTheme(result, config.theme),
        undefined
    );

    for (const name of Object.keys(theme?.marks ?? {})) {
        if (!(schema ?? base).marks.some(mark => mark.name === name)) {
            throw new Error(`Extension theme targets undeclared mark '${name}'.`);
        }
    }

    return {
        ordered,
        mountDocument: configs.some(config => config.document) ? mountDocumentExtensions : undefined,
        schema,
        toolbarItems: configs.flatMap(config => config.toolbarItems ?? []),
        atoms,
        addons,
        theme,
    };
}
