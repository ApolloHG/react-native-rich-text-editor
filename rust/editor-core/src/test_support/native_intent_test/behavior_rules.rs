use super::*;
use crate::document_api::DocumentApiFacade;
use crate::native_transaction_bridge::NativeBridgeOutcome;
use crate::schema::Schema;
use crate::session::{EditorInitialization, InitialContent};

fn configured(document: Value, rules: Value, schema: Schema) -> EditorSession {
    let config = EditorSessionConfig {
        initialization: EditorInitialization::Local {
            initial_content: InitialContent::Json(document.to_string()),
        },
        behavior_rules: Some(serde_json::from_value(rules).unwrap()),
        ..EditorSessionConfig::local_for_test()
    };
    let mut session = DocumentApiFacade::admit(config, schema).unwrap();
    session.attach_collaboration_runtime();
    session
}

#[test]
fn paired_typing_at_a_native_caret_and_backspace_each_make_one_undoable_commit() {
    let original = doc(json!([paragraph(json!([text("👋ab")]))]));
    let mut session = configured(
        original.clone(),
        json!([{"kind":"pair","open":"(","close":")"}]),
        tiptap_table_schema(),
    );
    let before = session_audit(&session);
    applied(&mut session, FIRST_PLANNING_REQUEST, (2, 2), insert("("));
    let paired = doc(json!([paragraph(json!([text("👋a()b")]))]));
    assert_eq!(session.engine.document_json().unwrap(), paired);
    assert_eq!(caret(&session), 3);
    let after = session_audit(&session);
    assert_eq!(after.document_revision, before.document_revision + 1);
    assert_eq!(
        after.outbox_pending_updates,
        before.outbox_pending_updates + 1
    );
    applied(
        &mut session,
        FIRST_PLANNING_REQUEST + 1,
        (3, 3),
        json!({"type":"deleteBackward"}),
    );
    assert_eq!(session.engine.document_json().unwrap(), original);
    assert_eq!(caret(&session), 2);
    session
        .engine
        .undo(FIRST_PLANNING_REQUEST + 2)
        .unwrap()
        .unwrap();
    assert_eq!(session.engine.document_json().unwrap(), paired);
    session
        .engine
        .undo(FIRST_PLANNING_REQUEST + 3)
        .unwrap()
        .unwrap();
    assert_eq!(session.engine.document_json().unwrap(), original);
}

#[test]
fn pairing_leaves_composition_replacements_and_multi_scalar_commits_intact() {
    let mut session = configured(
        doc(json!([paragraph(json!([text("abc")]))])),
        json!([{"kind":"pair","open":"(","close":")"}]),
        tiptap_table_schema(),
    );
    applied(
        &mut session,
        FIRST_PLANNING_REQUEST,
        (0, 3),
        json!({"type":"replaceSelectionText","text":"("}),
    );
    applied(
        &mut session,
        FIRST_PLANNING_REQUEST + 1,
        (1, 1),
        insert("a("),
    );
    assert_eq!(
        session.engine.document_json().unwrap(),
        doc(json!([paragraph(json!([text("(a(")]))]))
    );
}

#[test]
fn enter_redirects_to_schema_break_and_backspace_is_suppressed_before_a_write() {
    let mut session = configured(
        doc(json!([paragraph(json!([text("ab")]))])),
        json!([
            {"kind":"command","command":"splitBlock","nodeType":"paragraph","action":{"type":"redirect","command":"insertLineBreak"}},
            {"kind":"command","command":"deleteBackward","action":{"type":"block"}}
        ]),
        tiptap_table_schema(),
    );
    applied(
        &mut session,
        FIRST_PLANNING_REQUEST,
        (1, 1),
        json!({"type":"splitBlock"}),
    );
    assert_eq!(
        session.engine.document_json().unwrap(),
        doc(json!([paragraph(
            json!([text("a"),{"type":"hardBreak"},text("b")])
        )]))
    );
    let before = session_audit(&session);
    let result = submit(
        &mut session,
        FIRST_PLANNING_REQUEST + 1,
        (2, 2),
        json!({"type":"deleteBackward"}),
    );
    assert_eq!(result["type"], NOT_APPLICABLE, "{result}");
    assert_eq!(session_audit(&session), before);
}

