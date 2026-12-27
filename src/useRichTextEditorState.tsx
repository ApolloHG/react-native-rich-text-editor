import {
    DEFAULT_EDITOR_TOOLBAR_ITEMS,
    setActiveEditorToolbarFrameOwnerForEditor,
    setEditorToolbarMentionState,
    useEditorToolbarFrames,
    type EditorToolbarItem,
} from './EditorToolbar';
import type React from 'react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
    _assertNativeEditorDocumentHandle,
    _getNativeEditorDocumentHandleDescriptor,
    type DocumentJSON,
    type ReadonlyActiveState,
    type Selection,
} from './NativeEditorBridge';
import { type AtomComponent } from './atoms';
import { normalizeDocumentJson } from './schemaDocument';
import { ExternalTextCompositionManager } from './ExternalTextComposition';
import { useNativeEditorBinding } from './useNativeEditor';
import { normalizeEditorAddons, type MentionQueryChangeEvent } from './addons';
import { type AtomViewport } from './AtomHost';
import { useFocusPreservingFrames } from './useFocusPreservingFrames';
import { type RichTextEditorDocumentProps, type RichTextEditorRef } from './RichTextEditorTypes';
import {
    useSerializedValue,
    EMPTY_ACTIVE_STATE,
    type AtomRenderState,
    allocateToolbarFrameOwnerId,
} from './RichTextEditorSerialization';
import {
    type NativeEditorViewHandle,
    type ExternalCompositionDisposalToken,
    type NativeAtomPosition,
    type TableToolbarSelection,
    type SelectionEventActiveState,
} from './RichTextEditorNativeTypes';

