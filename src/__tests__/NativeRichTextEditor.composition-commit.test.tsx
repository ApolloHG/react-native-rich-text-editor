import './helpers/NativeRichTextEditorFixture';
import {
    mockNativeGetCaretRect,
    mockNativeBeginExternalComposition,
    mockNativeCancelExternalComposition,
    mockNativeModule,
    deferred,
    v2Runtime,
    V2_INITIAL_DOC,
    V2_DOC_B,
    V2_DOC_C,
    createV2LocalHandle,
    renderUpdateValue,
} from './helpers/NativeRichTextEditorFixture';
import { createRef } from 'react';

import { render, act } from '@testing-library/react-native';
import { NativeRichTextEditor, type NativeRichTextEditorRef } from '../NativeRichTextEditor';

import type { NativeEditorValueSource } from '../useNativeEditor';
import { NativeEditorLifecycleError } from '../NativeEditorBoundaryError';

function controlledResetEditor() {
    const handle = createV2LocalHandle(V2_INITIAL_DOC);
    const ref = createRef<NativeRichTextEditorRef>();
    const source = { editorId: handle.editorId, documentRevision: handle.bridge.getState().documentRevision };
    const onContentChangeJSON = jest.fn();

    const show = (valueJSON: typeof V2_INITIAL_DOC, valueSource?: NativeEditorValueSource) => (
        <NativeRichTextEditor
            documentHandle={handle}
            ref={ref}
            valueJSON={valueJSON}
            valueSource={valueSource}
            valueJSONUpdateMode={'reset'}
            onContentChangeJSON={onContentChangeJSON}
        />
    );

    return {
        handle,
        ref,
        source,
        onContentChangeJSON,
        show,
    };
}

