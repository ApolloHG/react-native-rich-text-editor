import {
    deferred,
    mockNativeModule,
    renderUpdateValue,
    V2_DOC_B,
    V2_DOC_C,
    V2_SERVER_DOC,
    V2_SERVER_UPDATE_DOC,
    V2_TRANSPORT_URL,
    v2Runtime,
} from './helpers/NativeRichTextEditorFixture';
import { V2_FAKE_STEP2_FRAME, V2_FAKE_UPDATE_FRAME } from './helpers/nativeEditorV2Fake';
import { createRef } from 'react';
import { act, render } from '@testing-library/react-native';
import {
    createNativeEditorDocumentHandle,
    defineExtension,
    RichTextEditor,
    type ExtensionDocumentContext,
    type RichTextEditorRef,
} from '../index';

const initialization = { type: 'localEmpty' } as const;
const VIEW_ID = 'native-editor-view';
const REQUEST_KEY = 'lookup';

describe('document and network extensions', () => {
    it('keeps a single subscription across two views, headless edits and history', async() => {
        const changes = jest.fn();
        const destroy = jest.fn();
        const onViewChange = jest.fn();

        const start = jest.fn(({ handle, tasks }: ExtensionDocumentContext) => ({
            onChange: changes,
            onDestroy: () => destroy(handle.isDestroyed, tasks.signal.aborted),
        }));

        const sync = defineExtension({ name: 'sync', document: start });
        const handle = createNativeEditorDocumentHandle({ initialization, extensions: [ sync ] });
        const ref = createRef<RichTextEditorRef>();
        const first = render(<RichTextEditor ref={ref} documentHandle={handle} />);

        const second = render(
            <RichTextEditor documentHandle={handle} onDocumentChange={onViewChange} />
        );

        expect(start).toHaveBeenCalledTimes(1);
        expect(changes).not.toHaveBeenCalled();

        await act(async() => {
            ref.current!.setContentJson(V2_DOC_B);
            await Promise.resolve();
        });

        expect(changes).toHaveBeenCalledTimes(1);
        expect(onViewChange.mock.calls).toEqual(changes.mock.calls);
        expect(mockNativeModule.editorV2GetContentSnapshot).not.toHaveBeenCalled();
        first.unmount();
        second.unmount();
        expect(destroy).not.toHaveBeenCalled();

        handle.bridge.replaceDocument({ setJson: V2_DOC_C, history: 'undoableBoundary' });
        await Promise.resolve();
        expect(changes).toHaveBeenCalledTimes(2);
        handle.bridge.undo();
        await Promise.resolve();

        expect(changes).toHaveBeenLastCalledWith({
            editorId: handle.editorId,
            documentRevision: handle.bridge.getState().documentRevision,
            origin: 'history',
        });

        handle.bridge.redo();
        handle.destroy();
        await Promise.resolve();
        expect(changes).toHaveBeenCalledTimes(3);
        expect(destroy.mock.calls).toEqual([ [ true, true ] ]);
    });

    it('starts a room transport before readiness and receives remote revisions without a view', async() => {
        const remote = jest.fn();

        const sync = defineExtension({
            name: 'transport',
            document({ handle }) {
                expect(handle.bridge.getState().documentState).toBe('AwaitRemote');
                handle.configureCollaborationTransport({ url: V2_TRANSPORT_URL, connect: true });

                return { onChange: remote };
            },
        });

        const handle = createNativeEditorDocumentHandle({
            initialization: { type: 'room', documentId: 'doc-1', lineageId: 'lineage-1' },
            extensions: [ sync ],
        });

        const { editorId } = handle;
        v2Runtime.transportOpen(editorId);
        v2Runtime.pushRemoteDoc(editorId, V2_SERVER_DOC);
        v2Runtime.transportReceive(editorId, V2_FAKE_STEP2_FRAME);
        await Promise.resolve();
        expect(remote).toHaveBeenCalledTimes(1);
        v2Runtime.pushRemoteDoc(editorId, V2_SERVER_UPDATE_DOC);
        v2Runtime.transportReceive(editorId, V2_FAKE_UPDATE_FRAME);
        await Promise.resolve();
        expect(remote).toHaveBeenCalledTimes(2);

        expect(remote).toHaveBeenLastCalledWith({
            editorId,
            documentRevision: handle.bridge.getState().documentRevision,
            origin: 'remoteCollaboration',
        });

        handle.destroy();
    });

    it('suppresses late command replies after a native edit and cancels work on view teardown', async() => {
        const applied = jest.fn();
        const pending = deferred<string>();
        const slow = deferred<string>();
        const signals: AbortSignal[] = [];

        const search = defineExtension({
            name: 'search',
            commands: ({ tasks }) => ({
                search(request: Promise<string>) {
                    return tasks.run(
                        REQUEST_KEY,
                        signal => {
                            signals.push(signal);

                            return request;
                        },
                        { ifDocumentUnchanged: true, onResult: applied }
                    );
                },
            }),
        });

        const docChanges = jest.fn();

        const audit = defineExtension({
            name: 'audit',
            document: () => ({ onChange: docChanges }),
        });

        const handle = createNativeEditorDocumentHandle({
            initialization,
            extensions: [ search, audit ],
        });

        const ref = createRef<RichTextEditorRef>();
        const view = render(<RichTextEditor documentHandle={handle} ref={ref} />);
        const commands = ref.current!.extension(search).commands;
        const first = commands.search(pending.promise);
        const { editorId } = handle;
        const session = v2Runtime.session(editorId);
        session.doc = V2_DOC_B;
        session.documentOrigin = 'nativeView';
        session.documentRevision += 1;
        session.stateRevision += 1;

        const nativeEvent = {
            editorId,
            documentRevision: String(session.documentRevision),
            updateJson: renderUpdateValue(editorId),
        };

        await act(async() => {
            view.getByTestId(VIEW_ID).props.onEditorUpdate({ nativeEvent });
            pending.resolve('obsolete');
            await expect(first).resolves.toBeUndefined();
        });

        expect(docChanges.mock.calls).toEqual([
            [
                {
                    editorId,
                    documentRevision: nativeEvent.documentRevision,
                    origin: 'nativeView',
                },
            ],
        ]);

        const second = commands.search(slow.promise);
        view.unmount();
        expect(signals[1].aborted).toBe(true);
        await expect(second).resolves.toBeUndefined();
        slow.resolve('late');
        await Promise.resolve();
        expect(applied).not.toHaveBeenCalled();
        handle.destroy();
    });

    it('unwinds earlier registrations and releases the native editor when setup fails', () => {
        const dispose = jest.fn();
        const failure = new Error('Transport configuration failed');

        const first = defineExtension({
            name: 'first',
            document: ({ tasks }) => ({ onDestroy: () => dispose(tasks.signal.aborted) }),
        });

        const second = defineExtension({
            name: 'second',
            document() {
                throw failure;
            },
        });

        expect(() =>
            createNativeEditorDocumentHandle({ initialization, extensions: [ first, second ] })).toThrow(failure);

        expect(dispose.mock.calls).toEqual([ [ true ] ]);
        expect(v2Runtime.liveEditorIds()).toEqual([]);
    });
});
