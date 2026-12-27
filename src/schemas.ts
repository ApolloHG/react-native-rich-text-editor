export {
    type AttrSpec,
    type DOMOutputSpec,
    type ParseDOMRule,
    type AttributeDOMOutputSpec,
    type NodeJSONProjection,
    type NodeHtmlRules,
    type NodeHtmlClassMap,
    type NodeSpec,
    type MarkSpec,
    type SchemaDefinition,
    type SchemaNodeSpec,
    type SchemaMarkSpec,
    type SchemaSpec,
    defineSchema,
} from './schemaDefinition';
export {
    type ImageNodeAttributes,
    type ResolvedDocumentSchema,
    IMAGE_NODE_NAME,
    imageNodeSpec,
    withImagesSchema,
    TASK_LIST_NODE_NAME,
    TASK_ITEM_NODE_NAME,
    withTaskListSchema,
    buildDocumentFragmentJson,
    buildImageFragmentJson,
    tiptapCompatibleSchemaSpec,
    tiptapCompatibleSchema,
    prosemirrorSchemaSpec,
    prosemirrorSchema,
    defaultSchemaSpec,
    defaultSchema,
} from './schemaPresets';
export { TABLE_NODE_NAMES, withTablesSchema } from './TableSchema';
export type {
    TableNamingPreset,
    TableNodeNames,
    TableRole,
    TablesSchemaOptions,
} from './TableTypes';
export { resolveDocumentDescriptor } from './schemaDocument';
