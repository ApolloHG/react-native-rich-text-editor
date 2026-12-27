import type { NodeSpec, SchemaDefinition } from './schemaDefinition';

/** Node name mentions are stored under in the document. */
export const MENTION_NODE_NAME = 'mention';

/**
 * The mention node spec: a void inline node that round-trips arbitrary
 * app-defined attributes. Add it through {@link withMentionsSchema} rather
 * than assembling it by hand.
 */
export function mentionNodeSpec(): NodeSpec {
    return {
        name: MENTION_NODE_NAME,
        content: '',
        group: 'inline',
        role: 'inline',
        isVoid: true,
        // Mention nodes round-trip arbitrary app-defined metadata (id, kind,
        // mentionSuggestionChar, mentionTheme, and anything supplied via
        // MentionSuggestion.attrs / resolveSelectionAttrs) that this fixed
        // attrs map cannot enumerate. Opt out of the schema-declared-attrs
        // filter that Rust's set_json ingestion otherwise applies.
        allowUndeclaredAttrs: true,
        attrs: {
            label: { default: null },
        },
    };
}

/**
 * Return `schema` with the mention node added, or `schema` unchanged when it
 * already declares one. Apply it when creating the document handle for an
 * editor that uses mentions.
 *
 * @example
 * ```ts
 * createNativeEditorDocumentHandle({
 *     initialization: { type: 'localEmpty' },
 *     schema: withMentionsSchema(defaultSchema),
 * });
 * ```
 */
export function withMentionsSchema(schema: SchemaDefinition): SchemaDefinition {
    const hasMentionNode = schema.nodes.some(node => node.name === MENTION_NODE_NAME);

    if (hasMentionNode) {
        return schema;
    }

    return {
        ...schema,
        nodes: [ ...schema.nodes, mentionNodeSpec() ],
    };
}
