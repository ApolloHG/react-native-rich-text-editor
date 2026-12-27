import {
    type MarkdownExportOptions,
    type MarkdownImportOptions,
    type MarkdownFlavor,
    type NativeEditorDocumentHandle,
    type RichTextEditorRef,
    type UseNativeEditorDocumentReturn,
    type UseRichTextEditorOptions,
} from '../index';

declare const editor: RichTextEditorRef;
declare const handle: NativeEditorDocumentHandle;
declare const document: UseNativeEditorDocumentReturn;

const flavor: MarkdownFlavor = 'gfm';
const options: MarkdownExportOptions = { flavor };

const content: string[] = [
    editor.getContentMarkdown(),
    editor.getContentMarkdown(options),
    handle.bridge.getDocumentMarkdown({ flavor: 'commonmark' }),
    document.getContentMarkdown({}),
];

void content;

const input: MarkdownImportOptions = { flavor };
const seed: UseRichTextEditorOptions = { initialContent: { markdown: '# Notes', ...input } };
void seed;
editor.setContentMarkdown('## Heading');
editor.insertContentMarkdown('- [ ] Draft', input);
document.setContentMarkdown('~~done~~', input);
handle.bridge.replaceDocument({ setMarkdown: 'draft', flavor, history: 'resetAndClear' });

// @ts-expect-error A replacement must use a single source.
handle.bridge.replaceDocument({ setMarkdown: 'a', setHtml: 'b', history: 'undoableBoundary' });
// @ts-expect-error The flavor only applies to Markdown.
handle.bridge.replaceDocument({ setHtml: 'draft', flavor, history: 'resetAndClear' });
// @ts-expect-error Markdown requires text
editor.setContentMarkdown({ type: 'doc' });
// @ts-expect-error import rejects unsupported flavors
document.setContentMarkdown('draft', { flavor: 'html' });

const badSeed: UseRichTextEditorOptions = {
    // @ts-expect-error Markdown seeds must specify a supported flavor
    initialContent: { markdown: 'draft', flavor: 'unknown' },
};

void badSeed;

// @ts-expect-error only CommonMark and GFM are supported
editor.getContentMarkdown({ flavor: 'html' });
// @ts-expect-error output options are an object
handle.bridge.getDocumentMarkdown('gfm');
// @ts-expect-error explicitly null is not a flavor
const invalid: MarkdownExportOptions = { flavor: null };
void invalid;
