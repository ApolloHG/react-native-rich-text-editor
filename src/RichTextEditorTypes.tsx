import type { EditorTransactionCommand, EditorTransactionOptions } from './EditorTransaction';
import type { TextAlign } from './TextAlignment';
import type { EditorExtension, ExtensionCommands, ExtensionInstance } from './EditorExtension';
import { type NativeEditorDocumentChangeEvent, type NativeEditorValueSource } from './useNativeEditor';
import { type RichTextEditorInstance } from './useRichTextEditor';
import { type NativeEditorResolvedSelectionFrame } from './NativeEditorTypes';
import {
    type DocumentJSON,
    type MarkdownExportOptions,
    type MarkdownImportOptions,
    type TextContentOptions,
    type HistoryState,
    type NativeEditorDocumentHandle,
    type ReadonlyActiveState,
    type Selection,
} from './NativeEditorBridge';
import { type ImageNodeAttributes } from './schemas';
import { type ReactNode } from 'react';
import { type TableCommand, type TableDirection, type TableSelectionGeometry } from './TableTypes';
import { type TableToolbarState } from './useTableToolbar';
import { type EditorToolbarHeadingLevel, type EditorToolbarItem, type EditorToolbarIconRenderer } from './EditorToolbar';
import { type EditorImageLoadingPolicy } from './ImageLoadingPolicy';
import { type RichTextEditorFocusPreservingRefs } from './useFocusPreservingFrames';
import { type StyleProp, type ViewStyle } from 'react-native';
import { type EditorTheme } from './EditorTheme';
import { type EditorAddons } from './addons';
import { type AtomNodeDefinition } from './atoms';
import { type AtomViewport } from './AtomHost';
import { type InlineNodeUpdate, type RichTextEditorInlineNodePressEvent } from './inlineNodes';
import {
    type ExternalTextCompositionOptions,
    type ExternalTextCompositionSession,
} from './ExternalTextComposition';

/**
 * How the editor handles content taller than its frame: `'fixed'` scrolls
 * internally, `'autoGrow'` grows the view to fit.
 */
export type RichTextEditorHeightBehavior = 'fixed' | 'autoGrow';

/**
 * Where the toolbar lives: `'keyboard'` attaches the native toolbar to the
 * keyboard, `'inline'` renders the JavaScript `EditorToolbar` below the editor.
 */
export type RichTextEditorToolbarPlacement = 'keyboard' | 'inline';

/**
 * What an external `valueJSON` change does to undo history: `'replace'`
 * records one undoable step, `'reset'` clears history entirely.
 */
export type RichTextEditorValueJSONUpdateMode = 'replace' | 'reset';

/** Controls native clipboard paste. Plain text keeps destination typing marks. */
export type RichTextEditorPasteMode = 'rich' | 'plainText' | 'disabled';

/** Native keyboard auto-capitalization behavior. */
export type RichTextEditorAutoCapitalize = 'none' | 'sentences' | 'words' | 'characters';

/** Native keyboard layout. Values not supported by a platform fall back to its default. */
export type RichTextEditorKeyboardType =
    | 'default'
    | 'email-address'
    | 'numeric'
    | 'phone-pad'
    | 'ascii-capable'
    | 'numbers-and-punctuation'
    | 'url'
    | 'number-pad'
    | 'name-phone-pad'
    | 'decimal-pad'
    | 'twitter'
    | 'web-search'
    | 'visible-password'
    | 'ascii-capable-number-pad';

/** Android-specific options passed to the active input method. */
export interface RichTextEditorAndroidInputOptions {
    /** Private options interpreted by the selected Android IME. */
    privateImeOptions?: string;
}

/**
 * One remote collaborator's caret or selection, drawn as a native overlay.
 * `useYjsCollaboration` builds these from awareness and passes them through
 * `editorBindings`.
 */
export interface RemoteSelectionDecoration {
    /** Peer identity. Also the overlay's React-style key. */
    clientId: string;
    /** Fixed end of the remote selection, in engine doc positions. */
    anchor: number;
    /** Moving end. Equals `anchor` for a collapsed remote caret. */
    head: number;
    /** Color used for the remote caret and selection highlight. */
    color: string;
    /** Peer metadata for your UI. Native selections do not display a name badge. */
    name?: string;
    /** Peer metadata for your UI. Native selections do not display avatars. */
    avatarUrl?: string;
    /** Whether that peer's editor holds focus. The caret bar is drawn only when
     *  true; the highlighted range is drawn either way. Absent counts as false. */
    isFocused?: boolean;
    cellRectangle?: { anchorCell: number; headCell: number };
    /** Receiver frame for asynchronous coordinates; unstamped rectangles expire with the current frame. */
    resolvedAt?: NativeEditorResolvedSelectionFrame;
}

