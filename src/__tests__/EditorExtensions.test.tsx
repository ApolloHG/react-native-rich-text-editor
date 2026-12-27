import {
    counterAtomDefinition,
    mockNativeModule,
    setupV2Controller,
    V2_DOC_B,
    V2_DOC_C,
    V2_SERVER_DOC,
    v2Runtime,
} from './helpers/NativeRichTextEditorFixture';
import { V2_FAKE_STEP2_FRAME } from './helpers/nativeEditorV2Fake';
import { okRecord } from './helpers/nativeEditorV2FakeRecords';
import { COMMAND_NOT_APPLICABLE_ERROR_CODE } from '../NativeEditorBoundaryError';
import { createRef, StrictMode } from 'react';
import { act, render } from '@testing-library/react-native';
import {
    createNativeEditorDocumentHandle,
    createMentionsAddon,
    defineExtension,
    type EditorExtensions,
    type NativeEditorDocumentHandle,
    RichTextEditor,
    type RichTextEditorRef,
    useRichTextEditor,
} from '../index';

const VIEW_ID = 'native-editor-view';
const REVIEW_ACTION = 'review.toggle';

function localHandle(extensions: EditorExtensions) {
    return createNativeEditorDocumentHandle({ initialization: { type: 'localEmpty' }, extensions });
}

