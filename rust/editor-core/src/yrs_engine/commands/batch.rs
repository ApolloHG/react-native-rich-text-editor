use super::{
    plan, structural_batch::BatchBuilder, text, CommandPlan, PlanningContext, TypedCommand,
};
use crate::behavior_rules::BehaviorRules;
use crate::command_planner::SemanticCommandHistory;
use crate::position::PositionMap;
use crate::yrs_engine::compiler::{
    compile_preview, CompilationContext, PreviewBudget, SelectionPlan,
    StoredMarksCompilationContext, StoredMarksPlan,
};
use crate::yrs_engine::derived_state::{
    resolved_from_legacy_with_view, resolved_to_legacy, selection_table_index,
};
use crate::yrs_engine::editing_limits::CheckedWork;
use crate::yrs_engine::{
    Affinity, EditorOffsetKind, HistoryPolicy, OperationError, OperationResult, RelativeSelection,
    ResolvedSelection, SelectionIntent, TypedOperation, TypedTransaction,
};
use std::borrow::Cow;

pub(in crate::yrs_engine) fn plan_batch(
    base: PlanningContext<'_>,
    relative_selection: &RelativeSelection,
    commands: Vec<TypedCommand>,
    rules: &BehaviorRules,
) -> OperationResult<Option<(TypedTransaction, StoredMarksPlan)>> {
    let request_id = base.request_id;
    if commands.is_empty() {
        return Err(OperationError::transaction_invalid(
            request_id,
            "commands",
            "a command batch cannot be empty",
        ));
    }
    let limit = base.editing_limits.max_operations_per_transaction;
    CheckedWork::default().charge_operations(request_id, commands.len(), limit)?;
    let mut budget = PreviewBudget::default();
    let mut document = base.document.clone();
    let mut selection = base.selection.clone();
    let mut stored_marks = base.stored_marks.map(<[_]>::to_vec);
    let mut map = Cow::Borrowed(base.position_map);
    let mut rendered = Cow::Borrowed(base.rendered_text);
    let mut artifact = base.canonical_artifact.clone();
    let mut document_edit = None;
    let mut structural = BatchBuilder::new(request_id, base.document, base.schema);
    let mut edits = 0;

    for (index, command) in commands.into_iter().enumerate() {
        let at_command = |mut error: OperationError| {
            error.operation_index = Some(index);
            error
        };
        let Some(command) = rules
            .apply(
                request_id,
                command,
                &document,
                &map,
                &selection,
                base.resource_limits,
            )
            .map_err(at_command)?
        else {
            return Ok(None);
        };
        let typing_marks = match &command {
            TypedCommand::InputRule(edit) => edit.stored_marks_after.clone(),
            _ => None,
        };
        let current_base = document.shares_root_storage_with(base.document);
        let context = PlanningContext {
            document: &document,
            position_map: &map,
            rendered_text: &rendered,
            selection: &selection,
            stored_marks: stored_marks.as_deref(),
            canonical_artifact: &artifact,
            compilation_view: base.compilation_view.filter(|_| current_base),
            derived_state: base.derived_state.filter(|_| current_base),
            ..base
        };
        let transaction = match plan(context, command).map_err(at_command)? {
            CommandPlan::NotApplicable => return Ok(None),
            CommandPlan::Transaction(transaction) | CommandPlan::SelectionOnly(transaction) => {
                transaction
            }
        };
        let legacy = resolved_to_legacy(&selection);
        let compiled = compile_preview(
            CompilationContext {
                document: &document,
                selection: Some(&legacy),
                schema: base.schema,
                resource_limits: base.resource_limits,
                editing_limits: base.editing_limits,
                document_revision: base.revision,
                max_length: base.max_length,
                validation_certificate: context.validation_certificate(),
            },
            &transaction,
            context.compilation_view,
            Some(StoredMarksCompilationContext {
                stored_marks: stored_marks.as_deref(),
                resolved_selection: &selection,
                relative_selection,
            }),
            &mut budget,
        )
        .map_err(at_command)?;
        let StoredMarksPlan::Set(next_marks) = compiled.stored_marks_plan else {
            return Err(OperationError::engine_invariant_failed(
                request_id,
                Some(index),
                "batch preview lost its stored marks",
            ));
        };
        stored_marks = typing_marks.or(next_marks);
        if let Some(next) = compiled.canonical_artifact {
            artifact = next;
        }
        let changed = compiled.preview != document;
        if changed {
            edits += 1;
            document_edit = if edits == 1 && selection == *base.selection {
                Some(transaction)
            } else {
                document_edit.and_then(|prior| append_typing(prior, transaction, &selection))
            };
            if document_edit.is_none() {
                structural
                    .absorb_preview(&document, base.resource_limits)
                    .map_err(at_command)?;
                structural
                    .absorb_preview(&compiled.preview, base.resource_limits)
                    .map_err(at_command)?;
            }
            document = compiled.preview;
            map = Cow::Owned(PositionMap::build(&document, base.schema));
            rendered = Cow::Owned(crate::render::rendered_text(&document, base.schema));
        }
        if let SelectionPlan::Mapped(next) | SelectionPlan::Explicit(next) = compiled.selection_plan
        {
            if !changed && next != legacy {
                document_edit = None;
            }
            let tables = selection_table_index(&document, &next, base.schema, base.resource_limits);
            selection = resolved_from_legacy_with_view(
                &document,
                &next,
                base.schema,
                &map,
                &rendered,
                &tables,
            )
            .ok_or_else(|| {
                OperationError::selection_position_invalid(
                    request_id,
                    "selection",
                    "batch selection cannot be resolved",
                )
            })
            .map_err(at_command)?;
        }
    }

    let after = resolved_to_legacy(&selection);
    let transaction = if document == *base.document {
        let intent = if selection == *base.selection {
            SelectionIntent::Preserve
        } else {
            SelectionIntent::Set(text::direct_selection_input(&base, &after).ok_or_else(|| {
                OperationError::selection_position_invalid(
                    request_id,
                    "selection",
                    "batch selection is not representable",
                )
            })?)
        };
        TypedTransaction {
            request_id,
            base_document_revision: base.revision,
            origin: base.origin,
            operations: Vec::new(),
            selection_intent: intent,
            history_policy: HistoryPolicy::Skip,
        }
    } else if let Some(edit) = document_edit {
        edit
    } else {
        structural.absorb_preview(&document, base.resource_limits)?;
        let batch = structural.finish(&after).ok_or_else(|| {
            OperationError::engine_invariant_failed(
                request_id,
                None,
                "a command batch lost its staged child windows",
            )
        })?;
        text::checked_batch_transaction(
            &base,
            &resolved_to_legacy(base.selection),
            SemanticCommandHistory::FormatBoundary,
            batch,
            &crate::command_planner::SimulatedCommandPlan {
                document,
                selection: after,
            },
        )?
    };
    Ok(Some((transaction, StoredMarksPlan::Set(stored_marks))))
}

// Consecutive insertions at the advancing caret share one base-relative position.
fn append_typing(
    mut prior: TypedTransaction,
    mut next: TypedTransaction,
    selection: &ResolvedSelection,
) -> Option<TypedTransaction> {
    let ResolvedSelection::Text { anchor, head } = selection else {
        return None;
    };
    let [TypedOperation::InsertText { at, .. }] = next.operations.as_mut_slice() else {
        return None;
    };
    let TypedOperation::InsertText { at: base, .. } = prior.operations.first()? else {
        return None;
    };
    if anchor != head
        || at.kind != EditorOffsetKind::Scalar
        || at.offset != head.scalar
        || base.affinity != Affinity::After
        || prior.selection_intent != SelectionIntent::UseOperationResult
        || next.selection_intent != SelectionIntent::UseOperationResult
        || !prior
            .operations
            .iter()
            .all(|op| matches!(op, TypedOperation::InsertText { at, .. } if at == base))
    {
        return None;
    }
    *at = *base;
    prior.operations.append(&mut next.operations);
    Some(prior)
}
