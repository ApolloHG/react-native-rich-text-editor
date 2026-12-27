import { catchThrown, mockNativeModule } from './helpers/NativeEditorBridgeV2Fixture';
import { createMentionsAddon, withMentionsSchema } from '../addons';
import { defineAtomNode, withAtomsSchema } from '../atoms';
import {
    createNativeEditorDocumentHandle,
    type EditorExtension,
    type EditorExtensions,
    type InputRule,
    type NativeEditorCreateConfig,
} from '../document';
import { defineExtension } from '../extensions';
import { MAX_INPUT_RULES } from '../InputRuleNormalization';
import { NativeEditorEngineBoundaryError } from '../NativeEditorBoundaryError';
import { defaultSchema, tiptapCompatibleSchema } from '../schemas';

const initialization = { type: 'localEmpty' } as const;

function inline(delimiter: string, markType: string): InputRule {
    return {
        kind: 'inline',
        open: delimiter,
        close: delimiter,
        action: { type: 'setMark', markType },
    };
}

function createDocument(config: Omit<NativeEditorCreateConfig, 'initialization'>) {
    createNativeEditorDocumentHandle({ initialization, ...config }).destroy();
    const calls = mockNativeModule.editorV2Create.mock.calls;

    return JSON.parse(calls[calls.length - 1][0]) as NativeEditorCreateConfig;
}

function expectRejected(config: Omit<NativeEditorCreateConfig, 'initialization'>, message: RegExp) {
    const before = mockNativeModule.editorV2Create.mock.calls.length;
    const error = catchThrown(() => createDocument(config));
    expect(error).toBeInstanceOf(NativeEditorEngineBoundaryError);

    expect(error).toMatchObject({
        code: 'CONFIG_INVALID',
        message: expect.stringMatching(message),
    });

    expect(mockNativeModule.editorV2Create).toHaveBeenCalledTimes(before);
}

const card = defineAtomNode({
    name: 'card',
    component: () => null,
    html: { tag: 'aside', staticAttrs: { 'data-type': 'card' } },
});

const emphasis = defineExtension({ mark: 'bold', delimiter: '**' }, ({ mark, delimiter }) => ({
    name: `shortcut-${mark}`,
    inputRules: [ inline(delimiter, mark) ],
}));

