export type * from './extensions';

export {
    useNativeEditorDocument,
    type NativeEditorDocumentChangeEvent,
    type NativeEditorValueSource,
    type UseNativeEditorDocumentOptions,
    type UseNativeEditorDocumentReturn,
} from './useNativeEditor';

export type {
    Selection,
    ActiveState,
    ReadonlyActiveState,
    HistoryState,
    EditorUpdate,
    RenderBlocksPatch,
    NativeEditorAtomicRenderSnapshot,
    DocumentJSON,
    MarkdownFlavor,
    MarkdownExportOptions,
    MarkdownImportOptions,
    TextContentOptions,
    CollaborationPeer,
} from './NativeEditorBridge';

export {
    createNativeEditorDocumentHandle,
    createNativeEditorLocalAwarenessCellSelection,
    createNativeEditorLocalAwarenessSelection,
    type NativeEditorDocumentHandle,
    type NativeCollaborationProtocolAdapter,
    type NativeCollaborationProtocolAdapterAction,
    type NativeCollaborationProtocolAdapterContext,
    type NativeCollaborationProtocolAdapterEvent,
    type NativeCollaborationProtocolAdapterResult,
    type NativeCollaborationProtocolFrame,
    type NativeCollaborationTransportConfig,
    type NativeCollaborationTransportDiagnostics,
    type NativeCollaborationTransportEvent,
    type NativeEditorLocalAwarenessIntent,
    type NativeEditorLocalAwarenessSelection,
    type InputRule,
    type InputRules,
    type NativeEditorCreateConfig,
    type NativeEditorState,
    type NativeEditorInitialization,
    type NativeEditorInitialSelection,
    type NativeEditorPeerInfo,
    type NativeEditorRoomSnapshot,
    type NativeEditorSnapshotMetadata,
    type NativeEditorSnapshotScope,
} from './NativeEditorBridge';
