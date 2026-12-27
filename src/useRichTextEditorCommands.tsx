import type { TextAlign } from './TextAlignment';
import { useCallback, useImperativeHandle, useLayoutEffect, useMemo, useRef } from 'react';
import type { EditorExtensionRuntime } from './useEditorExtensions';
import { type AtomAttrsUpdate } from './atoms';
import { AtomUpdateAttrsError, type AtomInstance } from './atomInstances';
import { InlineNodeUpdateError, type EditorNodeUpdateError } from './nodeUpdateErrors';
import { type InlineNodeUpdate, type RichTextEditorInlineNodePressEvent } from './inlineNodes';
import { resolveAtomAttrsUpdate } from './atomUpdates';
import { COMMAND_NOT_APPLICABLE_ERROR_CODE, isRevisionMismatchError, NativeEditorErrorBase } from './NativeEditorBoundaryError';
import {
    destroyedHandleError,
    invalidV2ResultError,
    localOperationError,
} from './NativeEditorResultNormalization';
import { normalizeTableCommand } from './TableNormalization';
import { type TableCommand } from './TableTypes';
import {
    type DocumentJSON,
    type MarkdownImportOptions,
    type NativeEditorCommandRequest,
    type NativeEditorMutationOutcome,
} from './NativeEditorBridge';
import { type EditorToolbarHeadingLevel } from './EditorToolbar';
import { buildImageFragmentJson, type ImageNodeAttributes } from './schemas';
import {
    createExternalCompositionLifecycleError,
    type ExternalTextCompositionOptions,
    type ExternalTextCompositionSession,
} from './ExternalTextComposition';
import { type useRichTextEditorState } from './useRichTextEditorState';
import { type useRichTextEditorUpdates } from './useRichTextEditorUpdates';
import { parseCaretRectJson, publicSelection } from './RichTextEditorSerialization';
import { type RichTextEditorRef, type RichTextEditorCaretRect } from './RichTextEditorTypes';
import { activeTextColor, SET_TEXT_COLOR_COMMAND } from './TextColor';
import { canonicalEditorColor } from './EditorStyleSheetNormalization';
import { warnUndeclaredNodeTypes } from './schemaNodeTypeWarning';
import { requireMarkdownFlavor, requireMarkdownSource } from './MarkdownOptions';

const MUTATION_REJECTED_MESSAGE = 'NativeRichTextEditor: mutation rejected while editable is false';
const ENGINE_NOT_READY_MESSAGE = 'NativeRichTextEditor: the editor document is not ready';

const TRANSACTION_NOT_APPLICABLE_MESSAGE = 'The transaction does not apply to the current document and selection';

const TABLE_COMMAND_NOT_APPLICABLE_MESSAGE =
    'NativeRichTextEditor: the table command does not apply to the current document and selection';

const NODE_UPDATE_NOT_READY_MESSAGE = 'The editor is not ready';
const NODE_UPDATE_NOT_EDITABLE_MESSAGE = 'The editor is not editable';
const NODE_UPDATE_STALE_REVISION_MESSAGE = 'The document changed before the node was updated';
const NODE_UPDATE_NOT_APPLICABLE_MESSAGE = 'The node update does not apply to the current document';
const NODE_UPDATE_FAILED_MESSAGE = 'The node update failed';
const NODE_UPDATE_UNEXPECTED_OUTCOME_MESSAGE = 'Unexpected node update outcome';
const ATOM_MISSING_MESSAGE = 'The atom no longer exists in the document';