export interface LinkRequestContext {
    /** Current link href at the selection, when one is active. */
    href?: string;
    /** Whether a link mark is active at the selection. */
    isActive: boolean;
    /** The selection the request was issued for (engine doc positions). */
    selection: Selection;
    /** Apply or update the link on the engine selection. */
    setLink: (href: string) => void;
    /** Remove the link from the engine selection. */
    unsetLink: () => void;
}

export interface TextColorRequestContext {
    color?: string;
    selection: Selection;
    setColor: (color: string) => void;
    unsetColor: () => void;
}

export interface ImageRequestContext {
    /** The selection the request was issued for (engine doc positions). */
    selection: Selection;
    /** Insert a block image node at the engine selection. */
    insertImage: (src: string, attrs?: Omit<ImageNodeAttributes, 'src'>) => void;
}

/** View options shared by managed editors and caller-owned document handles. */
export interface RichTextEditorBaseProps {
    /** Accessible name announced for the native editable control. */
    accessibilityLabel?: string;
    /** Additional guidance announced for the native editable control. */
    accessibilityHint?: string;
    /** Controlled HTML content. External changes are diffed and applied. */
    value?: string;
    /** Controlled ProseMirror JSON content. Ignored if value is set. */
    valueJSON?: DocumentJSON;
    /** Pass the originating onDocumentChange event with an echo, or 'authoritative' for a restore. */
    valueSource?: NativeEditorValueSource;
    /** Optional stable revision hint for `valueJSON` to avoid reserializing equal docs on rerender. */
    valueJSONRevision?: string;
    /** Controls how external `valueJSON` changes are applied. Defaults to preserving undo history. */
    valueJSONUpdateMode?: RichTextEditorValueJSONUpdateMode;
    /** Placeholder text shown when editor is empty. */
    placeholder?: string;
    /** Whether the editor is editable. Defaults to true. When false, every mutation ref method rejects with MUTATION_REJECTED; selection and controlled content still flow. */
    editable?: boolean;
    /** Clipboard paste policy. Defaults to rich; updates apply immediately. */
    pasteMode?: RichTextEditorPasteMode;
    /** Whether to auto-focus on mount. */
    autoFocus?: boolean;
    /** Controls native keyboard auto-capitalization. Defaults to sentences. */
    autoCapitalize?: RichTextEditorAutoCapitalize;
    /** Controls native keyboard autocorrection. Defaults to the platform-specific editor default. */
    autoCorrect?: boolean;
    /** Controls the native keyboard layout. Defaults to the platform default keyboard. */
    keyboardType?: RichTextEditorKeyboardType;
    /** Android-specific input-method options. Ignored on other platforms. */
    androidInputOptions?: RichTextEditorAndroidInputOptions;
    /** Controls whether the editor scrolls internally or grows with content. */
    heightBehavior?: RichTextEditorHeightBehavior;
    /** Whether to show the formatting toolbar. Defaults to true. */
    showToolbar?: boolean;
    /** Whether the toolbar is attached to the keyboard natively or rendered inline in React. */
    toolbarPlacement?: RichTextEditorToolbarPlacement;
    /** Displayed toolbar buttons, in order. Supports custom marks/nodes. */
    toolbarItems?: readonly EditorToolbarItem[];
    /** Overrides inline React icons. Use image descriptors for native keyboard icons. */
    renderToolbarIcon?: EditorToolbarIconRenderer;
    /** Called when a custom `action` toolbar item is pressed. */
    onToolbarAction?: (key: string) => void;
    /** Called when a toolbar link item is pressed so the host can collect/edit a URL. */
    onRequestLink?: (context: LinkRequestContext) => void;
    /** Called when a toolbar image item is pressed so the host can choose an image source. */
    onRequestImage?: (context: ImageRequestContext) => void;
    onRequestTextColor?: (context: TextColorRequestContext) => void;
    onPressInlineNode?: (event: RichTextEditorInlineNodePressEvent) => void;
    /** Bounds native data-URL and remote image loading. */
    imageLoadingPolicy?: EditorImageLoadingPolicy;
    /** Whether selected images show native resize handles. */
    allowImageResizing?: boolean;
    allowFontScaling?: boolean;
    /** Revision notification without exporting content. Not emitted on initial readiness. */
    onDocumentChange?: (event: NativeEditorDocumentChangeEvent) => void;
    /** Called when content changes with the current HTML. */
    onContentChange?: (html: string) => void;
    /** Called when content changes with the current ProseMirror JSON. */
    onContentChangeJSON?: (json: DocumentJSON) => void;
    /** Called when selection changes (engine doc positions). */
    onSelectionChange?: (selection: Selection) => void;
    onTableSelectionGeometryChange?: (geometry: TableSelectionGeometry | null) => void;
    /** Called when active formatting state changes. */
    onActiveStateChange?: (state: ReadonlyActiveState) => void;
    /** Called when undo/redo availability changes. */
    onHistoryStateChange?: (state: HistoryState) => void;
    /** Called when the editor gains focus. */
    onFocus?: () => void;
    /** Called when the editor loses focus. */
    onBlur?: () => void;
    /** External native views whose taps preserve this editor's focus, keyboard, and selection. */
    focusPreservingRefs?: RichTextEditorFocusPreservingRefs;
    /** Style applied to the native editor view. */
    style?: StyleProp<ViewStyle>;
    /** Style applied to the outer React container wrapping the editor and inline toolbar. */
    containerStyle?: StyleProp<ViewStyle>;
    /** Optional native content theme applied to rendered blocks and typing attrs. */
    theme?: EditorTheme;
    /** Optional addon configuration. */
    addons?: EditorAddons;
    /** Custom void-block node definitions mounted as React children. */
    atoms?: readonly AtomNodeDefinition<any>[];
    /** Whether atom controls receive input, independently of editable. Defaults to true. */
    atomsInteractive?: boolean;
    /** Opt-in atom virtualization using the native scroll viewport. */
    virtualizeAtoms?: boolean;
    /** Overrides the visible range in native atom layout coordinates, in points. */
    atomViewport?: AtomViewport;
    /** Remote awareness selections rendered as native overlays. */
    remoteSelections?: readonly RemoteSelectionDecoration[];
    tableDirection?: TableDirection;
    /** Defaults to a native long-press menu on iOS and Android. */
    tableToolbar?: false | ((state: TableToolbarState) => ReactNode);
    /**
     * Revision signal rendered by the collaboration controller. Advances
     * trigger an authoritative engine re-read (remote commits, promotions).
     */
    documentRevision?: string | null;
    /** Application notification after a successful local mutation. Native transport wakes independently. */
    onLocalCommit?: () => void;
}

