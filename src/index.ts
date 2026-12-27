export type { TextAlign } from './TextAlignment';

export * from './editor';

export { TableToolbar, type TableToolbarProps } from './TableToolbar';
export {
    TABLE_TOOLBAR_ACTIONS,
    useTableToolbar,
    type TableToolbarAction,
    type TableToolbarActionSpec,
    type TableToolbarIdentity,
    type TableToolbarOptions,
    type TableToolbarState,
} from './useTableToolbar';
export {
    placeTableToolbar,
    type Rect as TableToolbarRect,
    type Size as TableToolbarSize,
} from './TableToolbarPlacement';

export type {
    ExternalTextCompositionEndCause,
    ExternalTextCompositionEndEvent,
    ExternalTextCompositionOptions,
    ExternalTextCompositionSession,
} from './ExternalTextComposition';

export * from './viewer';

export {
    EditorToolbar,
    DEFAULT_EDITOR_TOOLBAR_ITEMS,
    type EditorToolbarProps,
    type EditorToolbarItem,
    type EditorToolbarLeafItem,
    type EditorToolbarGroupChildItem,
    type EditorToolbarGroupItem,
    type EditorToolbarGroupPresentation,
    type EditorToolbarGroupDisclosure,
    type EditorToolbarGroupIconSource,
    type EditorToolbarIcon,
    type EditorToolbarImageIcon,
    type EditorToolbarIconRenderProps,
    type EditorToolbarIconRenderer,
    type EditorToolbarButtonStyle,
    type EditorToolbarTextColorSwatch,
    type EditorToolbarDefaultIconId,
    type EditorToolbarSFSymbolIcon,
    type EditorToolbarMaterialIcon,
    type EditorToolbarCommand,
    type EditorToolbarHeadingLevel,
    type EditorToolbarListType,
    type EditorToolbarItemPlacement,
} from './EditorToolbar';
export type {
    EditorContentInsets,
    EditorTheme,
    EditorTextStyle,
    EditorLinkTheme,
    EditorHeadingTheme,
    EditorListTheme,
    EditorOrderedListNumberingScheme,
    EditorOrderedListMarkerTheme,
    EditorHorizontalRuleTheme,
    EditorBlockquoteTheme,
    EditorCodeBlockTheme,
    EditorMentionTheme,
    EditorMentionNodeTheme,
    EditorMentionSuggestionsTheme,
    EditorMentionSuggestionOptionTheme,
    EditorToolbarTheme,
    EditorToolbarAppearance,
    EditorFontStyle,
    EditorFontWeight,
} from './EditorTheme';
export { serializeEditorTheme } from './EditorTheme';

export { EditorStyleSheet } from './EditorStyleSheet';
export type {
    EditorStyleProp,
    EditorStyleRule,
    EditorStyleMap,
    EditorTypographyStyle,
    EditorBorderStyle,
    EditorPaddingStyle,
    EditorMarginStyle,
    EditorSurfaceStyle,
    EditorBoxStyle,
    EditorInlineStyle,
    EditorImageStyle,
    EditorListStyle,
    EditorListMarkerStyle,
    EditorCheckboxAppearance,
    EditorTaskCheckboxStyle,
    EditorHorizontalRuleStyle,
    EditorMentionStyle,
    EditorInlineNodeStyle,
} from './EditorStyleSheetTypes';

export {
    createMentionsAddon,
    type EditorAddon,
    type EditorAddonEntry,
    type MentionsAddon,
    type MentionsAddonOptions,
    type MentionPressEvent,
    type CodeHighlightingAddon,
    type CodeHighlightingAddonOptions,
} from './EditorAddon';

export {
    MENTION_NODE_NAME,
    mentionNodeSpec,
    withMentionsSchema,
    buildMentionFragmentJson,
    type EditorAddons,
    type MentionsAddonConfig,
    type MentionSuggestion,
    type MentionQueryChangeEvent,
    type MentionFragmentOptions,
    type MentionSelectionAttrsEvent,
    type MentionThemeResolveEvent,
    type MentionSelectEvent,
    type EditorAddonEvent,
} from './addons';

export {
    defineAtomNode,
    withAtomsSchema,
    serializeEditorAtoms,
    type AtomAttrsUpdate,
    type AtomEditorActions,
    type InferAtomAttrs,
    type AtomComponent,
    type AtomComponentProps,
    type AtomNodeConfig,
    type AtomNodeDefinition,
    type SerializedEditorAtoms,
} from './atoms';

