import type { EditorAddons } from './EditorAddon';
import type { EditorTheme } from './EditorTheme';
import type { AtomNodeDefinition } from './atoms';

export interface ExtensionPresentation {
    readonly atoms?: readonly AtomNodeDefinition<any>[];
    readonly addons?: EditorAddons;
    readonly theme?: EditorTheme;
}

function mergeStyles<T extends object>(base: T, overrides: T): T {
    const result = { ...base, ...overrides };

    for (const key of Object.keys(overrides) as (keyof T)[]) {
        if (Object.prototype.hasOwnProperty.call(base, key)) {
            result[key] = [ base[key], overrides[key] ] as T[keyof T];
        }
    }

    return result;
}

export function mergeTheme(base?: EditorTheme, overrides?: EditorTheme): EditorTheme | undefined {
    if (!base || !overrides) {
        return overrides ?? base;
    }

    const {
        rules, inlineNodes, marks, toolbar, table, ...styles
    } = base;

    const {
        rules: nextRules,
        inlineNodes: nextNodes,
        marks: nextMarks,
        toolbar: nextToolbar,
        table: nextTable,
        ...nextStyles
    } = overrides;

    return {
        ...mergeStyles(styles, nextStyles),
        ...(marks || nextMarks ? { marks: mergeStyles(marks ?? {}, nextMarks ?? {}) } : {}),
        ...(inlineNodes || nextNodes
            ? { inlineNodes: mergeStyles(inlineNodes ?? {}, nextNodes ?? {}) }
            : {}),
        ...(toolbar || nextToolbar ? { toolbar: { ...toolbar, ...nextToolbar } } : {}),
        ...(table || nextTable ? { table: { ...table, ...nextTable } } : {}),
        ...(rules || nextRules ? { rules: [ ...(rules ?? []), ...(nextRules ?? []) ] } : {}),
    };
}

export function uniqueAtoms(atoms: readonly AtomNodeDefinition<any>[]) {
    const names = new Set<string>();

    for (const { name } of atoms) {
        if (names.has(name)) {
            throw new Error(`Duplicate extension atom '${name}'.`);
        }

        names.add(name);
    }

    return atoms;
}

export function mergeExtensionPresentation(
    extensions: ExtensionPresentation | undefined,
    view: ExtensionPresentation
): ExtensionPresentation {
    if (!extensions) {
        return view;
    }

    return {
        atoms: extensions.atoms?.length
            ? uniqueAtoms([ ...extensions.atoms, ...(view.atoms ?? []) ])
            : view.atoms,
        addons: extensions.addons?.length
            ? [ ...extensions.addons, ...(view.addons ?? []) ]
            : view.addons,
        theme: mergeTheme(extensions.theme, view.theme),
    };
}