export function useRichTextEditorCommands(
    context: Pick<
        ReturnType<typeof useRichTextEditorState>,
        | 'editable'
        | 'documentHandle'
        | 'isCurrentStateBinding'
        | 'latestRevisionRef'
        | 'atomStateRef'
        | 'bridge'
        | 'document'
        | 'nativeViewRef'
        | 'activeStateRef'
        | 'isFocusedRef'
        | 'documentDescriptor'
        | 'onRequestLinkRef'
        | 'selectionRef'
        | 'onRequestImageRef'
        | 'onRequestTextColorRef'
        | 'ref'
        | 'externalCompositionManager'
    > &
        Pick<
            ReturnType<typeof useRichTextEditorUpdates>,
            'refreshAtomsFromUpdate' | 'afterLocalEngineMutation' | 'pushEngineUpdateToView'
        >,
    extensions?: EditorExtensionRuntime
) {
    const {
        editable,
        documentHandle,
        isCurrentStateBinding,
        latestRevisionRef,
        atomStateRef,
        bridge,
        refreshAtomsFromUpdate,
        document,
        afterLocalEngineMutation,
        pushEngineUpdateToView,
        nativeViewRef,
        activeStateRef,
        isFocusedRef,
        documentDescriptor,
        onRequestLinkRef,
        selectionRef,
        onRequestImageRef,
        onRequestTextColorRef,
        ref,
        externalCompositionManager,
    } = context;

    const editableRef = useRef(editable);

    editableRef.current = editable;

    const applyNodeUpdateCommand = useCallback(
        (
            NodeUpdateError: typeof EditorNodeUpdateError,
            buildRequest: (latestDocumentRevision: string) => NativeEditorCommandRequest
        ): Promise<void> =>
            new Promise<void>(resolve => {
                const latestDocumentRevision = latestRevisionRef.current;

                if (!isCurrentStateBinding() || documentHandle.isDestroyed || latestDocumentRevision == null) {
                    throw new NodeUpdateError('not-ready', NODE_UPDATE_NOT_READY_MESSAGE);
                }

                if (!editableRef.current) {
                    throw new NodeUpdateError('not-applicable', NODE_UPDATE_NOT_EDITABLE_MESSAGE);
                }

                const request = buildRequest(latestDocumentRevision);

                if (!isCurrentStateBinding()) {
                    throw new NodeUpdateError('not-ready', NODE_UPDATE_NOT_READY_MESSAGE);
                }

                let outcome;

                try {
                    outcome = bridge.applyCommand(request);
                } catch (error) {
                    if (isRevisionMismatchError(error)) {
                        refreshAtomsFromUpdate(bridge.renderState());
                        document.refresh();
                        throw new NodeUpdateError(
                            'stale-revision',
                            NODE_UPDATE_STALE_REVISION_MESSAGE
                        );
                    }

                    if (
                        error instanceof NativeEditorErrorBase &&
                        (error.code === 'ENGINE_NOT_READY' ||
                            error.code === 'ENGINE_DESTROYING' ||
                            error.code === 'ENGINE_DESTROYED')
                    ) {
                        throw new NodeUpdateError('not-ready', NODE_UPDATE_NOT_READY_MESSAGE);
                    }

                    throw new NodeUpdateError(
                        'engine-error',
                        error instanceof Error ? error.message : NODE_UPDATE_FAILED_MESSAGE
                    );
                }

                if (outcome.type === 'notApplicable') {
                    refreshAtomsFromUpdate(bridge.renderState());
                    document.refresh();
                    throw new NodeUpdateError('not-applicable', NODE_UPDATE_NOT_APPLICABLE_MESSAGE);
                }

                if (outcome.type !== 'transaction') {
                    throw new NodeUpdateError(
                        'engine-error',
                        NODE_UPDATE_UNEXPECTED_OUTCOME_MESSAGE
                    );
                }

                afterLocalEngineMutation();
                resolve();
            }),
        [ afterLocalEngineMutation,
            bridge,
            document,
            documentHandle.isDestroyed,
            isCurrentStateBinding,
            latestRevisionRef,
            refreshAtomsFromUpdate ]
    );

    const updateAtomAttrs = useCallback(
        (
            atomKey: string,
            nodeType: string,
            expectedDocPos: number,
            expectedDocumentVersion: string | null,
            hasStableKey: boolean,
            update: AtomAttrsUpdate
        ): Promise<void> =>
            applyNodeUpdateCommand(AtomUpdateAttrsError, baseDocumentRevision => {
                const instance = atomStateRef.current.instances.find(
                    candidate => candidate.key === atomKey && candidate.nodeType === nodeType
                );

                if (
                    instance == null ||
                    (!hasStableKey &&
                        (atomStateRef.current.documentVersion !== expectedDocumentVersion ||
                            instance.docPos !== expectedDocPos))
                ) {
                    throw new AtomUpdateAttrsError('not-applicable', ATOM_MISSING_MESSAGE);
                }

                return {
                    baseDocumentRevision,
                    command: {
                        type: 'updateNodeAttrs',
                        docPos: instance.docPos,
                        attrs: resolveAtomAttrsUpdate(instance.attrs, update),
                    },
                };
            }),
        [ applyNodeUpdateCommand, atomStateRef ]
    );

    const updateInlineNode = useCallback(
        (event: RichTextEditorInlineNodePressEvent, update: InlineNodeUpdate): Promise<void> =>
            applyNodeUpdateCommand(InlineNodeUpdateError, () => ({
                baseDocumentRevision: event.documentVersion,
                command: {
                    type: 'updateInlineNode',
                    docPos: event.docPos,
                    nodeType: event.nodeType,
                    attrs: update.attrs,
                    text: update.text,
                },
            })),
        [ applyNodeUpdateCommand ]
    );

    const runAtomAction = useCallback(
        async(
            ownsBinding: () => boolean,
            instance: AtomInstance,
            documentVersion: string | null,
            action: 'select' | 'delete' | 'before' | 'after'
        ) => { // eslint-disable-line @typescript-eslint/require-await -- Preserve promise rejection for validation errors.
            if (
                !ownsBinding() ||
                documentHandle.isDestroyed ||
                latestRevisionRef.current == null
            ) {
                throw new AtomUpdateAttrsError('not-ready', 'The editor is not ready.');
            }

            if (action === 'delete' && !editableRef.current) {
                throw new AtomUpdateAttrsError('not-applicable', 'The editor is not editable.');
            }

            const current = atomStateRef.current.instances.find(
                candidate =>
                    candidate.key === instance.key && candidate.nodeType === instance.nodeType
            );

            if (
                !current ||
                (!instance.hasStableKey &&
                    (documentVersion !== atomStateRef.current.documentVersion ||
                        current.docPos !== instance.docPos))
            ) {
                throw new AtomUpdateAttrsError('not-applicable', 'The atom no longer exists.');
            }

            try {
                const baseDocumentRevision = latestRevisionRef.current;

                const selection = bridge.setSelection({
                    baseDocumentRevision,
                    selection: {
                        type: 'atom',
                        docPos: current.docPos,
                        edge: action === 'select' || action === 'delete' ? 'node' : action,
                    },
                });

                if (selection.type !== 'transaction') {
                    throw new AtomUpdateAttrsError(
                        'not-applicable',
                        'The atom could not be selected.'
                    );
                }

                if (!isCurrentStateBinding()) {
                    throw new AtomUpdateAttrsError('not-ready', NODE_UPDATE_NOT_READY_MESSAGE);
                }

                if (action === 'delete') {
                    const outcome = bridge.applyCommand({
                        baseDocumentRevision,
                        command: { type: 'deleteBackward' },
                    });

                    if (outcome.type !== 'transaction') {
                        throw new AtomUpdateAttrsError(
                            'not-applicable',
                            'The atom could not be deleted.'
                        );
                    }

                    afterLocalEngineMutation();
                } else {
                    pushEngineUpdateToView();
                    document.refresh();

                    if (isCurrentStateBinding() && action !== 'select') {
                        nativeViewRef.current?.focus?.();
                    }
                }
            } catch (error) {
                if (error instanceof AtomUpdateAttrsError) {
                    throw error;
                }

                if (isRevisionMismatchError(error)) {
                    refreshAtomsFromUpdate(bridge.renderState());
                    document.refresh();
                    throw new AtomUpdateAttrsError(
                        'stale-revision',
                        'The document changed before the atom action.'
                    );
                }

                throw new AtomUpdateAttrsError(
                    'engine-error',
                    error instanceof Error ? error.message : String(error)
                );
            }
        },
        [ afterLocalEngineMutation,
            atomStateRef,
            bridge,
            document,
            documentHandle.isDestroyed,
            isCurrentStateBinding,
            latestRevisionRef,
            nativeViewRef,
            pushEngineUpdateToView,
            refreshAtomsFromUpdate ]
    );

    const rejectWhenNotEditable = useCallback(() => {
        if (!editableRef.current) {
            throw localOperationError('MUTATION_REJECTED', MUTATION_REJECTED_MESSAGE);
        }
    }, []);

    const guardViewMutation = useCallback(
        <Args extends unknown[],>(operation: (...args: Args) => void) => (...args: Args) => {
            if (!isCurrentStateBinding()) {
                return;
            }

            rejectWhenNotEditable();
            operation(...args);
        },
        [ isCurrentStateBinding, rejectWhenNotEditable ]
    );

    const runEngineMutation = useCallback(
        (
            invoke: (revision: string) => NativeEditorMutationOutcome,
            rejectionMessage?: string,
            revision?: string
        ) => {
            if (!isCurrentStateBinding()) {
                return;
            }

            if (documentHandle.isDestroyed) {
                throw destroyedHandleError();
            }

            rejectWhenNotEditable();
            const baseDocumentRevision = revision ?? latestRevisionRef.current;

            if (baseDocumentRevision == null) {
                if (rejectionMessage) {
                    throw localOperationError('ENGINE_NOT_READY', ENGINE_NOT_READY_MESSAGE);
                }

                return;
            }

            let outcome;

            try {
                outcome = invoke(baseDocumentRevision);
            } catch (error) {
                if (isRevisionMismatchError(error)) {
                    document.refresh();

                    if (!rejectionMessage) {
                        return;
                    }
                }

                throw error;
            }

            if (outcome.type === 'notApplicable') {
                if (rejectionMessage) {
                    throw localOperationError(COMMAND_NOT_APPLICABLE_ERROR_CODE, rejectionMessage);
                }

                return;
            }

            if (outcome.type !== 'transaction') {
                throw invalidV2ResultError();
            }

            if (outcome.changed) {
                afterLocalEngineMutation();

                return;
            }

            pushEngineUpdateToView();
            document.refresh();
        },
        [ afterLocalEngineMutation,
            document,
            documentHandle,
            isCurrentStateBinding,
            latestRevisionRef,
            pushEngineUpdateToView,
            rejectWhenNotEditable ]
    );

    const runTableCommand = useCallback(
        async(command: TableCommand): Promise<void> => { // eslint-disable-line @typescript-eslint/require-await -- Preserve promise rejection for validation errors.
            const request = normalizeTableCommand(command);

            runEngineMutation(
                baseDocumentRevision =>
                    request.kind === 'selection'
                        ? bridge.setSelection({ baseDocumentRevision, selection: request.selection })
                        : bridge.applyCommand({ baseDocumentRevision, command: request.command }),
                TABLE_COMMAND_NOT_APPLICABLE_MESSAGE
            );
        },
        [ bridge, runEngineMutation ]
    );

    const applyEngineCommand = useCallback(
        (command: Record<string, unknown>) => {
            runEngineMutation(baseDocumentRevision =>
                bridge.applyCommand({ command, baseDocumentRevision }));
        },
        [ bridge, runEngineMutation ]
    );

    const commandToggleMark = useCallback(
        (markType: string) => applyEngineCommand({ type: 'toggleMark', markType }),
        [ applyEngineCommand ]
    );

    const commandSetMark = useCallback(
        (markType: string, attrs: Record<string, unknown>) =>
            applyEngineCommand({ type: 'setMark', markType, attrs }),
        [ applyEngineCommand ]
    );

    const commandUnsetMark = useCallback(
        (markType: string) => applyEngineCommand({ type: 'unsetMark', markType }),
        [ applyEngineCommand ]
    );

    const commandSetLink = useCallback(
        (href: string) => {
            const trimmedHref = href.trim();

            if (!trimmedHref) {
                return;
            }

            commandSetMark('link', { href: trimmedHref });
        },
        [ commandSetMark ]
    );

    const commandUnsetLink = useCallback(
        () => commandUnsetMark('link'),
        [ commandUnsetMark ]
    );

    const commandSetTextColor = useCallback(
        (color: string | null) => {
            const canonical = color === null ? null : canonicalEditorColor(color);

            if (color === null || canonical !== null) {
                applyEngineCommand({ type: SET_TEXT_COLOR_COMMAND, color: canonical });
            }
        },
        [ applyEngineCommand ]
    );

    const commandToggleBlockquote = useCallback(
        () => applyEngineCommand({ type: 'toggleBlockquote' }),
        [ applyEngineCommand ]
    );

    const commandSetTextAlign = useCallback(
        (align: TextAlign | null) => applyEngineCommand(align === null
            ? { type: 'unsetTextAlign' }
            : { type: 'setTextAlign', align }),
        [ applyEngineCommand ]
    );

    const commandUnsetTextAlign = useCallback(
        () => commandSetTextAlign(null),
        [ commandSetTextAlign ]
    );

    const commandToggleHeading = useCallback(
        (level: EditorToolbarHeadingLevel) => applyEngineCommand({ type: 'toggleHeading', level }),
        [ applyEngineCommand ]
    );

    const commandSetParagraph = useCallback(
        () => applyEngineCommand({ type: 'setParagraph' }),
        [ applyEngineCommand ]
    );

    const commandToggleList = useCallback(
        (listType: string) => {
            if (activeStateRef.current.nodes[listType] === true) {
                applyEngineCommand({ type: 'unwrapFromList' });

                return;
            }

            applyEngineCommand({
                type: 'applyListType',
                listType,
            });
        },
        [ activeStateRef, applyEngineCommand ]
    );

    const commandIndentListItem = useCallback(
        () => applyEngineCommand({ type: 'indentListItem' }),
        [ applyEngineCommand ]
    );

    const commandOutdentListItem = useCallback(
        () => applyEngineCommand({ type: 'outdentListItem' }),
        [ applyEngineCommand ]
    );

    const commandInsertNode = useCallback(
        (nodeType: string) => applyEngineCommand({ type: 'insertNode', nodeType }),
        [ applyEngineCommand ]
    );

    const commandInsertImage = useCallback(
        (src: string, attrs?: Omit<ImageNodeAttributes, 'src'>) => {
            applyEngineCommand({
                type: 'insertContentJson',
                json: buildImageFragmentJson({ src, ...attrs }, documentDescriptor),
            });
        },
        [ applyEngineCommand, documentDescriptor ]
    );

    const commandInsertText = useCallback(
        (text: string) => {
            if (!text) {
                return;
            }

            runEngineMutation(baseDocumentRevision =>
                bridge.applyInput({ text, baseDocumentRevision }));
        },
        [ bridge, runEngineMutation ]
    );

    const commandInsertContentHtml = useCallback(
        (html: string) => applyEngineCommand({ type: 'insertContentHtml', html }),
        [ applyEngineCommand ]
    );

    const commandInsertContentMarkdown = useCallback(
        (markdown: string, options?: MarkdownImportOptions) =>
            applyEngineCommand({
                type: 'insertContentMarkdown',
                markdown: requireMarkdownSource(markdown),
                flavor: requireMarkdownFlavor(options),
            }),
        [ applyEngineCommand ]
    );

    const commandInsertContentJson = useCallback(
        (doc: DocumentJSON) => {
            if (__DEV__) {
                warnUndeclaredNodeTypes('insertContentJson', doc, documentDescriptor.schema);
            }

            applyEngineCommand({ type: 'insertContentJson', json: doc });
        },
        [ applyEngineCommand, documentDescriptor ]
    );

    const openLinkRequest = useCallback(() => {
        const linkAttrs = activeStateRef.current.markAttrs?.link;

        onRequestLinkRef.current?.({
            href: typeof linkAttrs?.href === 'string' ? linkAttrs.href : undefined,
            isActive: activeStateRef.current.marks.link === true,
            selection: selectionRef.current,
            setLink: commandSetLink,
            unsetLink: commandUnsetLink,
        });
    }, [ activeStateRef,
        commandSetLink,
        commandUnsetLink,
        onRequestLinkRef,
        selectionRef ]);

    const openTextColorRequest = useCallback(() => {
        onRequestTextColorRef.current?.({
            color: activeTextColor(activeStateRef.current) ?? undefined,
            selection: selectionRef.current,
            setColor: commandSetTextColor,
            unsetColor: () => commandSetTextColor(null),
        });
    }, [ activeStateRef, commandSetTextColor, onRequestTextColorRef, selectionRef ]);

    const openImageRequest = useCallback(() => {
        onRequestImageRef.current?.({
            selection: selectionRef.current,
            insertImage: commandInsertImage,
        });
    }, [ commandInsertImage, onRequestImageRef, selectionRef ]);

    const editorHandle = useMemo(
        (): RichTextEditorRef => ({
            extension(definition) {
                if (!extensions) {
                    throw new Error(`Extension '${definition.name}' is not installed in this editor.`);
                }

                return extensions.get(definition);
            },
            transaction(commands, options) {
                runEngineMutation(
                    baseDocumentRevision =>
                        bridge.applyTransaction({ baseDocumentRevision, commands, history: options?.history }),
                    TRANSACTION_NOT_APPLICABLE_MESSAGE,
                    options?.baseDocumentRevision
                );
            },
            focus() {
                if (isCurrentStateBinding()) {
                    nativeViewRef.current?.focus?.();
                }
            },
            blur() {
                if (isCurrentStateBinding()) {
                    nativeViewRef.current?.blur?.();
                }
            },
            supportsExternalTextComposition() {
                return isCurrentStateBinding() && externalCompositionManager.supports();
            },
            beginExternalTextComposition(
                options?: ExternalTextCompositionOptions
            ): Promise<ExternalTextCompositionSession> {
                if (!isCurrentStateBinding() || !editableRef.current) {
                    return Promise.reject(
                        createExternalCompositionLifecycleError(
                            'EXTERNAL_COMPOSITION_UNAVAILABLE',
                            'The editor view is not editable'
                        )
                    );
                }

                return externalCompositionManager.begin(options);
            },
            toggleMark: commandToggleMark,
            setMark: commandSetMark,
            unsetMark: commandUnsetMark,
            setTextColor: commandSetTextColor,
            setLink: commandSetLink,
            unsetLink: commandUnsetLink,
            toggleBlockquote: commandToggleBlockquote,
            toggleHeading: commandToggleHeading,
            setParagraph: commandSetParagraph,
            setTextAlign: commandSetTextAlign,
            unsetTextAlign: commandUnsetTextAlign,
            toggleList: commandToggleList,
            indentListItem: commandIndentListItem,
            outdentListItem: commandOutdentListItem,
            insertNode: commandInsertNode,
            insertImage: commandInsertImage,
            insertText: commandInsertText,
            insertContentHtml: commandInsertContentHtml,
            insertContentJson: commandInsertContentJson,
            insertContentMarkdown: commandInsertContentMarkdown,
            setContent: guardViewMutation(document.setContent),
            setContentJson: guardViewMutation(document.setContentJson),
            setContentMarkdown: guardViewMutation(document.setContentMarkdown),
            clearContent: guardViewMutation(document.clearContent),
            getContent: document.getContent,
            getContentJson: document.getContentJson,
            getContentMarkdown: document.getContentMarkdown,
            getIsEmpty: document.getIsEmpty,
            getTextContent: document.getTextContent,
            async getCaretRect(): Promise<RichTextEditorCaretRect | null> {
                const nativeView = isCurrentStateBinding() ? nativeViewRef.current : null;

                if (!nativeView?.getCaretRect) {
                    return null;
                }

                const raw = await Promise.resolve(nativeView.getCaretRect());

                return parseCaretRectJson(raw);
            },
            undo: guardViewMutation(document.undo),
            redo: guardViewMutation(document.redo),
            canUndo: document.canUndo,
            canRedo: document.canRedo,
            runTableCommand,
            updateInlineNode,
        }),
        [ extensions,
            bridge,
            runEngineMutation,
            commandToggleMark,
            commandSetMark,
            commandUnsetMark,
            commandSetTextColor,
            commandSetLink,
            commandUnsetLink,
            commandToggleBlockquote,
            commandToggleHeading,
            commandSetParagraph,
            commandSetTextAlign,
            commandUnsetTextAlign,
            commandToggleList,
            commandIndentListItem,
            commandOutdentListItem,
            commandInsertNode,
            commandInsertImage,
            commandInsertText,
            commandInsertContentHtml,
            commandInsertContentJson,
            commandInsertContentMarkdown,
            guardViewMutation,
            document.setContent,
            document.setContentJson,
            document.setContentMarkdown,
            document.clearContent,
            document.getContent,
            document.getContentJson,
            document.getContentMarkdown,
            document.getIsEmpty,
            document.getTextContent,
            document.undo,
            document.redo,
            document.canUndo,
            document.canRedo,
            runTableCommand,
            updateInlineNode,
            nativeViewRef,
            externalCompositionManager,
            isCurrentStateBinding ]
    );

    const editorHandleRef = useRef(editorHandle);

    editorHandleRef.current = editorHandle;

    useLayoutEffect(() => {
        if (extensions && document.isReady && !documentHandle.isDestroyed) {
            return extensions.mount(editorHandleRef.current, documentDescriptor, () => ({
                documentRevision: latestRevisionRef.current,
                selection: publicSelection(selectionRef.current),
                activeState: activeStateRef.current,
                isFocused: isFocusedRef.current,
                editable: editableRef.current,
            }));
        }
    }, [ extensions,
        document.isReady,
        documentHandle,
        documentDescriptor,
        latestRevisionRef,
        selectionRef,
        activeStateRef,
        isFocusedRef ]);

    useImperativeHandle(ref, () => editorHandle, [ editorHandle ]);

    return {
        editorHandleRef,
        openLinkRequest,
        openImageRequest,
        openTextColorRequest,
        commandSetTextColor,
        editableRef,
        runAtomAction,
        updateAtomAttrs,
        commandToggleMark,
        commandToggleList,
        commandToggleHeading,
        commandSetParagraph,
        commandSetTextAlign,
        commandToggleBlockquote,
        commandInsertNode,
        commandIndentListItem,
        commandOutdentListItem,
    };
}
