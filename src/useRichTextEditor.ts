import { useEffect, useRef, useState } from 'react';
import {
    createNativeEditorDocumentHandle,
    type DocumentJSON,
    type MarkdownImportOptions,
    type NativeEditorCreateConfig,
    type NativeEditorDocumentHandle,
    type NativeEditorInitialization,
} from './NativeEditorBridge';
import { invalidV2RequestError } from './NativeEditorResultNormalization';
import { requireMarkdownSource, resolveMarkdownFlavor } from './MarkdownOptions';
import {
    isV2CreateRecord,
    MARKDOWN_SEED_KEYS,
    NativeEditorCreateConfigError,
    normalizeV2CreateRecord,
} from './NativeEditorCreateValidation';

export interface UseRichTextEditorOptions extends Omit<NativeEditorCreateConfig, 'initialization'> {
    /** HTML string, ProseMirror JSON or Markdown with an optional flavor. */
    initialContent?:
        | string
        | (DocumentJSON & { markdown?: never })
        | ({ markdown: string } & MarkdownImportOptions);
    initialization?: never;
}

export const EDITOR_DOCUMENT = Symbol('RichTextEditor.document');

/** A local editor owned by the component calling useRichTextEditor. */
export interface RichTextEditorInstance {
    readonly [EDITOR_DOCUMENT]: NativeEditorDocumentHandle | null;
}

function localInitialization(
    content: UseRichTextEditorOptions['initialContent']
): NativeEditorInitialization {
    if (content === undefined) {
        return { type: 'localEmpty' };
    }

    if (typeof content === 'string') {
        return { type: 'localHtml', html: content };
    }

    if (!isV2CreateRecord(content)) {
        throw invalidV2RequestError('useRichTextEditor expects HTML, JSON or Markdown initialContent');
    }

    if ('markdown' in content) {
        try {
            const seed = normalizeV2CreateRecord(content, MARKDOWN_SEED_KEYS, 'initialContent');

            return {
                type: 'localMarkdown',
                markdown: requireMarkdownSource(seed.markdown),
                flavor: resolveMarkdownFlavor(seed.flavor),
            };
        } catch (error) {
            if (error instanceof NativeEditorCreateConfigError) {
                throw invalidV2RequestError(error.message);
            }

            throw error;
        }
    }

    return { type: 'localJson', json: content };
}

/** Options seed one document on mount. Use the view's value or valueJSON for later changes. */
export function useRichTextEditor(options: UseRichTextEditorOptions = {}): RichTextEditorInstance {
    const initialOptions = useRef(options);
    const [ editor, setEditor ] = useState<RichTextEditorInstance>({ [EDITOR_DOCUMENT]: null });

    useEffect(() => {
        const { initialContent, ...config } = initialOptions.current;

        if (config.initialization !== undefined) {
            throw invalidV2RequestError(
                'useRichTextEditor expects initialContent. Use createNativeEditorDocumentHandle for initialization.'
            );
        }

        const handle = createNativeEditorDocumentHandle({
            ...config,
            initialization: localInitialization(initialContent),
        });

        setEditor({ [EDITOR_DOCUMENT]: handle });

        return () => handle.destroy();
    }, []);

    return editor;
}
