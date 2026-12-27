import {
    createV2LocalHandle,
    deferred,
    mockNativeModule,
    V2_INITIAL_DOC,
    V2_DOC_B,
    v2Runtime,
} from './helpers/NativeRichTextEditorFixture';
import { createRef, StrictMode, Suspense } from 'react';
import { View } from 'react-native';
import { act, render, renderHook } from '@testing-library/react-native';
import { RichTextEditor, type RichTextEditorRef, useRichTextEditor } from '../index';

describe('useRichTextEditor', () => {
    it('loads Markdown once, publishes replacements and keeps the original note undoable', () => {
        const ref = createRef<RichTextEditorRef>();
        const onChange = jest.fn();

        function Draft({ markdown }: { markdown: string }) {
            const editor = useRichTextEditor({ initialContent: { markdown, flavor: 'gfm' } });

            return <RichTextEditor ref={ref} editor={editor} onContentChange={onChange} />;
        }

        const { rerender, unmount } = render(<Draft markdown={'First note'} />);

        expect(JSON.parse(mockNativeModule.editorV2Create.mock.calls[0][0]).initialization).toEqual({
            type: 'localMarkdown',
            markdown: 'First note',
            flavor: 'gfm',
        });

        expect(ref.current!.canUndo()).toBe(false);
        expect(onChange).not.toHaveBeenCalled();
        act(() => ref.current!.setContentMarkdown('New draft'));

        expect(JSON.parse(mockNativeModule.editorV2ReplaceDocument.mock.calls[0][1])).toMatchObject({
            setMarkdown: 'New draft',
            flavor: 'commonmark',
            history: 'undoableBoundary',
        });

        expect(onChange.mock.calls).toEqual([ [ '<p>New draft</p>' ] ]);
        rerender(<Draft markdown={'Unrelated seed'} />);
        expect(mockNativeModule.editorV2Create).toHaveBeenCalledTimes(1);
        expect(ref.current!.getTextContent()).toBe('New draft');
        act(() => ref.current!.undo());
        expect(ref.current!.getTextContent()).toBe('First note');
        unmount();
    });

    it('rejects a Markdown seed with accessor fields without reading them or creating a session', () => {
        const get = jest.fn(() => '# Unexpected');
        const initialContent = Object.defineProperty({}, 'markdown', { enumerable: true, get });

        expect(() => renderHook(() => useRichTextEditor({ initialContent }))).toThrow(/accessor/);
        expect(get).not.toHaveBeenCalled();
        expect(mockNativeModule.editorV2Create).not.toHaveBeenCalled();
    });

    it('allocates no native session for an abandoned render', () => {
        const pending = deferred<void>();

        function SuspendedDraft(): never {
            useRichTextEditor();
            throw pending.promise;
        }

        const { getByTestId, unmount } = render(
            <Suspense fallback={<View testID={'loading'} />}>
                <SuspendedDraft />
            </Suspense>
        );

        expect(getByTestId('loading')).toBeTruthy();
        unmount();
        expect(mockNativeModule.editorV2Create).not.toHaveBeenCalled();
    });

    it('keeps one live, editable session through Strict Mode replay and parent rerenders', () => {
        const ref = createRef<RichTextEditorRef>();
        const onChange = jest.fn();
        const initialHtml = '<p>Hello world</p>';
        const editedHtml = '<p>My draft</p>';

        function Draft({ initialContent }: { initialContent: string }) {
            const editor = useRichTextEditor({ initialContent });

            return (
                <RichTextEditor
                    ref={ref}
                    editor={editor}
                    placeholder={'Start typing...'}
                    onContentChange={onChange}
                />
            );
        }

        const { getByTestId, rerender, unmount } = render(
            <StrictMode>
                <Draft initialContent={initialHtml} />
            </StrictMode>
        );

        const view = getByTestId('native-editor-view');
        const { editorId } = view.props;
        const created = v2Runtime.sessions().length;

        expect(v2Runtime.liveEditorIds()).toEqual([ editorId ]);
        expect(view.props.placeholder).toBe('Start typing...');
        expect(ref.current!.getContent()).toBe(initialHtml);
        expect(ref.current!.canUndo()).toBe(false);
        expect(onChange).not.toHaveBeenCalled();

        act(() => ref.current!.setContent(editedHtml));

        rerender(
            <StrictMode>
                <Draft initialContent={'<p>New seed</p>'} />
            </StrictMode>
        );

        expect(getByTestId('native-editor-view')).toBe(view);
        expect(v2Runtime.liveEditorIds()).toEqual([ editorId ]);
        expect(mockNativeModule.editorV2Create).toHaveBeenCalledTimes(created);
        expect(onChange.mock.calls).toEqual([ [ editedHtml ] ]);
        expect(ref.current!.getContent()).toBe(editedHtml);
        act(() => ref.current!.undo());
        expect(ref.current!.getContent()).toBe(initialHtml);

        unmount();
        expect(ref.current).toBeNull();
        expect(v2Runtime.liveEditorIds()).toEqual([]);
        expect(mockNativeModule.editorV2Destroy).toHaveBeenCalledTimes(created);
    });

    it('retains a JSON draft across view rebindings and only releases the owned session', () => {
        const external = createV2LocalHandle(V2_DOC_B);
        const ref = createRef<RichTextEditorRef>();

        function Draft({ preview }: { preview: boolean }) {
            const editor = useRichTextEditor({
                initialContent: V2_INITIAL_DOC,
                policy: { autoLink: true, inputRules: { preset: 'markdown' } },
            });

            return preview ? (
                <RichTextEditor ref={ref} documentHandle={external} editable={false} />
            ) : (
                <RichTextEditor ref={ref} editor={editor} />
            );
        }

        const { getByTestId, rerender, unmount } = render(<Draft preview={false} />);
        const view = getByTestId('native-editor-view');
        const ownedId = view.props.editorId;

        expect(ref.current!.getContentJson()).toEqual(V2_INITIAL_DOC);

        expect(JSON.parse(mockNativeModule.editorV2Create.mock.calls.at(-1)![0])).toMatchObject({
            initialization: { type: 'localJson', json: V2_INITIAL_DOC },
            policy: { autoLink: true, inputRules: { preset: 'markdown' } },
        });

        act(() => ref.current!.clearContent());
        rerender(<Draft preview />);
        expect(view.props.editorId).toBe(external.editorId);
        expect(ref.current!.getContentJson()).toEqual(V2_DOC_B);
        rerender(<Draft preview={false} />);
        expect(view.props.editorId).toBe(ownedId);
        expect(ref.current!.getIsEmpty()).toBe(true);

        unmount();
        expect(v2Runtime.liveEditorIds()).toEqual([ external.editorId ]);
        expect(external.bridge.getDocumentJson()).toEqual(V2_DOC_B);
        external.destroy();
    });

    it('starts empty without options and applies controlled changes to the same session', () => {
        const ref = createRef<RichTextEditorRef>();

        function Draft({ value }: { value?: string }) {
            const editor = useRichTextEditor();

            return <RichTextEditor ref={ref} editor={editor} value={value} />;
        }

        const { rerender, unmount } = render(<Draft />);
        expect(ref.current!.getIsEmpty()).toBe(true);
        const html = '<p>Loaded</p>';
        rerender(<Draft value={html} />);
        expect(ref.current!.getContent()).toBe(html);
        expect(mockNativeModule.editorV2Create).toHaveBeenCalledTimes(1);
        unmount();
        expect(v2Runtime.liveEditorIds()).toEqual([]);
    });

    it('rejects ambiguous or missing document ownership for JavaScript callers', () => {
        const external = createV2LocalHandle();

        function AmbiguousEditor() {
            const editor = useRichTextEditor();

            // @ts-expect-error JavaScript callers can supply both sources.
            return <RichTextEditor editor={editor} documentHandle={external} />;
        }

        const sourceError = /exactly one of editor or documentHandle/;
        expect(() => render(<AmbiguousEditor />)).toThrow(sourceError);
        // @ts-expect-error JavaScript callers can omit both sources.
        expect(() => render(<RichTextEditor />)).toThrow(sourceError);
        expect(v2Runtime.liveEditorIds()).toEqual([ external.editorId ]);
        external.destroy();
    });

    it('rejects a room config before it can silently open an empty local document', () => {
        const room = {
            initialization: { type: 'room', documentId: 'draft', lineageId: 'draft-v1' },
        };

        // @ts-expect-error a room must use the caller-owned handle API
        expect(() => renderHook(() => useRichTextEditor(room))).toThrow(/initialContent/);
        expect(mockNativeModule.editorV2Create).not.toHaveBeenCalled();
    });
});
