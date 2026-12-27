use crate::native_transaction_bridge::native_bridge_test_support as batch_support;

fn apply_batch(editor: &str, revision: u64, commands: serde_json::Value) -> FfiJsonResult {
    submit_batch(
        editor,
        revision,
        json!({ "type": "batch", "commands": commands }),
    )
}

fn submit_batch(editor: &str, revision: u64, command: serde_json::Value) -> FfiJsonResult {
    super::editor::editor_v2_apply_command(
        editor.to_owned(),
        json!({
            "version": 1, "requestId": "1", "baseDocumentRevision": revision.to_string(),
            "command": command
        })
        .to_string(),
    )
}

#[test]
fn command_batch_disjoint_atom_patches_preserve_branch_ids_and_concurrent_text() {
    use yrs::updates::decoder::Decode;
    use yrs::{Doc, ReadTxn, Text, Transact, Update, XmlFragment, XmlOut};

    const FRAGMENT: &str = "prosemirror";
    const BODY: &str = "body";
    const FIRST_ATOM: usize = 0;
    const ATOM_SIZE: usize = 1;
    const PARAGRAPH_TOKENS: usize = 2;
    let last_atom = ATOM_SIZE + PARAGRAPH_TOKENS + BODY.chars().count();
    let editor = create_editor(json!({
        "schema": {
            "nodes": [
                { "name": "doc", "content": "block+", "role": "doc" },
                { "name": "paragraph", "content": "text*", "group": "block", "role": "textBlock" },
                { "name": "text", "content": "", "role": "text" },
                { "name": "card", "content": "", "group": "block", "role": "block",
                  "isVoid": true, "attrs": { "title": { "default": "" } } }
            ],
            "marks": []
        },
        "initialization": { "type": "localJson", "json": {
            "type": "doc", "content": [
                { "type": "card", "attrs": {"title": "left"} },
                { "type": "paragraph", "content": [{ "type": "text", "text": BODY }] },
                { "type": "card", "attrs": {"title": "right"} }
            ]
        }}
    }));
    let id = editor.parse().unwrap();
    let peer = |audit: &batch_support::NativeSessionAudit| {
        let doc = Doc::new();
        doc.transact_mut()
            .apply_update(Update::decode_v1(audit.encoded_state.as_deref().unwrap()).unwrap())
            .unwrap();
        doc
    };
    let branch_ids = |doc: &Doc| {
        let txn = doc.transact();
        let root = txn.get_xml_fragment(FRAGMENT).unwrap();
        root.children(&txn)
            .map(|node| node.id())
            .collect::<Vec<_>>()
    };
    let before = batch_support::session_audit(id).unwrap();
    let remote = peer(&before);
    let ids = branch_ids(&remote);
    let remote_update = {
        let mut txn = remote.transact_mut();
        let state = txn.state_vector();
        let root = txn.get_xml_fragment(FRAGMENT).unwrap();
        let XmlOut::Element(paragraph) = root.get(&txn, 1).unwrap() else {
            panic!("expected the intervening paragraph");
        };
        let XmlOut::Text(text) = paragraph.get(&txn, 0).unwrap() else {
            panic!("expected body text");
        };
        text.insert(&mut txn, 0, "remote ");
        txn.encode_state_as_update_v1(&state)
    };
    let result = apply_batch(
        &editor,
        before.document_revision,
        json!([
            { "type": "updateNodeAttrs", "docPos": FIRST_ATOM, "attrs": { "title": "new left" } },
            { "type": "updateNodeAttrs", "docPos": last_atom, "attrs": { "title": "new right" } }
        ]),
    );
    assert!(result.error.is_none(), "patches failed: {:?}", result.error);
    let patched = batch_support::session_audit(id).unwrap();
    assert_eq!(branch_ids(&peer(&patched)), ids);
    let patched = patched.document_json.unwrap();
    assert_eq!(patched["content"][0]["attrs"]["title"], "new left");
    assert_eq!(patched["content"][2]["attrs"]["title"], "new right");
    assert!(batch_support::apply_remote_update(id, 2, &remote_update).unwrap());
    assert!(batch_support::undo(id, 3).unwrap());
    let undone = batch_support::session_audit(id).unwrap();
    let mut expected = before.document_json.unwrap();
    expected["content"][1]["content"][0]["text"] = json!("remote body");
    assert_eq!(undone.document_json, Some(expected));
    assert_eq!(branch_ids(&peer(&undone)), ids);
    batch_support::destroy_session(id);
}