#[test]
fn plain_paste_applies_the_first_matching_rewrite_but_retains_rich_paste() {
    let mut session = configured(
        doc(json!([empty_paragraph()])),
        json!([
            {"kind":"paste","find":"--","replace":"—"},
            {"kind":"paste","find":"—","replace":"!"},
        ]),
        tiptap_table_schema(),
    );
    applied(
        &mut session,
        FIRST_PLANNING_REQUEST,
        (0, 0),
        mark_command(json!({"type":"paste","text":"a--b--c"})),
    );
    assert_eq!(
        session.engine.document_json().unwrap(),
        doc(json!([paragraph(json!([text("a—b—c")]))]))
    );
    applied(
        &mut session,
        FIRST_PLANNING_REQUEST + 1,
        (5, 5),
        mark_command(json!({"type":"paste","text":"--","html":"<p><strong>--</strong></p>"})),
    );
    let after = session.engine.document_json().unwrap();
    assert_eq!(
        after["content"][0]["content"][1],
        marked("--", json!([{"type":"bold"}])),
        "{after}"
    );
}

#[test]
fn matching_url_becomes_a_schema_atom_and_undo_removes_it() {
    const URL: &str = "https://example.org/a";
    let schema=Schema::from_json(&json!({"nodes":[
        {"name":"doc","role":"doc","content":"block+"},
        {"name":"paragraph","role":"textBlock","group":"block","content":"text*"},
        {"name":"text","role":"text","content":""},
        {"name":"linkPreview","role":"block","group":"block","isVoid":true,"attrs":{"url":{"type":"string"}}}
    ],"marks":[]})).unwrap();
    let original = doc(json!([empty_paragraph()]));
    let mut session = configured(
        original.clone(),
        json!([{"kind":"pasteNode","match":r"https?://\S+","nodeType":"linkPreview","attr":"url"}]),
        schema,
    );
    applied(
        &mut session,
        FIRST_PLANNING_REQUEST,
        (0, 0),
        mark_command(json!({"type":"paste","text":URL})),
    );
    let after = session.engine.document_json().unwrap();
    assert_eq!(
        after["content"][0],
        json!({"type":"linkPreview","attrs":{"url":URL}}),
        "{after}"
    );
    session
        .engine
        .undo(FIRST_PLANNING_REQUEST + 1)
        .unwrap()
        .unwrap();
    assert_eq!(session.engine.document_json().unwrap(), original);
}

#[test]
fn batch_filter_uses_preview_selection_and_commits_nothing_when_blocked() {
    let mut session = configured(
        doc(json!([empty_paragraph()])),
        json!([
            {"kind":"command","command":"insertText","nodeType":"h1","action":{"type":"block"}}
        ]),
        tiptap_table_schema(),
    );
    let before = session_audit(&session);
    let envelope = json!({
        "version":1,"requestId":FIRST_PLANNING_REQUEST.to_string(),
        "baseDocumentRevision":session.engine.revision().to_string(),
        "command":{"type":"batch","commands":[{"type":"toggleHeading","level":1},insert("rejected")]}
    });
    let result = NativeTransactionBridge::new(&mut session)
        .submit_command(&envelope.to_string())
        .unwrap();
    assert_eq!(result, NativeBridgeOutcome::NotApplicable);
    assert_eq!(session_audit(&session), before);
}

