import { isPlainRecord } from './JsonObject';
import { invalidV2RequestError } from './NativeEditorResultNormalization';
import { type MarkdownFlavor, type MarkdownOptions } from './NativeEditorTypes';

const DEFAULT_MARKDOWN_FLAVOR: MarkdownFlavor = 'commonmark';

export function requireMarkdownFlavor(options?: MarkdownOptions): MarkdownFlavor {
    if (
        options !== undefined &&
        (!isPlainRecord(options) || Object.keys(options).some(key => key !== 'flavor'))
    ) {
        throw invalidV2RequestError('NativeEditorBridge: invalid Markdown options');
    }

    return resolveMarkdownFlavor(options?.flavor);
}

export function resolveMarkdownFlavor(flavor: unknown = DEFAULT_MARKDOWN_FLAVOR): MarkdownFlavor {
    if (flavor !== 'commonmark' && flavor !== 'gfm') {
        throw invalidV2RequestError(
            'NativeEditorBridge: Markdown flavor must be commonmark or gfm'
        );
    }

    return flavor;
}

export function requireMarkdownSource(markdown: unknown): string {
    if (typeof markdown !== 'string') {
        throw invalidV2RequestError('NativeEditorBridge: Markdown content must be a string');
    }

    return markdown;
}