export function useRichTextEditorState(
    {
        documentHandle,
        documentRevision,
        value,
        valueJSON,
        valueJSONRevision,
        valueJSONUpdateMode,
        valueSource,
        placeholder,
        editable = true,
        pasteMode = 'rich',
        autoFocus = false,
        autoCapitalize,
        autoCorrect,
        keyboardType,
        androidInputOptions,
        heightBehavior = 'autoGrow',
        showToolbar = true,
        toolbarPlacement = 'keyboard',
        toolbarItems = DEFAULT_EDITOR_TOOLBAR_ITEMS,
        renderToolbarIcon,
        onToolbarAction,
        onRequestLink,
        onRequestImage,
        onRequestTextColor,
        onPressInlineNode,
        imageLoadingPolicy,
        accessibilityLabel,
        accessibilityHint,
        style,
        containerStyle,
        theme,
        addons: addonDescriptors,
        atoms,
        atomsInteractive = true,
        virtualizeAtoms = false,
        atomViewport,
        remoteSelections,
        tableDirection,
        tableToolbar,
        allowImageResizing = true,
        allowFontScaling = true,
        onDocumentChange,
        onContentChange,
        onContentChangeJSON,
        onSelectionChange,
        onTableSelectionGeometryChange,
        onActiveStateChange,
        onHistoryStateChange,
        onFocus,
        onBlur,
        focusPreservingRefs,
        onLocalCommit,
    }: RichTextEditorDocumentProps,
    ref: React.ForwardedRef<RichTextEditorRef>
) {
    const addons = useMemo(() => normalizeEditorAddons(addonDescriptors), [ addonDescriptors ]);
    _assertNativeEditorDocumentHandle(documentHandle);

    const documentDescriptor = _getNativeEditorDocumentHandleDescriptor(documentHandle);

    const registeredAtomTypeKey = JSON.stringify((atoms ?? []).map(atom => atom.name));

    const registeredAtomTypes = useMemo(
        () => new Set(JSON.parse(registeredAtomTypeKey) as string[]),
        [ registeredAtomTypeKey ]
    );

    const atomComponents = useMemo(() => {
        const components = new Map<string, AtomComponent>();

        for (const atom of atoms ?? []) {
            if (!components.has(atom.name)) {
                components.set(atom.name, atom.component);
            }
        }

        return components;
    }, [ atoms ]);

    const serializedValueJson = useSerializedValue(
        value == null ? valueJSON : undefined,
        doc => JSON.stringify(normalizeDocumentJson(doc, documentDescriptor)),
        valueJSONRevision,
        documentHandle
    );

    const controlledValueJSON = useMemo(
        () =>
            serializedValueJson == null
                ? undefined
                : (JSON.parse(serializedValueJson) as DocumentJSON),
        [ serializedValueJson ]
    );

    const bridge = documentHandle.bridge;

    const editorId = documentHandle.editorId;

    const nativeViewRef = useRef<NativeEditorViewHandle | null>(null);

    const externalCompositionManager = useMemo(
        () => new ExternalTextCompositionManager(editorId, () => nativeViewRef.current),
        [ editorId ]
    );

    const managerDisposalsRef = useRef(
        new Map<ExternalTextCompositionManager, ExternalCompositionDisposalToken>()
    );

    useEffect(() => {
        const managerDisposals = managerDisposalsRef.current;
        const pendingDisposal = managerDisposals.get(externalCompositionManager);

        if (pendingDisposal != null) {
            pendingDisposal.cancelled = true;
            managerDisposals.delete(externalCompositionManager);
        }

        return () => {
            const token: ExternalCompositionDisposalToken = { cancelled: false };
            managerDisposals.set(externalCompositionManager, token);

            void Promise.resolve().then(() => {
                if (
                    token.cancelled ||
                    managerDisposals.get(externalCompositionManager) !== token
                ) {
                    return;
                }

                managerDisposals.delete(externalCompositionManager);
                externalCompositionManager.dispose();
            });
        };
    }, [ externalCompositionManager ]);

    const latestRevisionRef = useRef<string | null>(null);

    const { document, binding, isCurrentStateBinding } = useNativeEditorBinding({
        handle: documentHandle,
        value,
        valueJSON: controlledValueJSON,
        valueSource,
        valueJSONUpdateMode,
        revisionSignal: documentRevision ?? null,
        onDocumentChange(event) {
            latestRevisionRef.current = event.documentRevision;
            onDocumentChange?.(event);
        },
        onContentChange,
        onContentChangeJSON,
        onHistoryStateChange,
        onLocalCommit,
    }, externalCompositionManager);

    const onSelectionChangeRef = useRef(onSelectionChange);

    onSelectionChangeRef.current = onSelectionChange;

    const onTableSelectionGeometryChangeRef = useRef(onTableSelectionGeometryChange);

    onTableSelectionGeometryChangeRef.current = onTableSelectionGeometryChange;

    const onActiveStateChangeRef = useRef(onActiveStateChange);

    onActiveStateChangeRef.current = onActiveStateChange;

    const onFocusRef = useRef(onFocus);

    onFocusRef.current = onFocus;

    const onBlurRef = useRef(onBlur);

    onBlurRef.current = onBlur;

    const onToolbarActionRef = useRef(onToolbarAction);

    onToolbarActionRef.current = onToolbarAction;

    const onRequestLinkRef = useRef(onRequestLink);

    onRequestLinkRef.current = onRequestLink;

    const onRequestImageRef = useRef(onRequestImage);

    onRequestImageRef.current = onRequestImage;

    const onRequestTextColorRef = useRef(onRequestTextColor);

    onRequestTextColorRef.current = onRequestTextColor;

    const onPressInlineNodeRef = useRef(onPressInlineNode);

    onPressInlineNodeRef.current = onPressInlineNode;

    const onLocalCommitRef = useRef(onLocalCommit);

    onLocalCommitRef.current = onLocalCommit;

    const addonsRef = useRef(addons);

    addonsRef.current = addons;

    const [ activeState, setActiveState ] = useState<ReadonlyActiveState>(EMPTY_ACTIVE_STATE);

    const [ pushedUpdate, setPushedUpdate ] = useState<{
        json: string;
        resetJson?: string;
        revision: number;
        editorId: string;
    } | null>(null);

    const [ autoGrowHeight, setAutoGrowHeight ] = useState<number | null>(null);

    const [ isFocused, setIsFocused ] = useState(false);

    const [ tableSelection, setTableSelection ] = useState<TableToolbarSelection | null>(null);

    const [ mentionQuery, setMentionQuery ] = useState<MentionQueryChangeEvent | null>(null);

    const [ atomState, setAtomState ] = useState<AtomRenderState>({
        blocks: [],
        instanceBlocks: [],
        instances: [],
        documentVersion: null,
        hasOnlyStableAtomKeys: true,
    });

    const atomStateRef = useRef(atomState);

    const [ selectedKeys, setSelectedKeys ] = useState<ReadonlySet<string>>(new Set());

    const [ atomContentWidth, setAtomContentWidth ] = useState<number | null>(null);

    const [ atomPositions, setAtomPositions ] = useState<ReadonlyMap<string, NativeAtomPosition>>(
        new Map()
    );

    const [ nativeAtomViewport, setNativeAtomViewport ] = useState<AtomViewport>();

    const warnedUnknownAtomTypesRef = useRef(new Set<string>());

    const renderSeedEditorIdRef = useRef<string | null>(null);

    const activeStateRef = useRef<ReadonlyActiveState>(EMPTY_ACTIVE_STATE);

    const activeStateKeyRef = useRef<string | null>(null);

    const selectionEventActiveStateRef = useRef<SelectionEventActiveState | null>(null);

    const selectionRef = useRef<Selection>({ type: 'text', anchor: 0, head: 0 });

    const scalarSelectionRef = useRef({ anchor: 0, head: 0 });

    const isFocusedRef = useRef(false);

    const toolbarFrameOwnerIdRef = useRef<number | null>(null);

    if (toolbarFrameOwnerIdRef.current == null) {
        toolbarFrameOwnerIdRef.current = allocateToolbarFrameOwnerId();
    }

    const toolbarFrameOwnerId = toolbarFrameOwnerIdRef.current;

    const registeredToolbarFrames = useEditorToolbarFrames(toolbarFrameOwnerId);

    const { frames: suppliedFocusPreservingFrames, refresh: refreshFocusPreservingFrames } =
        useFocusPreservingFrames(focusPreservingRefs, editable && isFocused);

    const pushRevisionRef = useRef(0);

    const lastPushedEngineRevisionRef = useRef<string | null>(null);

    const lastNativeDrivenRevisionRef = useRef<string | null>(null);

    const lastAcceptedNativeCommitRevisionRef = useRef<string | null>(null);
    const latestPresentedStateRevisionRef = useRef<string | null>(null);

    const didObserveInitialRevisionRef = useRef(false);

    const toolbarItemsSerializationCacheRef = useRef<{
        toolbarItems: readonly EditorToolbarItem[];
        editable: boolean;
        isLinkActive: boolean;
        allowsLink: boolean;
        canRequestLink: boolean;
        canRequestImage: boolean;
        canInsertImage: boolean;
        canRequestTextColor: boolean;
        isTextColorActive: boolean;
        allowsTextColor: boolean;
        serialized: string;
    } | null>(null);

    const revisionScopeEditorIdRef = useRef(editorId);

    const latestRevisionScopeEditorIdRef = useRef<string | null>(editorId);

    const pendingFocusedRebindRef = useRef<{
        editorId: string;
        anchor: number;
        head: number;
    } | null>(null);

    const didRebindRevisionScope = revisionScopeEditorIdRef.current !== editorId;

    if (didRebindRevisionScope) {
        pendingFocusedRebindRef.current = null;

        if (isFocusedRef.current && document.isReady) {
            pendingFocusedRebindRef.current = {
                editorId,
                ...scalarSelectionRef.current,
            };
        } else if (isFocusedRef.current) {
            isFocusedRef.current = false;
            setIsFocused(false);
        }

        revisionScopeEditorIdRef.current = editorId;
        latestRevisionScopeEditorIdRef.current = null;
        latestRevisionRef.current = null;
        selectionRef.current = { type: 'text', anchor: 0, head: 0 };
        activeStateRef.current = EMPTY_ACTIVE_STATE;
        activeStateKeyRef.current = null;
        selectionEventActiveStateRef.current = null;
        toolbarItemsSerializationCacheRef.current = null;
        setActiveState(EMPTY_ACTIVE_STATE);
        setTableSelection(null);
        setPushedUpdate(null);
        setAutoGrowHeight(null);

        const emptyAtomState: AtomRenderState = {
            blocks: [],
            instanceBlocks: [],
            instances: [],
            documentVersion: null,
            hasOnlyStableAtomKeys: true,
        };

        atomStateRef.current = emptyAtomState;
        renderSeedEditorIdRef.current = null;
        setAtomState(emptyAtomState);
        setSelectedKeys(new Set());
        setAtomContentWidth(null);
        setAtomPositions(new Map());
        pushRevisionRef.current = 0;
        lastPushedEngineRevisionRef.current = null;
        lastNativeDrivenRevisionRef.current = null;
        lastAcceptedNativeCommitRevisionRef.current = null;
        latestPresentedStateRevisionRef.current = null;
        didObserveInitialRevisionRef.current = false;
    } else if (latestRevisionScopeEditorIdRef.current === editorId) {
        latestRevisionRef.current = document.documentRevision;
    }

    useEffect(() => {
        if (heightBehavior !== 'autoGrow') {
            setAutoGrowHeight(null);
        }
    }, [ heightBehavior ]);

    // A changed handle initially shares the previous hook render. Do not
    // trust that render's revision: establish the new mutation base only by
    // reading the currently bound handle after the rebind commits.
    useLayoutEffect(() => {
        if (latestRevisionScopeEditorIdRef.current === editorId || documentHandle.isDestroyed) {
            return;
        }

        latestRevisionRef.current = documentHandle.bridge.getState().documentRevision;
        latestRevisionScopeEditorIdRef.current = editorId;
    }, [ documentHandle, editorId ]);

    useEffect(
        () => () => {
            setActiveEditorToolbarFrameOwnerForEditor(toolbarFrameOwnerId, false);
            setEditorToolbarMentionState(toolbarFrameOwnerId, null);
        },
        [ editorId, toolbarFrameOwnerId ]
    );

    return {
        atomStateRef,
        setSelectedKeys,
        bridge,
        registeredAtomTypes,
        setAtomState,
        selectionRef,
        document,
        documentHandle,
        renderSeedEditorIdRef,
        editorId,
        scalarSelectionRef,
        activeStateRef,
        setActiveState,
        activeStateKeyRef,
        selectionEventActiveStateRef,
        onActiveStateChangeRef,
        pushRevisionRef,
        lastPushedEngineRevisionRef,
        setPushedUpdate,
        pendingFocusedRebindRef,
        toolbarFrameOwnerId,
        onFocusRef,
        didRebindRevisionScope,
        didObserveInitialRevisionRef,
        lastNativeDrivenRevisionRef,
        onLocalCommitRef,
        editable,
        latestRevisionRef,
        nativeViewRef,
        documentDescriptor,
        onRequestLinkRef,
        onRequestImageRef,
        onRequestTextColorRef,
        onPressInlineNodeRef,
        ref,
        externalCompositionManager,
        lastAcceptedNativeCommitRevisionRef,
        latestPresentedStateRevisionRef,
        binding,
        isCurrentStateBinding,
        onSelectionChangeRef,
        onTableSelectionGeometryChangeRef,
        isFocusedRef,
        setIsFocused,
        onBlurRef,
        heightBehavior,
        setAutoGrowHeight,
        setAtomContentWidth,
        setNativeAtomViewport,
        setAtomPositions,
        onToolbarActionRef,
        addonsRef,
        setMentionQuery,
        mentionQuery,
        addons,
        isFocused,
        theme,
        imageLoadingPolicy,
        androidInputOptions,
        remoteSelections,
        atoms,
        atomState,
        atomComponents,
        warnedUnknownAtomTypesRef,
        atomContentWidth,
        atomPositions,
        atomViewport,
        virtualizeAtoms,
        nativeAtomViewport,
        selectedKeys,
        atomsInteractive,
        activeState,
        onRequestLink,
        onRequestImage,
        onRequestTextColor,
        onPressInlineNode,
        toolbarItemsSerializationCacheRef,
        toolbarItems,
        renderToolbarIcon,
        toolbarPlacement,
        showToolbar,
        containerStyle,
        style,
        autoGrowHeight,
        pushedUpdate,
        registeredToolbarFrames,
        suppliedFocusPreservingFrames,
        refreshFocusPreservingFrames,
        accessibilityLabel,
        accessibilityHint,
        placeholder,
        autoFocus,
        pasteMode,
        autoCapitalize,
        autoCorrect,
        keyboardType,
        allowImageResizing,
        allowFontScaling,
        tableDirection,
        tableToolbar,
        tableSelection,
        setTableSelection,
        onToolbarAction,
    };
}
