import {
    atomBlock,
    counterAtomDefinition,
    deferred,
    installAtomRenderSource,
    mockNativeModule,
    renderUpdateValue,
    V2_DOC_B,
    v2Runtime,
} from './helpers/NativeRichTextEditorFixture';
import { act, render } from '@testing-library/react-native';
import { defineAtomNode, type InferAtomAttrs } from '../atoms';
import { defineExtension } from '../EditorExtension';
import { createNativeEditorDocumentHandle, type RenderElement } from '../NativeEditorBridge';
import { resolveAtomOnInsert } from '../resolveAtomOnInsert';
import { RichTextEditor } from '../index';

const preview = defineAtomNode({
    name: 'linkPreview',
    attrs: { url: { type: 'string' }, title: { default: '' } },
    html: { tag: 'div', staticAttrs: { 'data-native-atom': 'preview' } },
    component: () => null,
});

type PreviewAttrs = InferAtomAttrs<typeof preview.attrs>;
const LINK = 'https://editor.example.test/article';
const ID = 'first-paste';
const ORIGINAL_POSITION = 1;
const MOVED_POSITION = 6;
const INITIAL = { url: LINK, title: '' };
const RESULT = { title: 'Updated preview' };

function card(key = ID, docPos = ORIGINAL_POSITION, attrs = INITIAL): RenderElement[] {
    const [ [ element ] ] = atomBlock(preview.name, docPos, key);

    return [ { ...element, attrs } ];
}

function setup(renderBlocks: RenderElement[][] = []) {
    const source = { renderBlocks, renderPatch: null };
    installAtomRenderSource(() => source);
    const pending = deferred<Partial<PreviewAttrs> | undefined>();

    const resolve = jest.fn(
        (_attrs: Readonly<PreviewAttrs>, _signal: AbortSignal) => pending.promise
    );

    const onError = jest.fn();

    const extension = defineExtension({
        name: 'previews',
        atoms: [ preview, counterAtomDefinition().definition ],
        document: resolveAtomOnInsert(preview, { resolve, onError }),
    });

    const handle = createNativeEditorDocumentHandle({
        initialization: { type: 'localEmpty' },
        extensions: [ extension ],
    });

    const { bridge } = handle;
    const revision = () => bridge.getState().documentRevision;
    const command = mockNativeModule.editorV2ApplyCommand;

    async function paste() {
        source.renderBlocks = [ card() ];

        bridge.applyCommand({
            baseDocumentRevision: revision(),
            command: { type: 'insertContentJson', json: preview.buildFragmentJson({ url: LINK }) },
        });

        command.mockClear();
        await Promise.resolve();
    }

    return {
        source,
        pending,
        resolve,
        onError,
        handle,
        bridge,
        revision,
        command,
        paste,
    };
}