#[test]
fn command_batch_auto_groups_adjacent_typing_after_a_default_boundary() {
    let editor = create_editor(json!({ "initialization": { "type": "localEmpty" } }));
    let id = editor.parse().unwrap();
    let revision = || batch_support::session_audit(id).unwrap().document_revision;
    let first = apply_batch(
        &editor,
        revision(),
        json!([{ "type": "insertText", "text": "base" }]),
    );
    assert!(
        first.error.is_none(),
        "first batch failed: {:?}",
        first.error
    );
    for text in ["one", "two"] {
        let result = submit_batch(
            &editor,
            revision(),
            json!({
                "type": "batch", "history": "auto", "commands": [
                    { "type": "insertText", "text": " " },
                    { "type": "insertText", "text": text }
                ]
            }),
        );
        assert!(
            result.error.is_none(),
            "auto batch failed: {:?}",
            result.error
        );
    }
    let html = || {
        batch_support::session_audit(id)
            .unwrap()
            .document_html
            .unwrap()
    };
    assert_eq!(html(), "<p>base one two</p>");
    assert!(batch_support::undo(id, 2).unwrap());
    assert_eq!(html(), "<p>base</p>");
    assert!(batch_support::redo(id, 3).unwrap());
    assert_eq!(html(), "<p>base one two</p>");
    batch_support::destroy_session(id);
}

#[test]
fn command_batch_table_actions_resolve_the_just_inserted_table() {
    let editor = create_editor(json!({
        "schema": crate::tables::tests::tabled_schema_json(crate::tables::tests::PROSEMIRROR_TABLE_NAMES),
        "initialization": { "type": "localEmpty" }
    }));
    let id = editor.parse().unwrap();
    let before = batch_support::session_audit(id).unwrap();
    let result = apply_batch(
        &editor,
        before.document_revision,
        json!([
            { "type": "insertTable", "rows": 1, "columns": 1, "withHeaderRow": false },
            { "type": "addTableRow", "side": "after" },
            { "type": "insertText", "text": "first" }
        ]),
    );
    assert!(
        result.error.is_none(),
        "table batch failed: {:?}",
        result.error
    );
    let after = batch_support::session_audit(id).unwrap();
    let doc = after.document_json.unwrap();
    let table = doc["content"]
        .as_array()
        .unwrap()
        .iter()
        .find(|node| node["type"] == "table")
        .expect("table");
    assert_eq!(table["content"].as_array().unwrap().len(), 2);
    assert!(after.document_html.unwrap().contains("first"));
    assert!(batch_support::undo(id, 2).unwrap());
    assert_eq!(
        batch_support::session_audit(id).unwrap().document_json,
        before.document_json
    );
    batch_support::destroy_session(id);
}

#[test]
fn command_batch_plans_against_previous_edits_and_commits_a_single_undoable_update() {
    let editor = create_editor(json!({ "initialization": { "type": "localEmpty" } }));
    let id = editor.parse().unwrap();
    batch_support::attach_runtime(id).unwrap();
    let before = batch_support::session_audit(id).unwrap();
    let result = apply_batch(
        &editor,
        before.document_revision,
        json!([
            { "type": "toggleMark", "markType": "bold" },
            { "type": "insertText", "text": "hello" },
            { "type": "toggleMark", "markType": "bold" },
            { "type": "insertText", "text": " world!" },
            { "type": "deleteRange", "range": {
                "from": { "kind": "scalar", "offset": 11 },
                "to": { "kind": "scalar", "offset": 12 }
            } },
            { "type": "toggleHeading", "level": 2 }
        ]),
    );
    assert!(result.error.is_none(), "batch failed: {:?}", result.error);
    let after = batch_support::session_audit(id).unwrap();
    assert_eq!(
        after.document_html.as_deref(),
        Some("<h2><strong>hello</strong> world</h2>")
    );
    assert_eq!(after.document_revision, before.document_revision + 1);
    assert_eq!(after.state_revision, before.state_revision + 1);
    assert_eq!(after.outbox_pending_updates, Some(1));
    assert!(after.can_undo);
    assert!(batch_support::undo(id, 2).unwrap());
    let undone = batch_support::session_audit(id).unwrap();
    assert_eq!(undone.document_json, before.document_json);
    assert!(!undone.can_undo);
    assert!(batch_support::redo(id, 3).unwrap());
    assert_eq!(
        batch_support::session_audit(id).unwrap().document_json,
        after.document_json
    );
    batch_support::destroy_session(id);
}