describe('editor extensions', () => {
    it('routes a configured toolbar action through the guarded commands and updates live view props', () => {
        const { definition } = counterAtomDefinition();
        const ref = createRef<RichTextEditorRef>();
        const toolbarAction = jest.fn();
        const changedAction = jest.fn();
        const onCreate = jest.fn();
        const onDestroy = jest.fn();

        const item = {
            type: 'action',
            key: REVIEW_ACTION,
            label: 'Review',
            icon: { type: 'glyph', text: 'R' },
        } as const;

        const review = defineExtension({ color: 'red' }, ({ color }) => ({
            name: 'review',
            marks: { review: { toDOM: [ 'mark', 0 ] } },
            theme: { marks: { review: { color, fontStyle: 'italic' } } },
            toolbarItems: [ item ],
            atoms: [ definition ],
            addons: [ createMentionsAddon({ trigger: '#' }) ],
            commands: ({ editor }) => ({ toggle: () => editor.toggleMark('review') }),
            onToolbarAction({ commands }, key) {
                if (key === REVIEW_ACTION) {
                    commands.toggle();
                }
            },
            onCreate,
            onDestroy,
        }));

        function Draft({ editable }: { editable: boolean }) {
            const editor = useRichTextEditor({ extensions: [ review.configure({ color: 'blue' }) ] });

            return (
                <RichTextEditor
                    ref={ref}
                    editor={editor}
                    editable={editable}
                    theme={editable ? undefined : { marks: { review: { color: 'green' } } }}
                    toolbarItems={[]}
                    onToolbarAction={editable ? toolbarAction : changedAction}
                />
            );
        }

        const view = render(<Draft editable />);
        const native = view.getByTestId(VIEW_ID);
        const { editorId } = native.props;

        expect(JSON.parse(native.props.themeJson).marks.review).toEqual({
            color: '#0000ffff',
            fontStyle: 'italic',
        });

        expect(JSON.parse(native.props.toolbarItemsJson)).toEqual([ item ]);
        expect(JSON.parse(native.props.atomsJson).nodeTypes).toEqual([ definition.name ]);
        expect(JSON.parse(native.props.addonsJson).mentions.trigger).toBe('#');
        const instance = ref.current!.extension(review);

        expect(instance.descriptor.schema.marks).toContainEqual({
            name: 'review',
            htmlTag: 'mark',
        });

        expect(instance.getState()).toMatchObject({ editable: true, isFocused: false });

        act(() => {
            native.props.onFocusChange({ nativeEvent: { editorId, isFocused: true } });
            native.props.onSelectionChange({ nativeEvent: { editorId, anchor: 1, head: 1 } });
        });

        expect(instance.getState()).toMatchObject({
            isFocused: true,
            selection: { type: 'text', anchor: 1, head: 1 },
        });

        const action = (key: string) =>
            act(() => native.props.onToolbarAction({ nativeEvent: { editorId, key } }));

        action(REVIEW_ACTION);
        expect(toolbarAction).toHaveBeenCalledWith(REVIEW_ACTION);

        expect(JSON.parse(mockNativeModule.editorV2ApplyCommand.mock.calls[0][1]).command).toEqual({
            type: 'toggleMark',
            markType: 'review',
        });

        view.rerender(<Draft editable={false} />);
        expect(ref.current!.extension(review)).toBe(instance);
        expect(instance.getState().editable).toBe(false);

        expect(JSON.parse(native.props.themeJson).marks.review).toEqual({
            color: '#008000ff',
            fontStyle: 'italic',
        });

        expect(() => instance.commands.toggle()).toThrow(/editable is false/);
        expect(mockNativeModule.editorV2ApplyCommand).toHaveBeenCalledTimes(1);
        action('unrelated');
        expect(changedAction).toHaveBeenCalledWith('unrelated');
        expect(toolbarAction).toHaveBeenCalledTimes(1);
        expect(onCreate).toHaveBeenCalledTimes(1);
        view.unmount();
        expect(onDestroy).toHaveBeenCalledTimes(1);
        expect(() => instance.commands.toggle()).toThrow(/not active/);
        expect(v2Runtime.liveEditorIds()).toEqual([]);
    });

    it('keeps blocked typing silent and reports a rejected transaction without publishing a local commit', () => {
        const onLocalCommit = jest.fn();
        const ref = createRef<RichTextEditorRef>();

        const locked = defineExtension({
            name: 'locked',
            behaviorRules: [ { kind: 'command', command: 'insertText', action: { type: 'block' } } ],
            onLocalCommit,
        });

        const handle = localHandle([ locked ]);
        const view = render(<RichTextEditor documentHandle={handle} ref={ref} />);
        const blocked = okRecord(JSON.stringify({ type: 'notApplicable' }));
        mockNativeModule.editorV2ApplyInput.mockReturnValueOnce(blocked);
        mockNativeModule.editorV2ApplyCommand.mockReturnValueOnce(blocked);
        const text = 'blocked';
        act(() => ref.current!.insertText(text));

        expect(() => ref.current!.transaction([ { type: 'insertText', text } ])).toThrow(
            expect.objectContaining({ code: COMMAND_NOT_APPLICABLE_ERROR_CODE })
        );

        expect(mockNativeModule.editorV2ApplyInput).toHaveBeenCalledTimes(1);
        expect(mockNativeModule.editorV2ApplyCommand).toHaveBeenCalledTimes(1);
        expect(onLocalCommit).not.toHaveBeenCalled();
        view.unmount();
        handle.destroy();
    });

    it('rejects a stale extension transaction without retrying against intervening edits', () => {
        const ref = createRef<RichTextEditorRef>();

        const commands = [
            { type: 'toggleMark', markType: 'bold' },
            { type: 'insertText', text: 'resolved' },
        ] as const;

        const lookup = defineExtension({
            name: 'lookup',
            commands: ({ editor }) => ({
                accept: (baseDocumentRevision: string) =>
                    editor.transaction(commands, { baseDocumentRevision, history: 'auto' }),
            }),
        });

        const handle = localHandle([ lookup ]);
        const view = render(<RichTextEditor documentHandle={handle} ref={ref} />);
        const instance = ref.current!.extension(lookup);
        const baseDocumentRevision = handle.bridge.getState().documentRevision;
        act(() => ref.current!.setContentJson(V2_DOC_B));
        const latest = handle.bridge.getState().documentRevision;
        expect(latest).not.toBe(baseDocumentRevision);

        act(() => {
            expect(() => instance.commands.accept(baseDocumentRevision)).toThrow(
                expect.objectContaining({ code: 'REVISION_MISMATCH' })
            );
        });

        const calls = mockNativeModule.editorV2ApplyCommand.mock.calls;
        expect(calls).toHaveLength(1);

        expect(JSON.parse(calls[0][1])).toMatchObject({
            baseDocumentRevision,
            command: { type: 'batch', commands, history: 'auto' },
        });

        expect(handle.bridge.getState().documentRevision).toBe(latest);
        view.rerender(<RichTextEditor documentHandle={handle} ref={ref} editable={false} />);
        expect(() => instance.commands.accept(latest)).toThrow(/editable is false/);
        expect(calls).toHaveLength(1);
        view.unmount();
        handle.destroy();
    });

    it('isolates storage across views and retires commands when a previous handle returns', () => {
        const seen: string[] = [];
        const host = jest.fn();

        const notes = defineExtension({
            name: 'notes',
            createStorage: () => ({ revisions: 0 }),
            commands: ({ editor }) => ({
                replace: (value: string) => editor.setContent(value),
            }),
            onCreate: () => seen.push('notes'),
            onDestroy: () => seen.push('-notes'),
            onDocumentChange({ storage }, event) {
                storage.revisions++;
                seen.push(event.origin);
            },
        });

        const audit = defineExtension({
            name: 'audit',
            requires: [ notes.name ],
            onCreate({ editor }) {
                expect(editor.extension(notes).storage.revisions).toBe(0);
                seen.push('audit');
            },
            onDestroy: () => seen.push('-audit'),
        });

        const a = localHandle([ audit, notes ]);
        const b = localHandle([ notes ]);
        const first = createRef<RichTextEditorRef>();
        const second = createRef<RichTextEditorRef>();

        const draft = (handle: NativeEditorDocumentHandle) => (
            <RichTextEditor documentHandle={handle} ref={first} onDocumentChange={host} />
        );

        const view = render(draft(a));
        const other = render(<RichTextEditor documentHandle={a} ref={second} />);
        expect(seen).toEqual([ 'notes', 'audit', 'notes', 'audit' ]);
        const initial = first.current!.extension(notes);
        const retained = initial.commands.replace;
        act(() => retained('<p>first</p>'));
        expect(initial.storage.revisions).toBe(1);
        expect(second.current!.extension(notes).storage.revisions).toBe(0);
        expect(host).toHaveBeenCalledTimes(1);
        expect(mockNativeModule.editorV2GetContentSnapshot).not.toHaveBeenCalled();
        view.rerender(draft(b));
        expect(seen.slice(-3)).toEqual([ '-audit', '-notes', 'notes' ]);
        expect(() => retained('wrong')).toThrow(/not active/);
        expect(() => initial.getState()).toThrow(/not active/);
        expect(() => first.current!.extension(audit)).toThrow(/not active/);
        view.rerender(draft(a));
        expect(() => retained('stale')).toThrow(/not active/);
        expect(first.current!.extension(notes).storage.revisions).toBe(0);
        expect(first.current!.getContent()).toBe('<p>first</p>');
        expect(mockNativeModule.editorV2ReplaceDocument).toHaveBeenCalledTimes(1);
        other.unmount();
        view.unmount();
        a.destroy();
        b.destroy();
    });

    it('lets an extension respond to a document change at the just-committed revision', () => {
        const ref = createRef<RichTextEditorRef>();
        const observed: [ string | null, string ][] = [];

        const suffix = defineExtension({
            name: 'suffix',
            onDocumentChange({ editor, getState }, event) {
                observed.push([ getState().documentRevision, event.documentRevision ]);

                if (observed.length === 1) {
                    editor.insertText('!');
                }
            },
        });

        const handle = localHandle([ suffix ]);
        const view = render(<RichTextEditor documentHandle={handle} ref={ref} />);
        act(() => ref.current!.setContentJson(V2_DOC_B));

        expect(observed).toHaveLength(2);

        for (const [ revision, notified ] of observed) {
            expect(revision).toEqual(notified);
        }

        expect(ref.current!.getTextContent()).toMatch(/!$/);
        view.unmount();
        handle.destroy();
    });

    it('suppresses a superseded content event when the first extension makes a follow-up edit', () => {
        const onContentChangeJSON = jest.fn();
        const observer = jest.fn();
        const ref = createRef<RichTextEditorRef>();

        const transform = defineExtension({
            name: 'followUp',
            createStorage: () => ({ changed: false }),
            onContentChangeJSON({ editor, storage }) {
                if (!storage.changed) {
                    storage.changed = true;
                    editor.setContentJson(V2_DOC_C);
                }
            },
        });

        const handle = localHandle([
            transform,
            defineExtension({ name: 'observer', onContentChangeJSON: (_, json) => observer(json) }),
        ]);

        const view = render(
            <RichTextEditor
                documentHandle={handle}
                ref={ref}
                onContentChangeJSON={onContentChangeJSON}
            />
        );

        act(() => ref.current!.setContentJson(V2_DOC_B));
        expect(ref.current!.getContentJson()).toEqual(V2_DOC_C);
        expect(observer.mock.calls).toEqual([ [ V2_DOC_C ] ]);
        expect(onContentChangeJSON.mock.calls).toEqual([ [ V2_DOC_C ] ]);
        view.unmount();
        handle.destroy();
    });

    it('unwinds every extension exactly once even if a destroy hook throws', () => {
        const released: string[] = [];
        const failure = new Error('Failed to release the reviewer');

        const handle = localHandle([
            defineExtension({ name: 'notes', onDestroy: () => released.push('notes') }),
            defineExtension({
                name: 'reviewer',
                onDestroy() {
                    released.push('reviewer');
                    throw failure;
                },
            }),
        ]);

        const view = render(<RichTextEditor documentHandle={handle} />);
        expect(() => handle.destroy()).toThrow(failure);
        view.unmount();
        expect(released).toEqual([ 'reviewer', 'notes' ]);
        expect(v2Runtime.liveEditorIds()).toEqual([]);
    });

    it('starts only after a room is ready and cleans up if the handle dies before the view', () => {
        const created = jest.fn();
        const destroyed = jest.fn();

        const room = defineExtension({
            name: 'room',
            onCreate: ({ editor }) => created(editor.getContentJson()),
            onDestroy: destroyed,
        });

        const handle = createNativeEditorDocumentHandle({
            initialization: { type: 'room', documentId: 'doc-1', lineageId: 'lineage-1' },
            extensions: [ room ],
        });

        const { controller } = setupV2Controller(handle);

        const draft = () => (
            <StrictMode>
                <RichTextEditor
                    documentHandle={handle}
                    documentRevision={controller.state.documentRevision}
                />
            </StrictMode>
        );

        const view = render(draft());
        expect(created).not.toHaveBeenCalled();

        act(() => {
            controller.connect();
            v2Runtime.transportOpen(handle.editorId);
            v2Runtime.pushRemoteDoc(handle.editorId, V2_SERVER_DOC);
            v2Runtime.transportReceive(handle.editorId, V2_FAKE_STEP2_FRAME);
        });

        view.rerender(draft());
        expect(created.mock.calls).toEqual([ [ V2_SERVER_DOC ] ]);
        handle.destroy();
        expect(destroyed).toHaveBeenCalledTimes(1);
        view.unmount();
        expect(destroyed).toHaveBeenCalledTimes(1);
    });
});
