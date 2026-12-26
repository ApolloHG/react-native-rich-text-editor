import {
    RichTextEditor,
    useRichTextEditor,
    type NativeEditorCreateConfig,
    type NativeEditorDocumentHandle,
    type RichTextEditorInstance,
    type UseRichTextEditorOptions,
} from '../index';

declare const documentHandle: NativeEditorDocumentHandle;
declare const createConfig: NativeEditorCreateConfig;

// @ts-expect-error a low-level config cannot silently discard its initialization
const invalidOptions: UseRichTextEditorOptions = createConfig;
void invalidOptions;

function Draft({ options }: { options: UseRichTextEditorOptions }) {
    const editor: RichTextEditorInstance = useRichTextEditor(options);

    // @ts-expect-error the hook owns cleanup
    void editor.destroy;
    // @ts-expect-error the editor needs a document source
    <RichTextEditor />;
    // @ts-expect-error a view cannot bind to two documents
    <RichTextEditor editor={editor} documentHandle={documentHandle} />;
    // @ts-expect-error caller-owned sessions use documentHandle
    <RichTextEditor editor={documentHandle} />;
    // @ts-expect-error initial content belongs to the hook
    <RichTextEditor editor={editor} initialContent={'<p>Hello</p>'} />;

    return <RichTextEditor editor={editor} placeholder={'Start typing...'} />;
}

void Draft;