interface ManagedRichTextEditorProps extends RichTextEditorBaseProps {
    /** Local editor returned by useRichTextEditor. The hook manages its lifetime. */
    editor: RichTextEditorInstance;
    documentHandle?: never;
}

export interface RichTextEditorDocumentProps extends RichTextEditorBaseProps {
    /** Caller-owned session, optionally shared with a headless binding or collaboration controller. */
    documentHandle: NativeEditorDocumentHandle;
    editor?: never;
}

/** Supply exactly one of `editor` and `documentHandle`. */
export type RichTextEditorProps = ManagedRichTextEditorProps | RichTextEditorDocumentProps;

export interface RichTextEditorRef {
    /** Access the installed extension's commands and storage while this view is ready. */
    extension<Storage, Commands extends ExtensionCommands>(
        extension: EditorExtension<Storage, Commands>
    ): ExtensionInstance<Storage, Commands>;
    /** Apply the commands atomically in order. A rejected step leaves the document unchanged. */
    transaction(commands: readonly EditorTransactionCommand[], options?: EditorTransactionOptions): void;
    /** Programmatically focus the editor. */
    focus(): void;
    /** Programmatically blur the editor. */
    blur(): void;
    /** Check whether the mounted native editor supports external text composition. */
    supportsExternalTextComposition(): boolean;
    /** Begin an external text composition session. */
    beginExternalTextComposition(
        options?: ExternalTextCompositionOptions
    ): Promise<ExternalTextCompositionSession>;
    /** Toggle a formatting mark (e.g. 'bold', 'italic'). */
    toggleMark(markType: string): void;
    setMark(markType: string, attrs: Record<string, unknown>): void;
    unsetMark(markType: string): void;
    /** Pass null to clear only the colour and keep other textStyle attributes. */
    setTextColor(color: string | null): void;
    /** Apply or update a hyperlink on the current selection. */
    setLink(href: string): void;
    /** Remove a hyperlink from the current selection. */
    unsetLink(): void;
    /** Toggle blockquote wrapping around the current block selection. */
    toggleBlockquote(): void;
    /** Toggle a heading level on the current block selection. */
    toggleHeading(level: EditorToolbarHeadingLevel): void;
    setParagraph(): void;
    /** Align selected paragraphs and headings. */
    setTextAlign(align: TextAlign): void;
    /** Restore theme alignment for selected paragraphs and headings. */
    unsetTextAlign(): void;
    /** Toggle a list type supported by the active schema. */
    toggleList(listType: string): void;
    /** Indent the current list item. */
    indentListItem(): void;
    /** Outdent the current list item. */
    outdentListItem(): void;
    /** Insert a void node (e.g. 'horizontalRule'). */
    insertNode(nodeType: string): void;
    /** Insert a block image node with the given source and optional metadata. */
    insertImage(src: string, attrs?: Omit<ImageNodeAttributes, 'src'>): void;
    /** Insert text at the current cursor position. */
    insertText(text: string): void;
    /** Insert HTML content at the current selection. */
    insertContentHtml(html: string): void;
    /** Insert JSON content at the current selection. */
    insertContentJson(doc: DocumentJSON): void;
    /** Insert CommonMark or GFM at the current selection. */
    insertContentMarkdown(markdown: string, options?: MarkdownImportOptions): void;
    /** Replace entire document with HTML (preserves undo history). */
    setContent(html: string): void;
    /** Replace entire document with JSON (preserves undo history). */
    setContentJson(doc: DocumentJSON): void;
    /** Replace the document with CommonMark or GFM as one undoable step. */
    setContentMarkdown(markdown: string, options?: MarkdownImportOptions): void;
    /** Clear the document to the active schema's empty text block. */
    clearContent(): void;
    /** Get the current HTML content. */
    getContent(): string;
    /** Get the current content as ProseMirror JSON. */
    getContentJson(): DocumentJSON;
    /** Export current content as vanilla CommonMark, or explicit GFM. */
    getContentMarkdown(options?: MarkdownExportOptions): string;
    /** Ask the Rust editor core whether the current document is empty. */
    getIsEmpty(): boolean;
    /** Document text without markup or atom labels; blockSeparator goes between text blocks. */
    getTextContent(options?: TextContentOptions): string;
    /** Get the current caret rectangle in editor-local layout coordinates. */
    getCaretRect(): Promise<RichTextEditorCaretRect | null>;
    /** Undo the last operation. */
    undo(): void;
    /** Redo the last undone operation. */
    redo(): void;
    /** Check if undo is available. */
    canUndo(): boolean;
    /** Check if redo is available. */
    canRedo(): boolean;
    runTableCommand(command: TableCommand): Promise<void>;
    updateInlineNode(
        event: RichTextEditorInlineNodePressEvent,
        update: InlineNodeUpdate
    ): Promise<void>;
}

