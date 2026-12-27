import { forwardRef } from 'react';
import type {
    RichTextEditorDocumentProps,
    RichTextEditorProps,
    RichTextEditorRef,
} from './RichTextEditorTypes';
import { invalidV2RequestError } from './NativeEditorResultNormalization';
import { EDITOR_DOCUMENT } from './useRichTextEditor';
import { useRichTextEditorState } from './useRichTextEditorState';
import { useEditorExtensions } from './useEditorExtensions';
import { useRichTextEditorUpdates } from './useRichTextEditorUpdates';
import { useRichTextEditorCommands } from './useRichTextEditorCommands';
import { useRichTextEditorEvents } from './useRichTextEditorEvents';
import { useRichTextEditorMentions } from './useRichTextEditorMentions';
import { useRichTextEditorPresentation } from './useRichTextEditorPresentation';

const BoundRichTextEditor = forwardRef<RichTextEditorRef, RichTextEditorDocumentProps>(
    (props, ref) => {
        const extensions = useEditorExtensions(props);
        const state = useRichTextEditorState(extensions.props, ref);
        const updates = useRichTextEditorUpdates(state);
        const commands = useRichTextEditorCommands({ ...state, ...updates }, extensions.runtime);
        const events = useRichTextEditorEvents({ ...state, ...updates, ...commands });

        const mentions = useRichTextEditorMentions({
            ...state,
            ...commands,
            ...updates,
            ...events,
        });

        return useRichTextEditorPresentation({ ...state, ...mentions, ...commands, ...events });
    }
);

export const RichTextEditor = forwardRef<RichTextEditorRef, RichTextEditorProps>(
    ({ editor, documentHandle, ...props }, ref) => {
        if ((editor == null) === (documentHandle == null)) {
            throw invalidV2RequestError(
                'RichTextEditor requires exactly one of editor or documentHandle'
            );
        }

        const handle = editor == null ? documentHandle : editor[EDITOR_DOCUMENT];

        if (handle === null || (editor != null && handle?.isDestroyed)) {
            return null;
        }

        return <BoundRichTextEditor {...props} documentHandle={handle} ref={ref} />;
    }
);

/** @deprecated Use RichTextEditor instead. */
export const NativeRichTextEditor = RichTextEditor;