describe('extension registration at document creation', () => {
    it('keeps chained options local to each handle and preserves implicit native defaults when disabled', () => {
        const underline = emphasis.configure({ mark: 'underline' }).configure({ delimiter: '++' });
        const configured = createDocument({ extensions: [ underline ] });
        const original = createDocument({ extensions: [ emphasis ] });

        expect(configured.policy?.inputRules).toEqual({ rules: [ inline('++', 'underline') ] });
        expect(original.policy?.inputRules).toEqual({ rules: [ inline('**', 'bold') ] });

        expect(createDocument({ extensions: [ false, undefined, null ] })).toStrictEqual({
            initialization,
        });
    });

    it('preserves native defaults when a view contributes behavior and styling only', () => {
        const toolbar = defineExtension({
            name: 'toolbar',
            commands: ({ editor }) => ({ bold: () => editor.toggleMark('bold') }),
            theme: { paragraph: { color: '#336699' } },
            inputRules: [],
        });

        expect(createDocument({ extensions: [ toolbar ] })).toStrictEqual({ initialization });
    });

    it('rejects sparse and accessor-backed extension rules without evaluating getters', () => {
        const get = jest.fn(() => inline('**', 'bold'));
        const accessor = Object.defineProperty([], '0', { get, enumerable: true });

        for (const inputRules of [ new Array<InputRule>(1), accessor ]) {
            const extension = defineExtension({ name: 'emphasis', inputRules });
            expectRejected({ extensions: [ extension ] }, /policy\.inputRules\.rules/);
        }

        expect(get).not.toHaveBeenCalled();
    });

    it('orders behavior rules after host policy and validates the combined array before native creation', () => {
        const block = { kind: 'command', command: 'deleteBackward', action: { type: 'block' } } as const;
        const pair = { kind: 'pair', open: '(', close: ')' } as const;
        const paste = { kind: 'paste', find: '...', replace: '…' } as const;
        const pairing = defineExtension({ name: 'pairing', behaviorRules: [ pair ] });
        const replacement = defineExtension({ name: 'replacement', priority: 200, behaviorRules: [ paste ] });

        const wire = createDocument({
            policy: { behaviorRules: [ block ] },
            extensions: [ pairing, replacement ],
        });

        expect(wire.policy).toStrictEqual({ behaviorRules: [ block, paste, pair ] });

        expectRejected({
            policy: { behaviorRules: Array.from({ length: MAX_INPUT_RULES }, () => block) },
            extensions: [ pairing ],
        }, /policy\.behaviorRules/);

        const get = jest.fn(() => pair.open);
        const rule = Object.defineProperty({ ...pair }, 'open', { get });
        const invalid = defineExtension({ name: 'invalid', behaviorRules: [ rule ] });
        expectRejected({ extensions: [ invalid ] }, /policy\.behaviorRules/);
        expect(get).not.toHaveBeenCalled();
    });

    it('runs host rules first, then the highest priority ready extension with stable ties, before the preset', () => {
        const hostRule = inline('^^', 'code');
        const firstRule = inline('~~', 'strike');
        const secondRule = inline('++', 'underline');
        const prerequisiteRule = inline('**', 'bold');
        const dependentRule = inline('==', 'highlight');
        const trailingRule = inline('_', 'italic');

        const dependent = defineExtension({
            name: 'annotations',
            requires: [ 'highlight' ],
            priority: 500,
            inputRules: [ dependentRule ],
        });

        const bundle = defineExtension({
            name: 'formatting',
            extensions: [
                false,
                dependent,
                defineExtension({ name: 'strikethrough', inputRules: [ firstRule ] }),
                defineExtension({ name: 'italic', priority: 10, inputRules: [ trailingRule ] }),
            ],
        });

        const highlight = defineExtension({
            name: 'highlight',
            priority: 20,
            marks: { highlight: { toDOM: [ 'mark', 0 ] } },
            inputRules: [ prerequisiteRule ],
        });

        const policy = {
            readOnly: false,
            inputRules: { preset: 'markdown', rules: [ hostRule ] },
        } as const;

        const wire = createDocument({
            schema: tiptapCompatibleSchema,
            extensions: [
                defineExtension({ name: 'kit', extensions: [ null, bundle ] }),
                undefined,
                highlight,
                defineExtension({ name: 'underline', inputRules: [ secondRule ] }),
            ],
            policy,
        });

        expect(wire.policy).toStrictEqual({
            readOnly: false,
            inputRules: {
                preset: 'markdown',
                rules: [
                    hostRule,
                    firstRule,
                    secondRule,
                    prerequisiteRule,
                    dependentRule,
                    trailingRule,
                ],
            },
        });

        expect(wire.schema).toStrictEqual({
            nodes: tiptapCompatibleSchema.nodes,
            marks: [ ...tiptapCompatibleSchema.marks, { name: 'highlight', htmlTag: 'mark' } ],
        });

        expect(policy.inputRules.rules).toEqual([ hostRule ]);
    });

    it('serializes addon and atom schema contributions without leaking or starting JS view behavior', () => {
        const createStorage = jest.fn(() => ({ selected: false }));
        const onCreate = jest.fn();
        const commands = jest.fn(() => ({ reset: jest.fn() }));

        const extension = defineExtension({
            name: 'cards',
            atoms: [ card ],
            addons: [ createMentionsAddon({ trigger: '#', onSelect: jest.fn() }) ],
            theme: { paragraph: { color: '#336699' } },
            toolbarItems: [
                {
                    type: 'node',
                    nodeType: 'card',
                    label: 'Insert card',
                    icon: { type: 'glyph', text: '+' },
                },
            ],
            createStorage,
            commands,
            onCreate,
        });

        expect(createDocument({ extensions: [ extension ] })).toStrictEqual({
            initialization,
            schema: withAtomsSchema(withMentionsSchema(defaultSchema), [ card ]),
        });

        expect(createStorage).not.toHaveBeenCalled();
        expect(onCreate).not.toHaveBeenCalled();
        expect(commands).not.toHaveBeenCalled();
    });

    it('enforces the native custom rule limit across the host and extensions together', () => {
        const rules = Array.from({ length: MAX_INPUT_RULES }, (_, index) =>
            inline(`:${index}:`, 'code'));

        const extensions = [ emphasis ];
        const policy = { inputRules: { rules: rules.slice(1) } };
        const wire = createDocument({ extensions, policy });
        expect(wire.policy?.inputRules?.rules).toHaveLength(MAX_INPUT_RULES);

        expectRejected(
            { extensions, policy: { inputRules: { rules } } },
            /policy\.inputRules\.rules/
        );
    });

    it.each<[string, EditorExtensions, RegExp]>([
        [
            'a name repeated inside a bundle',
            [
                defineExtension({ name: 'kit', extensions: [ emphasis ] }),
                defineExtension({ name: emphasis.name }),
            ],
            /duplicate extension.*shortcut-bold/i,
        ],
        [
            'two configurations of one extension even when their names differ',
            [ emphasis, emphasis.configure({ mark: 'italic' }) ],
            /duplicate extension.*shortcut-italic/i,
        ],
        [
            'a missing dependency',
            [ defineExtension({ name: 'annotations', requires: [ 'comments' ] }), false ],
            /annotations.*missing.*comments/i,
        ],
        [
            'a dependency cycle',
            [
                defineExtension({ name: 'annotations', requires: [ 'comments' ] }),
                defineExtension({ name: 'comments', requires: [ 'annotations' ] }),
            ],
            /cycle.*annotations.*comments/i,
        ],
        [
            'an unbranded descriptor from JavaScript',
            [ { name: 'forged', config: { name: 'forged' } } as EditorExtension ],
            /defineExtension/,
        ],
        [
            'an unknown content symbol that would silently fall back to the default schema',
            [ defineExtension({ name: 'comments', nodes: { thread: { content: 'missingNode+' } } }) ],
            /invalid document schema/i,
        ],
        [
            'duplicate mention providers',
            [
                defineExtension({ name: 'people', addons: [ createMentionsAddon() ] }),
                defineExtension({ name: 'teams', addons: [ createMentionsAddon({ trigger: '#' }) ] }),
            ],
            /duplicate addon.*mentions/i,
        ],
        [
            'multiple renderers for the same atom',
            [
                defineExtension({ name: 'notes', atoms: [ card ] }),
                defineExtension({ name: 'tasks', atoms: [ { ...card, component: () => null } ] }),
            ],
            /duplicate extension atom.*card/i,
        ],
    ])('rejects %s before allocating a native handle', (_, extensions, error) => {
        expectRejected({ extensions }, error);
    });
});
