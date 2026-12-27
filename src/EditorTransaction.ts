import type { EditorToolbarHeadingLevel } from './EditorToolbarTypes';
import type {
    DocumentJSON,
    MarkdownFlavor,
    NativeEditorPositionEnvelope,
} from './NativeEditorTypes';
import type { TableCellSelection, TableCommand } from './TableTypes';
import type { TextAlign } from './TextAlignment';

type EditorTransactionRange = {
    from: NativeEditorPositionEnvelope;
    to: NativeEditorPositionEnvelope;
};

export interface EditorTransactionOptions {
    /** Reject stale results instead of applying them to a newer document. */
    baseDocumentRevision?: string;
    /** Defaults to a separate undo step. Auto can group adjacent typing transactions. */
    history?: 'auto' | 'boundary';
}

type TableTransactionCommand =
    | Exclude<
          TableCommand,
          { type: 'resizeTableColumn' | 'selectTableCells' | 'goToTableCell' | 'deleteTable' }
      >
    | { type: 'deleteTable'; tablePos?: number }
    | { type: 'setTableColumnWidth'; width: number; column?: number; tablePos?: number }
    | { type: 'moveToAdjacentCell'; step: 'forward' | 'backward'; appendRow?: boolean };

/** Each command sees the document and selection produced by preceding commands. */
export type EditorTransactionCommand =
    | { type: 'insertText' | 'replaceSelectionText'; text: string }
    | TableTransactionCommand
    | {
          type: 'paste';
          text?: string;
          html?: string;
          fragment?: string;
          plainText?: boolean;
          cellDrop?: { targetCell: number; movedCells?: Omit<TableCellSelection, 'type'> };
      }
    | { type: 'deleteRange'; range: EditorTransactionRange }
    | { type: 'deleteBackward' | 'splitBlock' | 'deleteAndSplit' }
    | { type: 'insertContentJson'; json: DocumentJSON }
    | { type: 'insertContentHtml'; html: string }
    | { type: 'insertContentMarkdown'; markdown: string; flavor?: MarkdownFlavor }
    | { type: 'toggleMark' | 'unsetMark'; markType: string }
    | { type: 'setMark'; markType: string; attrs?: Record<string, unknown> }
    | { type: 'setTextColor'; color: string | null }
    | { type: 'toggleHeading'; level: EditorToolbarHeadingLevel }
    | { type: 'setParagraph' | 'toggleCodeBlock' | 'toggleBlockquote' }
    | { type: 'setTextAlign'; align: TextAlign }
    | { type: 'unsetTextAlign' }
    | { type: 'applyListType'; listType: string }
    | { type: 'wrapInList'; listType: string; itemType: string }
    | { type: 'unwrapFromList' | 'indentListItem' | 'outdentListItem' }
    | { type: 'toggleTaskItemChecked'; at?: NativeEditorPositionEnvelope }
    | { type: 'insertNode'; nodeType: string }
    | { type: 'updateNodeAttrs'; docPos: number; attrs: Record<string, unknown> }
    | {
          type: 'updateInlineNode';
          docPos: number;
          nodeType: string;
          attrs?: Record<string, unknown>;
          text?: string;
      }
    | { type: 'resizeImage'; at: NativeEditorPositionEnvelope; width: number; height: number }
    | { type: 'moveSelection'; range: EditorTransactionRange; at: NativeEditorPositionEnvelope };

export type EditorBehaviorCommand =
    Exclude<EditorTransactionCommand['type'], TableTransactionCommand['type']> | 'table';

export type EditorBehaviorRedirect =
    | Extract<
          EditorBehaviorCommand,
          | 'splitBlock'
          | 'deleteBackward'
          | 'setParagraph'
          | 'toggleCodeBlock'
          | 'toggleBlockquote'
          | 'unwrapFromList'
          | 'indentListItem'
          | 'outdentListItem'
      >
    | 'insertLineBreak';

/** The first matching local command rule runs before pairing or paste conversion. */
export type EditorBehaviorRule =
    | { kind: 'preventNodeSelection'; nodeType: string }
    /** Single Unicode scalars. Typing the opener inserts both, backspace removes an empty pair. */
    | { kind: 'pair'; open: string; close: string }
    /** Replace literal occurrences in plain text. Rich clipboard formats retain precedence. */
    | { kind: 'paste'; find: string; replace: string }
    /** Match the entire pasted URL with a Rust regex and store it in a block atom string attribute. */
    | { kind: 'pasteNode'; match: string; nodeType: string; attr: string }
    | {
          kind: 'command';
          command: EditorBehaviorCommand;
          /** Optional native text block name, such as paragraph, h1 or codeBlock. */
          nodeType?: string;
          action: { type: 'block' } | { type: 'redirect'; command: EditorBehaviorRedirect };
      };
