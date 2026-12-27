import {
    defineExtension,
    EditorNodeUpdateError,
    type EditorNodeUpdateErrorCode,
} from '@apollohg/react-native-rich-text-editor';
import { nextStatus, STATUS_NODE_NAME, STATUS_STATES } from './documentNodes';
import { PALETTE, RADIUS, SPACE } from './theme';

const STALE_REVISION_CODE: EditorNodeUpdateErrorCode = 'stale-revision';

export function createStatusExtension(onError: (message: string | null) => void) {
    return defineExtension({
        name: STATUS_NODE_NAME,
        nodes: {
            [STATUS_NODE_NAME]: {
                content: 'text*',
                group: 'inline',
                role: 'inline',
                attrs: { state: { default: STATUS_STATES[0].state } },
            },
        },
        theme: {
            inlineNodes: {
                [STATUS_NODE_NAME]: {
                    color: PALETTE.spruce,
                    backgroundColor: PALETTE.wash,
                    borderColor: PALETTE.hairline,
                    borderWidth: 1,
                    borderRadius: RADIUS.chip,
                    paddingHorizontal: SPACE.sm,
                    fontWeight: '600',
                },
            },
        },
        async onPressInlineNode({ editor }, event) {
            if (event.nodeType !== STATUS_NODE_NAME) {
                return;
            }

            const next = nextStatus(event.attrs.state);

            try {
                await editor.updateInlineNode(event, {
                    attrs: { state: next.state },
                    text: next.label,
                });

                onError(null);
            } catch (error) {
                if (!(error instanceof EditorNodeUpdateError)) {
                    throw error;
                }

                if (error.code !== STALE_REVISION_CODE) {
                    onError(error.message);
                }
            }
        },
    });
}