describe('NativeRichTextEditor (v2 document mode)', () => {
    it('ignores JSON reset mode for controlled HTML, preserving history and composition', async() => {
        const handle = createV2LocalHandle(V2_INITIAL_DOC);
        const ref = createRef<NativeRichTextEditorRef>();

        const show = (value: string) => (
            <NativeRichTextEditor documentHandle={handle} ref={ref} value={value} valueJSONUpdateMode={'reset'} />
        );

        const view = render(show('<p>hello</p>'));
        await ref.current!.beginExternalTextComposition();
        view.rerender(show('<p>next</p>'));

        expect(mockNativeCancelExternalComposition).not.toHaveBeenCalled();
        expect(handle.bridge.getDocumentHtml()).toBe('<p>next</p>');
        expect(ref.current!.canUndo()).toBe(true);
        view.unmount();
        handle.destroy();
    });

    it('cancels composition before restoring the same controlled JSON with new source metadata', async() => {
        const { handle, ref, source, show } = controlledResetEditor();
        const view = render(show(V2_INITIAL_DOC, source));
        act(() => ref.current!.setContentJson(V2_DOC_B));
        await ref.current!.beginExternalTextComposition();
        await act(async() => view.rerender(show(V2_INITIAL_DOC, 'authoritative')));
        expect(mockNativeCancelExternalComposition).toHaveBeenCalledTimes(1);

        expect(mockNativeCancelExternalComposition.mock.invocationCallOrder[0]).toBeLessThan(
            mockNativeModule.editorV2ApplyLocalApi.mock.invocationCallOrder[0]
        );

        expect(handle.bridge.getDocumentJson()).toEqual(V2_INITIAL_DOC);
        view.unmount();
        handle.destroy();
    });

    it('does not discard provisional composition for a current or stale reset-mode echo', async() => {
        const { handle, ref, onContentChangeJSON, show } = controlledResetEditor();
        const view = render(show(V2_INITIAL_DOC));
        act(() => ref.current!.setContentJson(V2_DOC_B));
        act(() => ref.current!.setContentJson(V2_DOC_C));
        const session = await ref.current!.beginExternalTextComposition();
        await session.update('provisional');
        await act(async() => view.rerender(show(onContentChangeJSON.mock.calls[1][0])));
        await act(async() => view.rerender(show(onContentChangeJSON.mock.calls[0][0])));
        expect(mockNativeCancelExternalComposition).not.toHaveBeenCalled();
        expect(mockNativeModule.editorV2ApplyLocalApi).not.toHaveBeenCalled();
        expect(handle.bridge.getDocumentJson()).toEqual(V2_DOC_C);
        await session.cancel();
        view.unmount();
        handle.destroy();
    });

    it('waits for an in-flight native begin before cancelling composition for a reset', async() => {
        const { handle, ref, show } = controlledResetEditor();
        const begin = deferred<string>();
        const view = render(show(V2_INITIAL_DOC));
        mockNativeBeginExternalComposition.mockReturnValueOnce(begin.promise);
        const request = ref.current!.beginExternalTextComposition();
        await Promise.resolve();
        const sessionId = mockNativeBeginExternalComposition.mock.calls.at(-1)![0];
        await act(async() => view.rerender(show(V2_DOC_B)));
        expect(mockNativeModule.editorV2ApplyLocalApi).not.toHaveBeenCalled();

        await act(async() => {
            begin.resolve(JSON.stringify({ version: 1, type: 'active', sessionId }));
            await request;
        });

        expect(mockNativeCancelExternalComposition).toHaveBeenCalledWith(sessionId, 'documentChange');
        expect(handle.bridge.getDocumentJson()).toEqual(V2_DOC_B);
        await expect((await request).update('late')).rejects.toMatchObject({ code: 'EXTERNAL_COMPOSITION_ENDED' });
        view.unmount();
        handle.destroy();
    });

    it('rechecks the source revision after cancellation when another edit wins the race', async() => {
        const { handle, ref, source, show } = controlledResetEditor();
        const cancellation = deferred<string>();
        const view = render(show(V2_INITIAL_DOC, source));
        await ref.current!.beginExternalTextComposition();
        const sessionId = mockNativeBeginExternalComposition.mock.calls.at(-1)![0];
        mockNativeCancelExternalComposition.mockReturnValueOnce(cancellation.promise);
        view.rerender(show(V2_DOC_B, source));
        expect(mockNativeCancelExternalComposition).toHaveBeenCalledTimes(1);
        act(() => ref.current!.setContentJson(V2_DOC_C));

        await act(async() => {
            cancellation.resolve(JSON.stringify({
                version: 1, type: 'ended', sessionId, outcome: 'cancelled', cause: 'documentChange', text: '',
            }));

            await cancellation.promise;
        });

        expect(handle.bridge.getDocumentJson()).toEqual(V2_DOC_C);
        expect(mockNativeModule.editorV2ApplyLocalApi).not.toHaveBeenCalled();
        view.unmount();
        handle.destroy();
    });

    it('delivers only the latest controlled reset after cancellation completes', async() => {
        const { handle, ref, show } = controlledResetEditor();
        const cancellation = deferred<string>();
        const view = render(show(V2_INITIAL_DOC));

        await ref.current!.beginExternalTextComposition();
        const sessionId = mockNativeBeginExternalComposition.mock.calls.at(-1)![0];
        mockNativeCancelExternalComposition.mockReturnValueOnce(cancellation.promise);
        mockNativeModule.editorV2ApplyLocalApi.mockClear();

        view.rerender(show(V2_DOC_B));

        expect(mockNativeCancelExternalComposition).toHaveBeenCalledWith(
            sessionId,
            'documentChange'
        );

        view.rerender(show(V2_DOC_C));

        expect(mockNativeCancelExternalComposition).toHaveBeenCalledTimes(1);
        expect(mockNativeModule.editorV2ApplyLocalApi).not.toHaveBeenCalled();

        await act(async() => {
            cancellation.resolve(
                JSON.stringify({
                    version: 1,
                    type: 'ended',
                    sessionId,
                    outcome: 'cancelled',
                    cause: 'documentChange',
                    text: '',
                })
            );

            await cancellation.promise;
        });

        expect(mockNativeModule.editorV2ApplyLocalApi).toHaveBeenCalledTimes(1);
        expect(handle.bridge.getDocumentJson()).toEqual(V2_DOC_C);

        expect(mockNativeCancelExternalComposition.mock.invocationCallOrder.at(-1)).toBeLessThan(
            mockNativeModule.editorV2ApplyLocalApi.mock.invocationCallOrder[0]
        );

        view.unmount();
        handle.destroy();
    });

    it('does not reset after cancellation rejection and emits the typed failure', async() => {
        const handle = createV2LocalHandle(V2_INITIAL_DOC);
        const ref = createRef<NativeRichTextEditorRef>();
        const received: unknown[] = [];

        const cancellationError = new NativeEditorLifecycleError({
            domain: 'lifecycle',
            code: 'EXTERNAL_COMPOSITION_CANCEL_FAILED',
            message: 'Could not cancel external composition',
            requestId: null,
            operationIndex: null,
            limit: null,
            actual: null,
            details: null,
        });

        handle.addErrorListener(error => received.push(error));

        const { rerender } = render(
            <NativeRichTextEditor
                ref={ref}
                documentHandle={handle}
                valueJSON={V2_INITIAL_DOC}
                valueJSONUpdateMode={'reset'}
            />
        );

        await ref.current!.beginExternalTextComposition();
        mockNativeCancelExternalComposition.mockRejectedValueOnce(cancellationError);
        mockNativeModule.editorV2ApplyLocalApi.mockClear();

        rerender(
            <NativeRichTextEditor
                ref={ref}
                documentHandle={handle}
                valueJSON={V2_DOC_B}
                valueJSONUpdateMode={'reset'}
            />
        );

        await act(async() => Promise.resolve());

        expect(mockNativeModule.editorV2ApplyLocalApi).not.toHaveBeenCalled();
        expect(mockNativeCancelExternalComposition).toHaveBeenCalledTimes(1);
        expect(received).toHaveLength(1);
        expect(received[0]).toBeInstanceOf(NativeEditorLifecycleError);
        expect(received[0]).toMatchObject({ code: 'EXTERNAL_COMPOSITION_CANCEL_FAILED' });
        handle.destroy();
    });

    it('keeps provisional composition out of the document and uses the normal commit path once', async() => {
        const handle = createV2LocalHandle(V2_INITIAL_DOC);
        const ref = createRef<NativeRichTextEditorRef>();
        const onContentChange = jest.fn();
        const onContentChangeJSON = jest.fn();
        const onLocalCommit = jest.fn();

        const { getByTestId } = render(
            <NativeRichTextEditor
                ref={ref}
                documentHandle={handle}
                onContentChange={onContentChange}
                onContentChangeJSON={onContentChangeJSON}
                onLocalCommit={onLocalCommit}
            />
        );

        const session = await ref.current!.beginExternalTextComposition();
        mockNativeModule.editorV2ApplyInput.mockClear();
        mockNativeModule.editorV2ApplyCommand.mockClear();
        mockNativeModule.editorV2ApplyLocalApi.mockClear();
        mockNativeModule.editorV2ReplaceDocument.mockClear();

        await session.update('provisional');

        expect(mockNativeModule.editorV2ApplyInput).not.toHaveBeenCalled();
        expect(mockNativeModule.editorV2ApplyCommand).not.toHaveBeenCalled();
        expect(mockNativeModule.editorV2ApplyLocalApi).not.toHaveBeenCalled();
        expect(mockNativeModule.editorV2ReplaceDocument).not.toHaveBeenCalled();
        expect(onContentChange).not.toHaveBeenCalled();
        expect(onContentChangeJSON).not.toHaveBeenCalled();
        expect(onLocalCommit).not.toHaveBeenCalled();

        v2Runtime.module.editorV2ApplyInput(
            handle.editorId,
            JSON.stringify({
                version: 1,
                requestId: '1',
                baseDocumentRevision: handle.bridge.getState().documentRevision,
                text: '!',
            })
        );

        act(() => {
            getByTestId('native-editor-view').props.onEditorUpdate({
                nativeEvent: {
                    editorId: handle.editorId,
                    updateJson: renderUpdateValue(handle.editorId),
                    documentRevision: handle.bridge.getState().documentRevision,
                },
            });
        });

        expect(onLocalCommit).toHaveBeenCalledTimes(1);
        expect(onContentChange).toHaveBeenCalledTimes(1);
        expect(onContentChangeJSON).toHaveBeenCalledTimes(1);

        const secondSession = await ref.current!.beginExternalTextComposition();
        const secondSessionId = mockNativeBeginExternalComposition.mock.calls.at(-1)![0];

        act(() => {
            getByTestId('native-editor-view').props.onExternalTextCompositionEnd({
                nativeEvent: {
                    editorId: handle.editorId,
                    resultJson: JSON.stringify({
                        version: 1,
                        type: 'ended',
                        sessionId: secondSessionId,
                        outcome: 'cancelled',
                        cause: 'interaction',
                        text: '',
                    }),
                },
            });
        });

        await expect(secondSession.cancel()).resolves.toBeUndefined();
        expect(onLocalCommit).toHaveBeenCalledTimes(1);
        expect(onContentChange).toHaveBeenCalledTimes(1);
        expect(onContentChangeJSON).toHaveBeenCalledTimes(1);
        handle.destroy();
    });

    it('parses getCaretRect JSON from the native view', async() => {
        const handle = createV2LocalHandle(V2_INITIAL_DOC);
        const ref = createRef<NativeRichTextEditorRef>();
        render(<NativeRichTextEditor ref={ref} documentHandle={handle} />);

        mockNativeGetCaretRect.mockReturnValue(
            JSON.stringify({
                x: 1, y: 2, width: 3, height: 4, editorWidth: 100, editorHeight: 50,
            })
        );

        let rect: unknown;

        await act(async() => {
            rect = await ref.current!.getCaretRect();
        });

        expect(rect).toEqual({
            x: 1,
            y: 2,
            width: 3,
            height: 4,
            editorWidth: 100,
            editorHeight: 50,
        });

        mockNativeGetCaretRect.mockReturnValue(null);

        await act(async() => {
            rect = await ref.current!.getCaretRect();
        });

        expect(rect).toBeNull();

        mockNativeGetCaretRect.mockReturnValue('{"x":1}');

        await act(async() => {
            rect = await ref.current!.getCaretRect();
        });

        expect(rect).toBeNull();
        handle.destroy();
    });

    it('passes placeholder, accessibility props, and theme through to the native view', () => {
        const handle = createV2LocalHandle(V2_INITIAL_DOC);

        const { getByTestId } = render(
            <NativeRichTextEditor
                documentHandle={handle}
                placeholder={'Write something…'}
                accessibilityLabel={'Body'}
                accessibilityHint={'Message body editor'}
                theme={{ paragraph: { fontSize: 17 } }}
            />
        );

        const view = getByTestId('native-editor-view');
        expect(view.props.placeholder).toBe('Write something…');
        expect(view.props.accessibilityLabel).toBe('Body');
        expect(view.props.accessibilityHint).toBe('Message body editor');

        expect(JSON.parse(view.props.themeJson as string)).toEqual({
            version: 1,
            styles: { paragraph: { fontSize: 17 } },
        });

        handle.destroy();
    });
});
