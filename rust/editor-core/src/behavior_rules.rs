//! Session-local rules evaluated on committed input or a command's pre-write selection.
use crate::boundary::{deserialize_non_null_option, BoundaryError, BoundaryResult, ResourceLimits};
use crate::command_planner::{code_block_node_name, insertion_marks, SemanticOperation};
use crate::input_rules::{
    compile_pattern, edit, filter_input_text, MAX_DELIMITER_BYTES, MAX_RULES,
};
use crate::model::{Document, Node};
use crate::position::PositionMap;
use crate::schema::{NodeRole, Schema};
use crate::yrs_engine::{
    OperationError, OperationResult, ResolvedSelection, SelectionInput, TypedCommand,
    YrsDocumentEngine,
};
use regex::Regex;
use serde::Deserialize;
use std::sync::Arc;

#[derive(Debug, Clone, Deserialize)]
#[serde(transparent)]
pub(crate) struct BehaviorRulesConfig(Vec<Rule>);

#[derive(Debug, Clone, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Rule {
    PreventNodeSelection {
        node_type: String,
    },
    Pair {
        open: char,
        close: char,
    },
    Paste {
        find: String,
        replace: String,
    },
    PasteNode {
        #[serde(rename = "match")]
        pattern: String,
        node_type: String,
        attr: String,
    },
    Command {
        command: Command,
        #[serde(default, deserialize_with = "deserialize_non_null_option")]
        node_type: Option<String>,
        action: Action,
    },
}

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
enum Action {
    Block {},
    Redirect { command: Redirect },
}

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Redirect {
    InsertLineBreak,
    SplitBlock,
    DeleteBackward,
    SetParagraph,
    ToggleCodeBlock,
    ToggleBlockquote,
    UnwrapFromList,
    IndentListItem,
    OutdentListItem,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Command {
    InsertText,
    ReplaceSelectionText,
    DeleteRange,
    DeleteBackward,
    Paste,
    SplitBlock,
    DeleteAndSplit,
    InsertContentJson,
    InsertContentHtml,
    InsertContentMarkdown,
    ToggleMark,
    SetMark,
    UnsetMark,
    SetTextColor,
    ToggleHeading,
    SetParagraph,
    SetTextAlign,
    UnsetTextAlign,
    ToggleCodeBlock,
    ToggleBlockquote,
    ApplyListType,
    WrapInList,
    UnwrapFromList,
    IndentListItem,
    OutdentListItem,
    ToggleTaskItemChecked,
    InsertNode,
    UpdateNodeAttrs,
    UpdateInlineNode,
    ResizeImage,
    MoveSelection,
    Table,
}

impl Command {
    // Both native adapters can send a range operation for a single key at a caret.
    fn matches(self, target: Self, committed_key: bool) -> bool {
        self == target
            || committed_key
                && matches!(
                    (self, target),
                    (Self::DeleteRange, Self::DeleteBackward)
                        | (Self::ReplaceSelectionText, Self::InsertText)
                )
    }

    fn of(command: &TypedCommand) -> Option<Self> {
        use TypedCommand::*;
        Some(match command {
            InputRule(_) => return None,
            InsertText { .. } => Self::InsertText,
            ReplaceSelectionText { .. } => Self::ReplaceSelectionText,
            DeleteRange { .. } => Self::DeleteRange,
            DeleteBackward => Self::DeleteBackward,
            Paste { .. } => Self::Paste,
            SplitBlock => Self::SplitBlock,
            DeleteAndSplit => Self::DeleteAndSplit,
            InsertContentJson { .. } => Self::InsertContentJson,
            InsertContentHtml { .. } => Self::InsertContentHtml,
            InsertContentMarkdown { .. } => Self::InsertContentMarkdown,
            ToggleMark { .. } => Self::ToggleMark,
            SetMark { .. } => Self::SetMark,
            UnsetMark { .. } => Self::UnsetMark,
            SetTextColor { .. } => Self::SetTextColor,
            ToggleHeading { .. } => Self::ToggleHeading,
            SetParagraph => Self::SetParagraph,
            SetTextAlign { .. } => Self::SetTextAlign,
            UnsetTextAlign => Self::UnsetTextAlign,
            ToggleCodeBlock => Self::ToggleCodeBlock,
            ToggleBlockquote => Self::ToggleBlockquote,
            ApplyListType { .. } => Self::ApplyListType,
            WrapInList { .. } => Self::WrapInList,
            UnwrapFromList => Self::UnwrapFromList,
            IndentListItem => Self::IndentListItem,
            OutdentListItem => Self::OutdentListItem,
            ToggleTaskItemChecked { .. } => Self::ToggleTaskItemChecked,
            InsertNode { .. } => Self::InsertNode,
            UpdateNodeAttrs { .. } => Self::UpdateNodeAttrs,
            UpdateInlineNode { .. } => Self::UpdateInlineNode,
            ResizeImage { .. } => Self::ResizeImage,
            MoveSelection { .. } => Self::MoveSelection,
            Table(_) => Self::Table,
        })
    }
}

#[derive(Default, Clone)]
pub(crate) struct BehaviorRules(Arc<CompiledRules>);

#[derive(Default)]
struct CompiledRules {
    non_selectable: Vec<String>,
    commands: Vec<(Command, Option<String>, Action)>,
    pairs: Vec<(char, char)>,
    paste: Vec<PasteRule>,
    hard_break: Option<String>,
    code_block: Option<String>,
}

enum PasteRule {
    Replace {
        find: String,
        replace: String,
    },
    Node {
        pattern: Regex,
        node_type: String,
        attr: String,
    },
}

impl BehaviorRulesConfig {
    pub(crate) fn compile(&self, schema: &Schema) -> BoundaryResult<BehaviorRules> {
        if self.0.is_empty() || self.0.len() > MAX_RULES {
            return Err(BoundaryError::new(
                "CONFIG_INVALID",
                format!("policy.behaviorRules requires 1 to {MAX_RULES} rules"),
            ));
        }
        let mut result = CompiledRules::default();
        for (index, rule) in self.0.iter().enumerate() {
            let invalid = |message: &str| {
                BoundaryError::new(
                    "CONFIG_INVALID",
                    format!("policy.behaviorRules[{index}]: {message}"),
                )
            };
            match rule {
                Rule::PreventNodeSelection { node_type } => {
                    if !schema
                        .node(node_type)
                        .is_some_and(|spec| spec.is_void || crate::alignment::eligible(spec))
                    {
                        return Err(invalid(
                            "preventNodeSelection requires a selectable node type",
                        ));
                    }
                    result.non_selectable.push(node_type.clone());
                }
                Rule::Pair { open, close } => {
                    if [open, close].iter().any(|ch| matches!(ch, '\r' | '\n')) {
                        return Err(invalid("pair delimiters must be single-line characters"));
                    }
                    result.pairs.push((*open, *close));
                }
                Rule::Paste { find, replace } => {
                    if find.is_empty()
                        || find.len() > MAX_DELIMITER_BYTES
                        || replace.len() > MAX_DELIMITER_BYTES
                    {
                        return Err(invalid("invalid literal paste replacement length"));
                    }
                    result.paste.push(PasteRule::Replace {
                        find: find.clone(),
                        replace: replace.clone(),
                    });
                }
                Rule::PasteNode {
                    pattern,
                    node_type,
                    attr,
                } => {
                    let Some(node) = schema.node(node_type) else {
                        return Err(invalid("unknown paste node"));
                    };
                    if !node.is_void
                        || !matches!(node.role, NodeRole::Block)
                        || node.table_role.is_some()
                        || node.attrs.get(attr).and_then(|spec| spec.declared_type())
                            != Some("string")
                        || node
                            .attrs
                            .iter()
                            .any(|(name, spec)| name != attr && !spec.has_default)
                    {
                        return Err(invalid("pasteNode requires a block atom with a string attribute and defaults for other attributes"));
                    }
                    result.paste.push(PasteRule::Node {
                        pattern: compile_pattern(pattern, false)
                            .map_err(|error| invalid(&error))?,
                        node_type: node_type.clone(),
                        attr: attr.clone(),
                    });
                }
                Rule::Command {
                    command,
                    node_type,
                    action,
                } => {
                    if node_type
                        .as_ref()
                        .is_some_and(|name| !schema.is_text_block(name))
                    {
                        return Err(invalid("nodeType must name a text block"));
                    }
                    if matches!(
                        action,
                        Action::Redirect {
                            command: Redirect::InsertLineBreak
                        }
                    ) {
                        result.code_block = code_block_node_name(schema).map(str::to_owned);
                        result.hard_break = schema.hard_break_node_types().min().map(str::to_owned);
                        if result.hard_break.is_none()
                            && (node_type.is_none() || *node_type != result.code_block)
                        {
                            return Err(invalid(
                                "insertLineBreak requires a hard break node outside code blocks",
                            ));
                        }
                    }
                    result.commands.push((*command, node_type.clone(), *action));
                }
            }
        }
        Ok(BehaviorRules(Arc::new(result)))
    }
}

pub(crate) enum BehaviorOutcome {
    Forward(TypedCommand),
    Transform(TypedCommand),
    Block,
}

impl BehaviorOutcome {
    pub(crate) fn into_command(self) -> Option<TypedCommand> {
        match self {
            Self::Forward(command) | Self::Transform(command) => Some(command),
            Self::Block => None,
        }
    }
}

impl BehaviorRules {
    pub(crate) fn blocks_selection(
        &self,
        request_id: u64,
        engine: &YrsDocumentEngine,
        selection: &SelectionInput,
    ) -> OperationResult<bool> {
        if self.0.non_selectable.is_empty() || !matches!(selection, SelectionInput::Node { .. }) {
            return Ok(false);
        }
        let ResolvedSelection::Node { at } =
            engine.resolve_selection_input_for_planning(request_id, selection)?
        else {
            return Ok(false);
        };
        Ok(engine
            .document()
            .and_then(|document| crate::yrs_engine::node_at_opening(document, at.document))
            .is_some_and(|node| {
                self.0
                    .non_selectable
                    .iter()
                    .any(|name| name == node.node_type())
            }))
    }

    pub(crate) fn is_empty(&self) -> bool {
        self.0.pairs.is_empty() && self.0.commands.is_empty() && self.0.paste.is_empty()
    }

    fn pair_for(&self, text: &str) -> Option<(char, char)> {
        self.0
            .pairs
            .iter()
            .copied()
            .find(|(open, _)| text.len() == open.len_utf8() && text.starts_with(*open))
    }

    // Test the command before resolving the native selection or scanning its UTF-16 prefix.
    pub(crate) fn might_match(&self, command: &TypedCommand, committed_key: bool) -> bool {
        if self.is_empty() {
            return false;
        }
        let Some(name) = Command::of(command) else {
            return false;
        };
        if self
            .0
            .commands
            .iter()
            .any(|(target, _, _)| name.matches(*target, committed_key))
        {
            return true;
        }
        match command {
            TypedCommand::Paste { .. } => !self.0.paste.is_empty(),
            TypedCommand::InsertText { text } | TypedCommand::ReplaceSelectionText { text } => {
                committed_key && self.pair_for(text).is_some()
            }
            _ => !self.0.pairs.is_empty() && name.matches(Command::DeleteBackward, committed_key),
        }
    }

    pub(crate) fn apply(
        &self,
        request_id: u64,
        command: TypedCommand,
        document: &Document,
        map: &PositionMap,
        selection: &ResolvedSelection,
        limits: &ResourceLimits,
    ) -> OperationResult<Option<TypedCommand>> {
        self.prepare(request_id, command, document, map, selection, limits)
            .map(BehaviorOutcome::into_command)
    }

    pub(crate) fn prepare(
        &self,
        request_id: u64,
        command: TypedCommand,
        document: &Document,
        map: &PositionMap,
        selection: &ResolvedSelection,
        limits: &ResourceLimits,
    ) -> OperationResult<BehaviorOutcome> {
        if self.is_empty() {
            return Ok(BehaviorOutcome::Forward(command));
        }
        let outcome = self.apply_command(command, document, map, selection, false);
        if self.0.paste.is_empty() {
            return Ok(outcome);
        }
        let BehaviorOutcome::Forward(command @ TypedCommand::Paste { .. }) = outcome else {
            return Ok(outcome);
        };
        self.apply_paste(request_id, command, document, selection, limits)
    }

    pub(crate) fn apply_key(
        &self,
        command: TypedCommand,
        document: &Document,
        map: &PositionMap,
        selection: &ResolvedSelection,
    ) -> BehaviorOutcome {
        let at_caret =
            matches!(selection, ResolvedSelection::Text { anchor, head } if anchor == head);
        self.apply_command(command, document, map, selection, at_caret)
    }

    fn apply_command(
        &self,
        command: TypedCommand,
        document: &Document,
        map: &PositionMap,
        selection: &ResolvedSelection,
        committed_key: bool,
    ) -> BehaviorOutcome {
        let Some(name) = Command::of(&command) else {
            return BehaviorOutcome::Forward(command);
        };
        let block = std::cell::LazyCell::new(|| {
            let ResolvedSelection::Text { head, .. } = selection else {
                return None;
            };
            let index = map.find_block_for_doc_pos(head.document)?;
            let node = document.node_at(map.block_path(index)?)?;
            Some((
                node,
                head.document.checked_sub(map.effective_doc_start(index))?,
            ))
        });
        let block_name = || block.map(|(node, _)| node.node_type());
        for (target, node_type, action) in &self.0.commands {
            if !name.matches(*target, committed_key)
                || node_type
                    .as_deref()
                    .is_some_and(|expected| block_name() != Some(expected))
            {
                continue;
            }
            let Action::Redirect { command: redirect } = action else {
                return BehaviorOutcome::Block;
            };
            return BehaviorOutcome::Transform(match redirect {
                Redirect::InsertLineBreak
                    if self
                        .0
                        .code_block
                        .as_deref()
                        .is_some_and(|code| block_name() == Some(code)) =>
                {
                    TypedCommand::ReplaceSelectionText {
                        text: crate::clipboard::LINE_BREAK_TEXT.into(),
                    }
                }
                Redirect::InsertLineBreak => TypedCommand::InsertNode {
                    node_type: match self.0.hard_break.clone() {
                        Some(name) => name,
                        None => return BehaviorOutcome::Block,
                    },
                },
                Redirect::SplitBlock => TypedCommand::SplitBlock,
                Redirect::DeleteBackward => TypedCommand::DeleteBackward,
                Redirect::SetParagraph => TypedCommand::SetParagraph,
                Redirect::ToggleCodeBlock => TypedCommand::ToggleCodeBlock,
                Redirect::ToggleBlockquote => TypedCommand::ToggleBlockquote,
                Redirect::UnwrapFromList => TypedCommand::UnwrapFromList,
                Redirect::IndentListItem => TypedCommand::IndentListItem,
                Redirect::OutdentListItem => TypedCommand::OutdentListItem,
            });
        }
        if name.matches(Command::DeleteBackward, committed_key) && !self.0.pairs.is_empty() {
            if let ResolvedSelection::Text { anchor, head } = selection {
                if anchor == head
                    && block
                        .and_then(|(node, offset)| adjacent_text(node, offset))
                        .is_some_and(|pair| self.0.pairs.contains(&pair))
                {
                    let from = head.document - 1;
                    let to = head.document + 1;
                    return BehaviorOutcome::Transform(TypedCommand::InputRule(edit(
                        vec![SemanticOperation::DeleteRange { from, to }],
                        from,
                        None,
                    )));
                }
            }
        }
        BehaviorOutcome::Forward(command)
    }

    fn apply_paste(
        &self,
        request_id: u64,
        mut command: TypedCommand,
        document: &Document,
        selection: &ResolvedSelection,
        limits: &ResourceLimits,
    ) -> OperationResult<BehaviorOutcome> {
        let TypedCommand::Paste {
            fragment,
            html,
            text: Some(text),
            plain_text,
            cell_drop: None,
            input_filter,
            allow_base64_images,
        } = &mut command
        else {
            return Ok(BehaviorOutcome::Forward(command));
        };
        // Empty text can be the native cut intent. Rich representations retain priority.
        if text.is_empty() || !*plain_text && (fragment.is_some() || html.is_some()) {
            return Ok(BehaviorOutcome::Forward(command));
        }
        let filtered = match input_filter.as_ref() {
            Some(Ok(filter)) => std::borrow::Cow::Owned(filter_input_text(text, Some(filter))),
            Some(Err(message)) => {
                return Err(OperationError::operation_invalid(
                    request_id,
                    0,
                    "inputFilter",
                    message.to_owned(),
                ))
            }
            None => std::borrow::Cow::Borrowed(text.as_str()),
        };
        for rule in &self.0.paste {
            match rule {
                PasteRule::Replace { find, replace } if filtered.contains(find) => {
                    let bytes = filtered.len().saturating_add(
                        replace
                            .len()
                            .saturating_sub(find.len())
                            .saturating_mul(filtered.matches(find).count()),
                    );
                    if bytes > limits.max_input_bytes {
                        return Err(OperationError::document_limit_exceeded(
                            request_id,
                            None,
                            crate::clipboard::MAX_INPUT_BYTES_FIELD,
                            limits.max_input_bytes as u64,
                            bytes as u64,
                        ));
                    }
                    *text = filtered.replace(find, replace);
                    if text.is_empty() {
                        return Ok(BehaviorOutcome::Block);
                    }
                    return Ok(BehaviorOutcome::Transform(command));
                }
                PasteRule::Node {
                    pattern,
                    node_type,
                    attr,
                } if matches!(selection, ResolvedSelection::Text { .. })
                    && pattern.is_match(&filtered)
                    && crate::clipboard::is_safe_url(&filtered, *allow_base64_images) =>
                {
                    return Ok(BehaviorOutcome::Transform(
                        TypedCommand::InsertContentJson {
                            json: serde_json::json!({
                                "type":document.root().node_type(),
                                "content":[{"type":node_type,"attrs":{(attr):filtered}}]
                            }),
                        },
                    ));
                }
                _ => {}
            }
        }
        Ok(BehaviorOutcome::Forward(command))
    }

    pub(crate) fn pair_input(
        &self,
        engine: &YrsDocumentEngine,
        selection: &ResolvedSelection,
        text: &str,
        filter: Option<&Regex>,
    ) -> Option<TypedCommand> {
        let (open, close) = self.pair_for(text)?;
        let ResolvedSelection::Text { anchor, head } = selection else {
            return None;
        };
        if anchor != head || filter.is_some_and(|filter| !filter.is_match(&close.to_string())) {
            return None;
        }
        let pos = head.document;
        let document = engine.document()?;
        let block = document.resolve(pos).ok()?;
        if !engine
            .schema()
            .is_text_block(block.parent(document).node_type())
        {
            return None;
        }
        let stored = engine
            .stored_marks()
            .filter(|_| engine.resolved_selection() == Some(selection));
        let marks = insertion_marks(document, engine.schema(), pos, stored, pos);
        let operation = SemanticOperation::InsertText {
            pos,
            text: format!("{open}{close}"),
            marks: marks.clone(),
        };
        Some(TypedCommand::InputRule(edit(
            vec![operation],
            pos + 1,
            Some(marks),
        )))
    }
}

fn adjacent_text(node: &Node, offset: u32) -> Option<(char, char)> {
    let mut cursor = 0;
    let mut before = None;
    for child in node.content()?.iter() {
        let end = cursor + child.node_size();
        if end >= offset {
            let mut text = child.text_str()?.chars();
            if cursor < offset {
                before = text.nth((offset - cursor - 1) as usize);
            }
            if end > offset {
                return Some((before?, text.next()?));
            }
        }
        cursor = end;
    }
    None
}
