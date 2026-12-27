import { createExtensionRegistry } from './extensionResolution';
import { CREATE_EXTENSION_REGISTRY, EXTENSION_KEY } from './extensionRegistry';
import type { EditorAddons } from './EditorAddon';
import type { EditorToolbarItem } from './EditorToolbarTypes';
import type { EditorTheme } from './EditorTheme';
import type { EditorBehaviorRule } from './EditorTransaction';
import type { ExtensionTasks } from './ExtensionTasks';
import type { ExtensionDocumentContext, ExtensionDocumentHooks } from './extensionDocument';
import type { InputRule, ReadonlyActiveState, Selection } from './NativeEditorTypes';
import type { RichTextEditorBaseProps, RichTextEditorRef } from './RichTextEditorTypes';
import type { AtomNodeDefinition } from './atoms';
import type { ExtensionSchema } from './extensionSchema';
import type { ResolvedDocumentSchema } from './schemas';

export type ExtensionCommands = Record<string, (...args: never[]) => unknown>;

export interface ExtensionState {
    readonly documentRevision: string | null;
    readonly selection: Readonly<Selection>;
    readonly activeState: ReadonlyActiveState;
    readonly editable: boolean;
    readonly isFocused: boolean;
}

export interface ExtensionContext<Storage> {
    readonly editor: RichTextEditorRef;
    readonly descriptor: ResolvedDocumentSchema;
    readonly storage: Storage;
    readonly tasks: ExtensionTasks;
    /** Read the current view state without requesting a native content snapshot. */
    readonly getState: () => ExtensionState;
}

export interface ExtensionInstance<
    Storage,
    Commands extends ExtensionCommands,
> extends ExtensionContext<Storage> {
    readonly commands: Readonly<Commands>;
}

export const EXTENSION_EVENTS = [
    'onDocumentChange',
    'onContentChange',
    'onContentChangeJSON',
    'onSelectionChange',
    'onActiveStateChange',
    'onHistoryStateChange',
    'onFocus',
    'onBlur',
    'onToolbarAction',
    'onPressInlineNode',
    'onTableSelectionGeometryChange',
    'onLocalCommit',
] as const;

export type ExtensionEvent = (typeof EXTENSION_EVENTS)[number];

type ExtensionEvents<Storage, Commands extends ExtensionCommands> = {
    [K in ExtensionEvent]?: (
        context: ExtensionInstance<Storage, Commands>,
        ...args: Parameters<NonNullable<RichTextEditorBaseProps[K]>>
    ) => void;
};

export interface EditorExtensionConfig<Storage = undefined, Commands extends ExtensionCommands = {}>
    extends ExtensionSchema, ExtensionEvents<NoInfer<Storage>, NoInfer<Commands>> {
    readonly name: string;
    /** Higher priorities run earlier, after any required extensions. */
    readonly priority?: number;
    readonly requires?: readonly string[];
    readonly extensions?: EditorExtensions;
    readonly inputRules?: readonly InputRule[];
    readonly behaviorRules?: readonly EditorBehaviorRule[];
    readonly atoms?: readonly AtomNodeDefinition<any>[];
    readonly addons?: EditorAddons;
    readonly theme?: EditorTheme;
    /** Appended to the view's configured toolbar or the default toolbar. */
    readonly toolbarItems?: readonly EditorToolbarItem[];
    /** Starts once per document, including rooms that are still waiting for their first sync. */
    document?: (context: ExtensionDocumentContext) => ExtensionDocumentHooks | void;
    /** Fresh state and commands per ready editor view, never shared with a viewer. */
    createStorage?: () => Storage;
    commands?: (context: ExtensionContext<NoInfer<Storage>>) => Commands;
    onCreate?: (context: ExtensionInstance<Storage, Commands>) => void;
    onDestroy?: (context: ExtensionInstance<Storage, Commands>) => void;
}

export interface EditorExtension<Storage = any, Commands extends ExtensionCommands = any> {
    readonly name: string;
    readonly config: Readonly<EditorExtensionConfig<Storage, Commands>>;
    readonly [EXTENSION_KEY]: symbol;
    readonly [CREATE_EXTENSION_REGISTRY]: typeof createExtensionRegistry;
}

export type EditorExtensions = readonly (EditorExtension | false | null | undefined)[];

export interface ConfigurableEditorExtension<
    Options,
    Storage,
    Commands extends ExtensionCommands,
> extends EditorExtension<Storage, Commands> {
    readonly options: Readonly<Options>;
    configure(options: Partial<Options>): ConfigurableEditorExtension<Options, Storage, Commands>;
}

/** Define a reusable extension, or supply defaults and a builder for a configurable one. */
export function defineExtension<Storage = undefined, Commands extends ExtensionCommands = {}>(
    config: EditorExtensionConfig<Storage, Commands>
): EditorExtension<Storage, Commands>;
export function defineExtension<
    Options extends object,
    Storage,
    Commands extends ExtensionCommands = {},
>(
    defaults: Options,
    build: (options: Readonly<Options>) => EditorExtensionConfig<Storage, Commands>
): ConfigurableEditorExtension<Options, Storage, Commands>;

export function defineExtension<
    Options extends object,
    Storage,
    Commands extends ExtensionCommands,
>(
    source: Options | EditorExtensionConfig<Storage, Commands>,
    build?: (options: Readonly<Options>) => EditorExtensionConfig<Storage, Commands>
): EditorExtension<Storage, Commands> {
    const key = Symbol();

    function descriptor(config: EditorExtensionConfig<Storage, Commands>) {
        const { name } = config;

        if (typeof name !== 'string' || !name.trim() || name.trim() !== name) {
            throw new Error('Expected a nonempty extension name without surrounding whitespace.');
        }

        if (config.priority !== undefined && !Number.isFinite(config.priority)) {
            throw new Error(`Invalid priority for extension '${name}'.`);
        }

        return {
            name,
            config: Object.freeze({ ...config }),
            [EXTENSION_KEY]: key,
            [CREATE_EXTENSION_REGISTRY]: createExtensionRegistry,
        };
    }

    if (!build) {
        return Object.freeze(descriptor(source as EditorExtensionConfig<Storage, Commands>));
    }

    const configure = (
        values: Options
    ): ConfigurableEditorExtension<Options, Storage, Commands> => {
        const options = Object.freeze({ ...values });

        return Object.freeze({
            ...descriptor(build(options)),
            options,
            configure: (overrides: Partial<Options>) => configure({ ...options, ...overrides }),
        });
    };

    return configure(source as Options);
}
