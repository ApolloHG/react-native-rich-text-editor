jest.mock('expo-modules-core', () => ({ requireNativeModule: jest.fn() }));

import { buildV2CreateRequest } from '../NativeEditorCreateConfig';
import { defineExtension } from '../extensions';
import { createMentionsAddon } from '../EditorAddon';
import { defineAtomNode } from '../atoms';
import { composeExtensionSchema, type ExtensionSchema } from '../extensionSchema';
import { HEADING_LEVELS } from '../schemaPresets';
import { defaultSchema, tiptapCompatibleSchema, type SchemaDefinition } from '../schemas';

const card = defineAtomNode({
    name: 'card',
    component: () => null,
    html: { tag: 'div', staticAttrs: { 'data-type': 'card' } },
});

describe('extension schema composition', () => {
    it('sends attributes on projected variants, marks and later contributions through V2 creation', () => {
        const tone = { default: 'neutral', enum: [ 'neutral', 'warning' ] };
        const shared = { attrs: { tone } };
        const before = JSON.stringify(defaultSchema);

        const { configJson, documentDescriptor } = buildV2CreateRequest({
            initialization: { type: 'localEmpty' },
            extensions: [
                defineExtension({
                    name: 'annotations',
                    attributes: [
                        {
                            types: [ 'paragraph',
                                'heading',
                                'link',
                                'callout',
                                'highlight' ],
                            attrs: { annotation: { default: { tags: [] } } },
                        },
                        { types: [ 'h2' ], attrs: { subtitle: { default: '' } } },
                    ],
                }),
                defineExtension({
                    name: 'callouts',
                    addons: [ createMentionsAddon() ],
                    atoms: [ card ],
                    nodes: {
                        callout: {
                            ...shared,
                            group: 'block',
                            content: 'block+',
                            toDOM: [ 'aside', 0 ],
                        },
                    },
                    marks: { highlight: { ...shared, toDOM: [ 'mark', 0 ] } },
                }),
            ],
        });

        const wire = JSON.parse(configJson).schema as SchemaDefinition;
        const headings = wire.nodes.filter(node => node.json?.type === 'heading');
        const annotation = { default: { tags: [] } };

        expect(headings.map(node => node.json?.attrs?.level)).toEqual(HEADING_LEVELS);

        for (const heading of headings) {
            expect(heading.attrs).toMatchObject({ textAlign: { default: null }, annotation });

            expect(heading.attrs?.subtitle).toEqual(
                heading.name === 'h2' ? { default: '' } : undefined
            );
        }

        expect(wire.nodes.find(node => node.name === 'paragraph')?.attrs).toMatchObject({
            annotation,
        });

        expect(wire.marks.find(mark => mark.name === 'link')?.attrs).toEqual({
            href: {},
            annotation,
        });

        expect(documentDescriptor.schema.marks).toContainEqual({
            name: 'highlight',
            htmlTag: 'mark',
            attrs: { tone, annotation },
        });

        expect(documentDescriptor.schema.nodes).toEqual(
            expect.arrayContaining([
                expect.objectContaining({
                    name: 'callout',
                    htmlTag: 'aside',
                    attrs: { tone, annotation },
                }),
                expect.objectContaining({ name: 'mention', allowUndeclaredAttrs: true }),
                expect.objectContaining(card.nodeSpec),
            ])
        );

        expect(JSON.stringify(defaultSchema)).toBe(before);
        expect(shared.attrs).toEqual({ tone });
    });

    it.each<[string, ExtensionSchema]>([
        [ 'heading', { nodes: { heading: { group: 'block' } } } ],
        [ 'h2', { marks: { h2: {} } } ],
        [ 'bold', { marks: { bold: {} } } ],
        [ 'mention', { nodes: { mention: {} } } ],
        [ 'card', { marks: { card: {} } } ],
        [
            'h1',
            {
                nodes: {
                    title: {
                        attrs: { depth: { default: 1 } },
                        toDOM: { switchOn: 'depth', cases: { 1: [ 'h1', 0 ] } },
                    },
                },
            },
        ],
    ])('rejects a conflicting declaration of %s', (name, contribution) => {
        const extension = { name: 'conflict', ...contribution };

        expect(() => composeExtensionSchema(defaultSchema, [ extension ], [ card ], true)).toThrow(
            `Extension 'conflict' duplicates schema type '${name}'`
        );
    });

    it.each([ 'span', 'mark' ])('rejects an ambiguous <%s> mark in the composed schema', tag => {
        const highlight = defineExtension({
            name: 'highlight',
            marks: { highlight: { toDOM: [ 'mark', 0 ] } },
        });

        const review = defineExtension({ name: 'review', marks: { review: { toDOM: [ tag, 0 ] } } });

        expect(() =>
            buildV2CreateRequest({
                initialization: { type: 'localEmpty' },
                extensions: [ highlight, review ],
            })).toThrow(`'review' duplicates mark tag <${tag}>. Omit the tag`);
    });

    it('detects ambiguous HTML import rules shared by an atom and an extension node', () => {
        const nodes = {
            callout: {
                group: 'block',
                content: 'block+',
                html: { tag: 'div', staticAttrs: { 'data-style': 'warning' } },
            },
        };

        expect(() =>
            composeExtensionSchema(defaultSchema, [ { name: 'warnings', nodes } ], [ card ], false)).toThrow(/ambiguous.*'callout'.*'card'/);
    });

    it.each([
        [ 'heading', 'level', /heading\.level/ ],
        [ 'paragraph', 'textAlign', /paragraph\.textAlign/ ],
        [ 'link', 'href', /link\.href/ ],
        [ 'missing', 'annotation', /unknown type 'missing'/ ],
        [ 'card', 'annotation', /'card'.*HTML mapping/ ],
        [ 'taskItem', 'annotation', /'taskItem'.*HTML mapping/ ],
    ] as const)('rejects invalid attribute %s.%s', (type, name, error) => {
        const attributes = [ { types: [ type ], attrs: { [name]: { default: null } } } ];
        const extensions = [ { name: 'annotations', attributes } ];

        expect(() =>
            composeExtensionSchema(tiptapCompatibleSchema, extensions, [ card ], false)).toThrow(error);
    });

    it('rejects overlapping public and native attribute targets across extensions', () => {
        const attrs = { rank: { default: 1 } };

        const extensions = [
            { name: 'ranking', attributes: [ { types: [ 'heading' ], attrs } ] },
            { name: 'titles', attributes: [ { types: [ 'h1' ], attrs } ] },
        ];

        expect(() => composeExtensionSchema(defaultSchema, extensions, [], false)).toThrow(
            'Extension \'titles\' duplicates attribute \'h1.rank\''
        );
    });
});