#[test]
fn ime_range_backspace_removes_an_empty_pair_but_respects_selected_or_forward_ranges() {
    let empty = doc(json!([empty_paragraph()]));
    for (selection, deletion) in [
        ((0, 1), json!({"type":"deleteRange"})),
        (
            (1, 1),
            json!({"type":"deleteSurroundingText","before":1,"after":0}),
        ),
    ] {
        let mut session = configured(
            empty.clone(),
            json!([{"kind":"pair","open":"⟨","close":"⟩"}]),
            tiptap_table_schema(),
        );
        let mut request = FIRST_PLANNING_REQUEST;
        let mut send = |session: &mut EditorSession, selection, intent| {
            let outcome = submit(session, request, selection, intent);
            request += 1;
            assert_eq!(outcome["type"], TRANSACTION, "{outcome}");
            assert_eq!(outcome["inputRuleApplied"], Value::Null, "{outcome}");
            outcome["behaviorApplied"] == true
        };
        let replace = json!({"type":"replaceSelectionText","text":"⟨"});
        assert!(send(&mut session, (0, 0), replace.clone()));
        assert_eq!(caret(&session), 1);
        assert!(send(&mut session, selection, deletion));
        assert_eq!(session.engine.document_json().unwrap(), empty);
        assert!(send(&mut session, (0, 0), replace));
        assert!(!send(&mut session, (1, 2), json!({"type":"deleteRange"})));
        assert_eq!(
            session.engine.document_json().unwrap(),
            doc(json!([paragraph(json!([text("⟨")]))]))
        );
        assert!(send(&mut session, (1, 1), insert("⟨")));
        assert!(!send(&mut session, (1, 2), json!({"type":"setSelection"})));
        assert!(!send(&mut session, (1, 2), json!({"type":"deleteRange"})));
        assert_eq!(
            session.engine.document_json().unwrap(),
            doc(json!([paragraph(json!([text("⟨⟩")]))]))
        );
    }
}

#[test]
fn native_ime_range_aliases_obey_command_filters_only_at_the_current_caret() {
    let mut session = configured(
        doc(json!([paragraph(json!([text("abc")]))])),
        json!([
            {"kind":"command","command":"insertText","action":{"type":"block"}},
            {"kind":"command","command":"deleteBackward","action":{"type":"block"}},
        ]),
        tiptap_table_schema(),
    );
    applied(
        &mut session,
        FIRST_PLANNING_REQUEST,
        (1, 1),
        json!({"type":"setSelection"}),
    );
    let before = session_audit(&session);
    let replace = json!({"type":"replaceSelectionText","text":"x"});
    for (request, selection, intent) in [
        (FIRST_PLANNING_REQUEST + 1, (1, 1), replace.clone()),
        (
            FIRST_PLANNING_REQUEST + 2,
            (0, 1),
            json!({"type":"deleteRange"}),
        ),
    ] {
        let result = submit(&mut session, request, selection, intent);
        assert_eq!(result["type"], NOT_APPLICABLE, "{result}");
        assert_eq!(result["behaviorApplied"], true, "{result}");
        assert_eq!(session_audit(&session), before);
    }
    applied(&mut session, FIRST_PLANNING_REQUEST + 3, (1, 2), replace);
    assert_eq!(
        session.engine.document_json().unwrap(),
        doc(json!([paragraph(json!([text("axc")]))]))
    );
}

#[test]
fn legacy_input_commit_obeys_pair_policy_and_rejects_growth_over_the_session_limit() {
    let config = EditorSessionConfig {
        behavior_rules: Some(
            serde_json::from_value(json!([{"kind":"pair","open":"(","close":")"}])).unwrap(),
        ),
        max_length: Some(2),
        ..EditorSessionConfig::local_for_test()
    };
    let mut session = DocumentApiFacade::admit(config, tiptap_table_schema()).unwrap();
    let mut send = |request: u64| {
        let envelope = json!({
            "version":1,"requestId":request.to_string(),
            "baseDocumentRevision":session.engine.revision().to_string(),
            "text":"("
        });
        NativeTransactionBridge::new(&mut session).submit_input(&envelope.to_string())
    };
    assert!(matches!(
        send(FIRST_PLANNING_REQUEST).unwrap(),
        NativeBridgeOutcome::Transaction(_)
    ));
    let error = send(FIRST_PLANNING_REQUEST + 1).unwrap_err();
    assert_eq!(error.code, "DOCUMENT_LIMIT_EXCEEDED", "{}", error.message);
    assert_eq!(
        session.engine.document_json().unwrap(),
        doc(json!([paragraph(json!([text("()")]))]))
    );
    assert_eq!(caret(&session), 1);
}
