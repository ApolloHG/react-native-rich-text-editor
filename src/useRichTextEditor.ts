import { useEffect, useRef, useState } from 'react';
import {
    createNativeEditorDocumentHandle,
    type DocumentJSON,
    type NativeEditorCreateConfig,
    type NativeEditorDocumentHandle,
    type NativeEditorInitialization,
} from './NativeEditorBridge';
import { invalidV2RequestError } from './NativeEditorResultNormalization';

export interface UseRichTextEditorOptions extends Omit<NativeEditorCreateConfig, 'initialization'> {
    /** Initial HTML or ProseMirror JSON. Omit to start with the schema's empty document. */
    initialContent?: string | DocumentJSON;
    initialization?: never;
}

export const EDITOR_DOCUMENT = Symbol('RichTextEditor.document');

/** A local editor owned by the component calling useRichTextEditor. */
export interface RichTextEditorInstance {
    readonly [EDITOR_DOCUMENT]: NativeEditorDocumentHandle | null;
}

function localInitialization(
    content: string | DocumentJSON | undefined
): NativeEditorInitialization {
    if (content === undefined) {
        return { type: 'localEmpty' };
    }

    return typeof content === 'string'
        ? { type: 'localHtml', html: content }
        : { type: 'localJson', json: content };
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