#[test]
fn command_batch_state_only_marks_feed_the_next_edit_without_an_undo_entry() {
    let editor = create_editor(json!({ "initialization": { "type": "localEmpty" } }));
    let id = editor.parse().unwrap();
    let before = batch_support::session_audit(id).unwrap();
    let marks = apply_batch(
        &editor,
        before.document_revision,
        json!([
            { "type": "setMark", "markType": "bold" },
            { "type": "toggleMark", "markType": "italic" },
            { "type": "unsetMark", "markType": "bold" }
        ]),
    );
    assert!(marks.error.is_none(), "marks failed: {:?}", marks.error);
    let styled = batch_support::session_audit(id).unwrap();
    assert_eq!(styled.document_revision, before.document_revision);
    assert_eq!(styled.state_revision, before.state_revision + 1);
    assert!(!styled.can_undo);
    let insert = apply_batch(
        &editor,
        styled.document_revision,
        json!([
            { "type": "insertText", "text": "once" },
            { "type": "toggleMark", "markType": "italic" }
        ]),
    );
    assert!(insert.error.is_none(), "insert failed: {:?}", insert.error);
    let next = batch_support::session_audit(id).unwrap();
    let input = super::editor::editor_v2_apply_input(editor, json!({
        "version": 1, "requestId": "2", "baseDocumentRevision": next.document_revision.to_string(),
        "text": " more"
    }).to_string());
    assert!(input.error.is_none(), "input failed: {:?}", input.error);
    let after = batch_support::session_audit(id).unwrap();
    assert_eq!(
        after.document_html.as_deref(),
        Some("<p><em>once</em> more</p>")
    );
    assert!(batch_support::undo(id, 3).unwrap());
    assert_eq!(
        batch_support::session_audit(id).unwrap().document_json,
        next.document_json
    );
    batch_support::destroy_session(id);
}

#[test]
fn command_batch_charges_intermediate_results_even_when_the_final_document_is_unchanged() {
    const OUTPUT_LIMIT: usize = 4 * 1024;
    let editor = create_editor(create_config_with_limit(
        "editing",
        "maxDerivedOutputBytes",
        json!(OUTPUT_LIMIT),
    ));
    let id = editor.parse().unwrap();
    let before = batch_support::session_audit(id).unwrap();
    let commands = vec![
        json!({ "type": "toggleMark", "markType": "bold" });
        EditingLimits::default().max_operations_per_transaction
    ];
    let error = apply_batch(&editor, before.document_revision, commands.into())
        .error
        .expect("the cumulative previews must consume the output budget");
    assert_eq!(error.code, "DOCUMENT_LIMIT_EXCEEDED");
    assert_eq!(error.limit, Some(OUTPUT_LIMIT.to_string()));
    let index: usize = error
        .operation_index
        .expect("failing command")
        .parse()
        .unwrap();
    assert!(index > 0, "a single preview should fit in the budget");
    assert_eq!(batch_support::session_audit(id).unwrap(), before);
    batch_support::destroy_session(id);
}

#[test]
fn command_batch_rejections_restore_document_selection_history_and_collaboration_state() {
    let editor = create_editor(create_config_with_limit(
        "editing",
        "maxOperationsPerTransaction",
        json!(2),
    ));
    let id = editor.parse().unwrap();
    batch_support::attach_runtime(id).unwrap();
    let before = batch_support::session_audit(id).unwrap();
    let apply = |commands| {
        let result = apply_batch(&editor, before.document_revision, commands);
        assert_eq!(batch_support::session_audit(id).unwrap(), before);
        result
    };
    let edit = json!({ "type": "insertText", "text": "must not persist" });
    let invalid = apply(json!([edit, { "type": "toggleMark", "markType": "missing" }]));
    assert_eq!(
        invalid
            .error
            .expect("unknown mark")
            .operation_index
            .as_deref(),
        Some("1")
    );
    let denied = apply(json!([edit, { "type": "indentListItem" }]));
    assert_eq!(denied.value.as_deref(), Some(r#"{"type":"notApplicable"}"#));
    let oversized = apply(json!([edit, edit, edit]))
        .error
        .expect("operation limit");
    assert_eq!(
        (oversized.limit.as_deref(), oversized.actual.as_deref()),
        (Some("2"), Some("3"))
    );
    assert!(apply(json!([])).error.is_some());
    assert!(
        apply(json!([edit, { "type": "batch", "commands": [edit] }]))
            .error
            .is_some()
    );
    batch_support::set_outbox_ceilings(id, 0, 0).unwrap();
    let outbox = apply(json!([edit, edit])).error.expect("outbox capacity");
    assert_eq!(outbox.code, "OPERATION_LIMIT_EXCEEDED");
    assert_eq!(outbox.limit.as_deref(), Some("0"));
    batch_support::destroy_session(id);
}