export {
    AtomUpdateAttrsError,
    DEFAULT_ATOM_CHIP_HEIGHT,
    NATIVE_VOID_BLOCK_TYPES,
    applyRenderPatch,
    atomSelected,
    collectAtomInstances,
    type AtomInstance,
    type AtomUpdateAttrsErrorCode,
} from './atomInstances';

export {
    EditorNodeUpdateError,
    InlineNodeUpdateError,
    type EditorNodeUpdateErrorCode,
} from './nodeUpdateErrors';

export type {
    InlineNodePressEvent,
    InlineNodeUpdate,
    RichTextEditorInlineNodePressEvent,
} from './inlineNodes';

export {
    defineSchema,
    defaultSchema,
    defaultSchemaSpec,
    prosemirrorSchema,
    prosemirrorSchemaSpec,
    tiptapCompatibleSchema,
    tiptapCompatibleSchemaSpec,
    IMAGE_NODE_NAME,
    imageNodeSpec,
    withImagesSchema,
    TASK_LIST_NODE_NAME,
    TASK_ITEM_NODE_NAME,
    withTaskListSchema,
    TABLE_NODE_NAMES,
    withTablesSchema,
    buildDocumentFragmentJson,
    buildImageFragmentJson,
    resolveDocumentDescriptor,
    type ResolvedDocumentSchema,
    type SchemaDefinition,
    type SchemaSpec,
    type SchemaNodeSpec,
    type SchemaMarkSpec,
    type NodeSpec,
    type NodeHtmlRules,
    type NodeHtmlClassMap,
    type NodeJSONProjection,
    type MarkSpec,
    type AttrSpec,
    type ParseDOMRule,
    type DOMOutputSpec,
    type AttributeDOMOutputSpec,
    type ImageNodeAttributes,
    type TableNamingPreset,
    type TableNodeNames,
    type TableRole,
    type TablesSchemaOptions,
} from './schemas';

export {
    createYjsCollaborationController,
    useYjsCollaboration,
    type YjsCollaborationOptions,
    type YjsCollaborationState,
    type YjsTransportStatus,
    type LocalAwarenessState,
    type LocalAwarenessUser,
    type UseYjsCollaborationResult,
    type YjsCollaborationController,
    type YjsCollaborationEditorBindings,
} from './YjsCollaboration';

export * from './document';

export {
    DEFAULT_EDITOR_IMAGE_LOADING_POLICY,
    HARD_EDITOR_IMAGE_LOADING_POLICY,
    resolveEditorImageLoadingPolicy,
    type EditorImageLoadingPolicy,
    type ResolvedEditorImageLoadingPolicy,
} from './ImageLoadingPolicy';

export {
    DEFAULT_EDITOR_RESOURCE_LIMITS,
    HARD_EDITOR_RESOURCE_LIMITS,
    DEFAULT_MAX_TABLE_GRID_SLOTS,
    HARD_MAX_TABLE_GRID_SLOTS,
    resolveEditorResourceLimits,
    type EditorCollaborationLimits,
    type EditorEditingLimits,
    type EditorResourceLimits,
    type ResolvedEditorResourceLimits,
} from './ResourceLimits';

export {
    COMMAND_NOT_APPLICABLE_ERROR_CODE,
    NATIVE_EDITOR_BOUNDARY_ERROR_CODES,
    NATIVE_EDITOR_NON_RETRYABLE_CODES,
    NativeEditorBoundaryError,
    NativeEditorErrorBase,
    NativeEditorEngineBoundaryError,
    NativeEditorDocumentError,
    NativeEditorOperationError,
    NativeEditorLifecycleError,
    NativeEditorSnapshotError,
    NativeEditorTransportError,
    NativeEditorNonRetryableError,
    parseNativeBoundaryError,
    type NativeEditorBoundaryErrorCode,
    type NativeEditorErrorDomain,
    type NativeEditorError,
} from './NativeEditorBoundaryError';

export type {
    TableCellSelection,
    TableCellStep,
    TableCommand,
    TableDirection,
    TableEdge,
    TableHeaderTarget,
    TableSelectionGeometry,
} from './TableTypes';

export type { AtomViewport } from './AtomHost';

export {
    useEditorToolbarMentionState,
    type EditorToolbarMentionState,
} from './EditorToolbarRegistry';