describe('resolving newly inserted atoms', () => {
    it('applies a reply once at the moved atom under the revision after unrelated typing', async() => {
        const {
            source, pending, resolve, onError, handle, bridge, revision, command, paste,
        } = setup();

        await paste();
        expect(resolve.mock.calls[0][0]).toEqual(INITIAL);
        const signal = resolve.mock.calls[0][1];
        const pastedRevision = revision();
        source.renderBlocks = [ card(ID, MOVED_POSITION) ];
        bridge.applyInput({ baseDocumentRevision: pastedRevision, text: 'Hello' });
        await Promise.resolve();
        const latest = revision();
        expect(latest).not.toBe(pastedRevision);
        expect(signal.aborted).toBe(false);

        command.mockImplementationOnce(() => {
            const session = v2Runtime.session(handle.editorId);
            session.documentRevision += 1;
            session.stateRevision += 1;
            source.renderBlocks = [ card(ID, MOVED_POSITION, { ...INITIAL, ...RESULT }) ];

            return {
                error: null,
                value: JSON.stringify({
                    type: 'transaction',
                    changed: true,
                    documentRevision: String(session.documentRevision),
                    stateRevision: String(session.stateRevision),
                    canUndo: true,
                    canRedo: false,
                }),
            };
        });

        pending.resolve(RESULT);
        await jest.advanceTimersByTimeAsync(0);
        expect(command).toHaveBeenCalledTimes(1);

        expect(JSON.parse(command.mock.calls[0][1])).toMatchObject({
            baseDocumentRevision: latest,
            command: { type: 'updateNodeAttrs', docPos: MOVED_POSITION, attrs: RESULT },
        });

        expect(resolve).toHaveBeenCalledTimes(1);
        expect(onError).not.toHaveBeenCalled();
        expect(mockNativeModule.editorV2GetDocumentJson).not.toHaveBeenCalled();
        handle.destroy();
    });

    it('starts only for stable, unambiguous new occurrences reported by the native view', async() => {
        const existing = card('existing');
        const { source, handle, resolve, pending } = setup([ existing ]);
        const view = render(<RichTextEditor documentHandle={handle} />);
        const { editorId } = handle;
        const session = v2Runtime.session(editorId);
        expect(resolve).not.toHaveBeenCalled();

        source.renderBlocks = [
            existing,
            ...atomBlock(preview.name),
            ...atomBlock('counterCard', ORIGINAL_POSITION, 'foreign'),
            card('duplicate'),
            card('duplicate', MOVED_POSITION),
            card(),
        ];

        session.documentOrigin = 'nativeView';
        session.documentRevision += 1;
        session.stateRevision += 1;

        await act(async() => {
            const nativeEvent = {
                editorId,
                documentRevision: String(session.documentRevision),
                updateJson: renderUpdateValue(editorId),
            };

            view.getByTestId('native-editor-view').props.onEditorUpdate({ nativeEvent });
        });

        expect(resolve).toHaveBeenCalledTimes(1);
        view.unmount();
        const signal = resolve.mock.calls[0][1];
        expect(signal.aborted).toBe(false);
        handle.destroy();
        expect(signal.aborted).toBe(true);
        pending.resolve(RESULT);
        await jest.advanceTimersByTimeAsync(0);
        expect(mockNativeModule.editorV2ApplyCommand).not.toHaveBeenCalled();
    });

    it.each([ 'import', 'restore', 'remoteCollaboration', 'history' ] as const)(
        'remembers %s atoms without resolving them on later local edits',
        async origin => {
            const {
                source, resolve, handle, bridge, revision,
            } = setup();

            source.renderBlocks = [ card() ];
            bridge.replaceDocument({ setJson: V2_DOC_B, history: 'undoableBoundary' });
            v2Runtime.session(handle.editorId).documentOrigin = origin;
            await Promise.resolve();
            bridge.applyInput({ baseDocumentRevision: revision(), text: 'next' });
            await Promise.resolve();
            expect(resolve).not.toHaveBeenCalled();
            handle.destroy();
        }
    );

    it('does not attribute an import to the last local edit in a coalesced revision', async() => {
        const {
            source, resolve, handle, bridge, revision,
        } = setup();

        source.renderBlocks = [ card() ];
        bridge.replaceDocument({ setJson: V2_DOC_B, history: 'undoableBoundary' });
        bridge.applyInput({ baseDocumentRevision: revision(), text: 'next' });
        await Promise.resolve();
        expect(resolve).not.toHaveBeenCalled();
        handle.destroy();
    });

    it.each([
        { action: 'deletion', blocks: [] },
        {
            action: 'manual edit',
            blocks: [ card(ID, ORIGINAL_POSITION, { ...INITIAL, title: 'Mine' }) ],
        },
    ])('cancels a pending request on $action and drops its late reply', async({ blocks }) => {
        const {
            source, resolve, pending, paste, handle, bridge, revision, command, onError,
        } = setup();

        await paste();
        source.renderBlocks = blocks;
        bridge.applyInput({ baseDocumentRevision: revision(), text: 'changed' });
        await Promise.resolve();
        expect(resolve.mock.calls[0][1].aborted).toBe(true);
        expect(resolve).toHaveBeenCalledTimes(1);
        pending.resolve(RESULT);
        await jest.advanceTimersByTimeAsync(0);
        expect(command).not.toHaveBeenCalled();
        expect(onError).not.toHaveBeenCalled();
        handle.destroy();
    });

    it('rechecks native attributes even if the change notification has not arrived yet', async() => {
        const {
            source, pending, paste, handle, command,
        } = setup();

        await paste();
        const session = v2Runtime.session(handle.editorId);
        session.documentRevision += 1;
        session.documentOrigin = 'nativeView';
        source.renderBlocks = [ card(ID, ORIGINAL_POSITION, { ...INITIAL, url: 'edited' }) ];
        pending.resolve(RESULT);
        await jest.advanceTimersByTimeAsync(0);
        expect(command).not.toHaveBeenCalled();
        handle.destroy();
    });

    it('forwards resolver failures with the original attributes without retrying or mutating', async() => {
        const {
            pending, paste, handle, command, onError,
        } = setup();

        await paste();
        const error = new Error('Preview service unavailable');
        pending.reject(error);
        await jest.advanceTimersByTimeAsync(0);
        expect(onError.mock.calls).toEqual([ [ error, INITIAL ] ]);
        expect(command).not.toHaveBeenCalled();
        handle.destroy();
    });

    it('validates reply data before submitting a native update', async() => {
        const {
            pending, paste, handle, command, onError,
        } = setup();

        await paste();
        pending.resolve({ title: undefined });
        await jest.advanceTimersByTimeAsync(0);
        expect(command).not.toHaveBeenCalled();

        expect(onError).toHaveBeenCalledWith(
            expect.objectContaining({ code: 'not-applicable' }),
            INITIAL
        );

        handle.destroy();
    });
});