export interface RichTextEditorCaretRect {
    /** Left edge of the caret, relative to the editor root view. */
    x: number;
    /** Top edge of the caret, relative to the editor root view. */
    y: number;
    /** Caret width. */
    width: number;
    /** Caret height. */
    height: number;
    /** Current editor root view width. */
    editorWidth: number;
    /** Current editor root view height. */
    editorHeight: number;
}

/** @deprecated Use RichTextEditorHeightBehavior instead. */
export type NativeRichTextEditorHeightBehavior = RichTextEditorHeightBehavior;

/** @deprecated Use RichTextEditorToolbarPlacement instead. */
export type NativeRichTextEditorToolbarPlacement = RichTextEditorToolbarPlacement;

/** @deprecated Use RichTextEditorValueJSONUpdateMode instead. */
export type NativeRichTextEditorValueJSONUpdateMode = RichTextEditorValueJSONUpdateMode;

/** @deprecated Use RichTextEditorAutoCapitalize instead. */
export type NativeRichTextEditorAutoCapitalize = RichTextEditorAutoCapitalize;

/** @deprecated Use RichTextEditorKeyboardType instead. */
export type NativeRichTextEditorKeyboardType = RichTextEditorKeyboardType;

/** @deprecated Use RichTextEditorAndroidInputOptions instead. */
export type NativeRichTextEditorAndroidInputOptions = RichTextEditorAndroidInputOptions;

/** @deprecated Use RichTextEditorProps instead. */
export type NativeRichTextEditorProps = RichTextEditorProps;

/** @deprecated Use RichTextEditorRef instead. */
export type NativeRichTextEditorRef = RichTextEditorRef;

/** @deprecated Use RichTextEditorCaretRect instead. */
export type NativeRichTextEditorCaretRect = RichTextEditorCaretRect;
