use super::*;
use crate::document_api::DocumentApiFacade;
use crate::session::{EditorInitialization, InitialContent};

const URL: &str = "https://example.org";
const OTHER: &str = "http://example.com:8080/path?q=1&lang=en#part";

fn configured(document: Value) -> EditorSession {
    let config = EditorSessionConfig {
        initialization: EditorInitialization::Local {
            initial_content: InitialContent::Json(document.to_string()),
        },
        auto_link: true,
        input_rules: Some(serde_json::from_value(json!({"preset":"markdown"})).unwrap()),
        ..EditorSessionConfig::local_for_test()
    };
    let mut session = DocumentApiFacade::admit(config, tiptap_table_schema()).unwrap();
    session.attach_collaboration_runtime();
    session
}

fn link(url: &str) -> Value {
    json!({"type":"link","attrs":{"href":url}})
}

fn linked(url: &str) -> Value {
    marked(url, json!([link(url)]))
}

fn paste(text: &str) -> Value {
    mark_command(json!({"type":"paste","text":text}))
}

fn line(nodes: Value) -> Value {
    doc(json!([paragraph(nodes)]))
}

#[test]
fn typing_waits_for_a_boundary_and_formats_once_without_extending_the_link() {
    let mut session = configured(doc(json!([empty_paragraph()])));
    let typed = format!("👋 ({URL}/a_(b)).");
    let mut request = FIRST_PLANNING_REQUEST;
    for (i, ch) in typed.chars().enumerate() {
        applied(
            &mut session,
            request,
            (i as u32, i as u32),
            insert(&ch.to_string()),
        );
        request += 1;
    }
    let before = line(json!([text(&typed)]));
    assert_eq!(session.engine.document_json().unwrap(), before);
    let offset = typed.chars().count() as u32;
    let audit = session_audit(&session);
    applied(&mut session, request, (offset, offset), insert(" "));
    let after = session_audit(&session);
    assert_eq!(after.document_revision, audit.document_revision + 1);
    assert_eq!(
        after.outbox_pending_updates,
        audit.outbox_pending_updates + 1
    );
    assert_eq!(caret(&session), offset + 1);
    let target = format!("{URL}/a_(b)");
    let expected = line(json!([text("👋 ("), linked(&target), text("). ")]));
    assert_eq!(session.engine.document_json().unwrap(), expected);
    session.engine.undo(request + 1).unwrap().unwrap();
    assert_eq!(session.engine.document_json().unwrap(), before);
    session.engine.redo(request + 2).unwrap().unwrap();
    assert_eq!(session.engine.document_json().unwrap(), expected);
    applied(
        &mut session,
        request + 3,
        (offset + 1, offset + 1),
        insert("ok"),
    );
    assert_eq!(
        session.engine.document_json().unwrap(),
        line(json!([text("👋 ("), linked(&target), text("). ok")]))
    );
}

#[test]
fn return_links_the_preceding_token_and_preserves_formatting_across_runs() {
    let mut session = configured(line(json!([
        marked("https://", json!([{"type":"bold"}])),
        text("example.org")
    ])));
    let offset = URL.len() as u32;
    applied(
        &mut session,
        FIRST_PLANNING_REQUEST,
        (offset, offset),
        json!({"type":"splitBlock"}),
    );
    assert_eq!(
        session.engine.document_json().unwrap(),
        doc(json!([
            paragraph(json!([
                marked("https://", json!([{"type":"bold"},link(URL)])),
                marked("example.org", json!([link(URL)]))
            ])),
            empty_paragraph()
        ]))
    );
    let next = caret(&session);
    applied(
        &mut session,
        FIRST_PLANNING_REQUEST + 1,
        (next, next),
        insert("next"),
    );
    assert_eq!(
        session.engine.document_json().unwrap()["content"][1],
        paragraph(json!([text("next")]))
    );
}

#[test]
fn paste_and_composition_replace_only_the_selection_and_leave_the_caret_after_the_url() {
    let original = line(json!([text("a👋b")]));
    for input in [
        paste(URL),
        json!({"type":"replaceSelectionText","text":URL}),
    ] {
        let mut session = configured(original.clone());
        applied(&mut session, FIRST_PLANNING_REQUEST, (2, 1), input.clone());
        assert_eq!(
            session.engine.document_json().unwrap(),
            line(json!([text("a"), linked(URL), text("b")])),
            "{input}"
        );
        let offset = 1 + URL.len() as u32;
        assert_eq!(caret(&session), offset);
        applied(
            &mut session,
            FIRST_PLANNING_REQUEST + 1,
            (offset, offset),
            insert("!"),
        );
        assert_eq!(
            session.engine.document_json().unwrap(),
            line(json!([text("a"), linked(URL), text("!b")]))
        );
        session
            .engine
            .undo(FIRST_PLANNING_REQUEST + 2)
            .unwrap()
            .unwrap();
        session
            .engine
            .undo(FIRST_PLANNING_REQUEST + 3)
            .unwrap()
            .unwrap();
        assert_eq!(session.engine.document_json().unwrap(), original);
    }
}

#[test]
fn paste_links_multiple_urls_and_leaves_surrounding_content_alone() {
    let original = line(json!([text(&format!("{URL} | {URL}"))]));
    let offset = URL.len() as u32 + 1;
    let mut session = configured(original.clone());
    let pasted = format!("🔍 {URL}, {OTHER}.\r\n{URL}");
    applied(
        &mut session,
        FIRST_PLANNING_REQUEST,
        (offset, offset),
        paste(&pasted),
    );
    assert_eq!(
        session.engine.document_json().unwrap(),
        doc(json!([
            paragraph(json!([
                text(&format!("{URL} 🔍 ")),
                linked(URL),
                text(", "),
                linked(OTHER),
                text(".")
            ])),
            paragraph(json!([linked(URL), text(&format!("| {URL}"))]))
        ]))
    );
    assert_eq!(
        caret(&session),
        offset + pasted.replace("\r\n", "\n").chars().count() as u32
    );
    session
        .engine
        .undo(FIRST_PLANNING_REQUEST + 1)
        .unwrap()
        .unwrap();
    assert_eq!(session.engine.document_json().unwrap(), original);
}

#[test]
fn rich_paste_respects_explicit_links_code_and_other_marks() {
    let mut session = configured(doc(json!([empty_paragraph()])));
    let html =
        format!(r#"<p><strong>{URL}</strong> <code>{URL}</code> <a href="{OTHER}">{URL}</a></p>"#);
    applied(
        &mut session,
        FIRST_PLANNING_REQUEST,
        (0, 0),
        mark_command(json!({"type":"paste","html":html})),
    );
    assert_eq!(
        session.engine.document_json().unwrap(),
        line(json!([
            marked(URL, json!([{"type":"bold"},link(URL)])),
            text(" "),
            marked(URL, json!([{"type":"code"}])),
            text(" "),
            marked(URL, json!([link(OTHER)]))
        ]))
    );
}

#[test]
fn dangerous_ambiguous_and_incomplete_tokens_are_preserved_literally() {
    let mut session = configured(doc(json!([empty_paragraph()])));
    let input = [
        "javascript:alert(1)",
        "data:text/html,https://example.org",
        "file://example.org",
        "mailto:user@example.org",
        "//example.org",
        "www.example.org",
        "https://",
        "https://user:pw@example.org",
        "https://good.org@evil.org",
        "https://bad..host",
        "https://example.org:99999",
        "https://example.org/%zz",
        "https://example.org/%2",
        "https://example.org/soft\u{00ad}hyphen",
        "https://example.org\\@evil.org",
        "https://example.org/\u{202e}moc",
        "https://example.org\u{0000}.test",
        "https://example.org/\u{200b}hidden",
        &format!("{URL}/{}", "a".repeat(8192)),
    ]
    .join(" ");
    applied(&mut session, FIRST_PLANNING_REQUEST, (0, 0), paste(&input));
    assert_eq!(
        session.engine.document_json().unwrap(),
        line(json!([text(&input)]))
    );
}

#[test]
fn disabled_policy_and_code_blocks_do_not_add_marks() {
    let original = doc(json!([empty_paragraph()]));
    let mut disabled = planning_session(original);
    applied(&mut disabled, FIRST_PLANNING_REQUEST, (0, 0), paste(URL));
    applied(
        &mut disabled,
        FIRST_PLANNING_REQUEST + 1,
        (URL.len() as u32, URL.len() as u32),
        insert(" "),
    );
    assert_eq!(
        disabled.engine.document_json().unwrap(),
        line(json!([text(&format!("{URL} "))]))
    );
    let mut code = configured(doc(json!([{"type":"codeBlock"}])));
    applied(&mut code, FIRST_PLANNING_REQUEST, (0, 0), paste(URL));
    applied(
        &mut code,
        FIRST_PLANNING_REQUEST + 1,
        (URL.len() as u32, URL.len() as u32),
        json!({"type":"splitBlock"}),
    );
    assert_eq!(
        code.engine.document_json().unwrap(),
        doc(json!([{"type":"codeBlock","content":[text(&format!("{URL}\n"))]}]))
    );
}

#[test]
fn committed_suffix_links_the_entire_token_and_hard_break_ends_it() {
    let mut session = configured(line(json!([text("Go https://exam")])));
    let suffix = "ple.org and ";
    let offset = "Go https://exam".len() as u32;
    applied(
        &mut session,
        FIRST_PLANNING_REQUEST,
        (offset, offset),
        json!({"type":"replaceSelectionText","text":suffix}),
    );
    assert_eq!(
        session.engine.document_json().unwrap(),
        line(json!([text("Go "), linked(URL), text(" and ")]))
    );
    assert_eq!(caret(&session), offset + suffix.len() as u32);

    let mut session = configured(line(json!([text(URL)])));
    let offset = URL.len() as u32;
    applied(
        &mut session,
        FIRST_PLANNING_REQUEST,
        (offset, offset),
        mark_command(json!({"type":"insertNode","nodeType":"hardBreak"})),
    );
    assert_eq!(
        session.engine.document_json().unwrap(),
        line(json!([linked(URL),{"type":"hardBreak"}]))
    );
}

#[test]
fn multi_url_paste_into_a_bold_run_preserves_the_selection_style() {
    let mut session = configured(line(json!([marked("ab", json!([{"type":"bold"}]))])));
    let first = "HTTPS://EXAMPLE.ORG/notes/é%20test";
    let input = format!(" See <{first}> and \"{OTHER}\". ");
    applied(&mut session, FIRST_PLANNING_REQUEST, (1, 1), paste(&input));
    let bold = |s| marked(s, json!([{"type":"bold"}]));
    let bold_link = |s| marked(s, json!([{"type":"bold"},link(s)]));
    assert_eq!(
        session.engine.document_json().unwrap(),
        line(json!([
            bold("a See <"),
            bold_link(first),
            bold("> and \""),
            bold_link(OTHER),
            bold("\". b")
        ]))
    );
    assert_eq!(caret(&session), 1 + input.chars().count() as u32);
}

#[test]
fn table_paste_links_each_cell_independently() {
    let cell = |nodes| json!({"type":"tableCell","content":[paragraph(nodes)]});
    let table = |first, second| {
        doc(json!([{"type":"table","content":[
            {"type":"tableRow","content":[cell(first),cell(second)]}
        ]}]))
    };
    let mut session = configured(table(json!([text("a")]), json!([text("b")])));
    applied(
        &mut session,
        FIRST_PLANNING_REQUEST,
        (0, 0),
        paste(&format!("{URL}\t{OTHER}")),
    );
    assert_eq!(
        session.engine.document_json().unwrap(),
        table(json!([linked(URL)]), json!([linked(OTHER)]))
    );
}

#[test]
fn incompatible_link_schemas_and_tight_edit_limits_keep_the_input() {
    for marks in [
        json!([]),
        json!([{"name":"link","htmlTag":"a","attrs":{"href":{},"required":{}}}]),
        json!([{"name":"link","htmlTag":"a","attrs":{"href":{"type":"number"}}}]),
    ] {
        let schema = crate::schema::Schema::from_json(&json!({
            "nodes":[
                {"name":"doc","role":"doc","content":"paragraph+"},
                {"name":"paragraph","role":"textBlock","content":"text*","htmlTag":"p"},
                {"name":"text","role":"text"}
            ],
            "marks": marks,
        }))
        .unwrap();
        let mut config = EditorSessionConfig::local_for_test();
        config.auto_link = true;
        let mut session = DocumentApiFacade::admit(config, schema).unwrap();
        applied(&mut session, FIRST_PLANNING_REQUEST, (0, 0), paste(URL));
        assert_eq!(
            session.engine.document_json().unwrap(),
            line(json!([text(URL)])),
            "{marks}"
        );
    }

    let mut config = EditorSessionConfig::local_for_test();
    config.initialization = EditorInitialization::Local {
        initial_content: InitialContent::Json(line(json!([text(URL)])).to_string()),
    };
    config.auto_link = true;
    config.editing_limits.max_operations_per_transaction = 1;
    let mut session = DocumentApiFacade::admit(config, tiptap_schema()).unwrap();
    let offset = URL.len() as u32;
    applied(
        &mut session,
        FIRST_PLANNING_REQUEST,
        (offset, offset),
        insert(" "),
    );
    assert_eq!(
        session.engine.document_json().unwrap(),
        line(json!([text(&format!("{URL} "))]))
    );
}

#[test]
fn markup_import_does_not_rewrite_links_and_paste_handles_host_fragments() {
    let mut session = configured(doc(json!([empty_paragraph()])));
    applied(
        &mut session,
        FIRST_PLANNING_REQUEST,
        (0, 0),
        mark_command(json!({"type":"insertContentMarkdown","markdown":URL})),
    );
    let before = session.engine.document_json().unwrap();
    assert_eq!(before, line(json!([text(URL)])));
    let offset = caret(&session);
    let fragment = format!("{URL}#notes");
    applied(
        &mut session,
        FIRST_PLANNING_REQUEST + 1,
        (offset, offset),
        paste(&format!(" {fragment}.")),
    );
    assert_eq!(
        session.engine.document_json().unwrap(),
        line(json!([
            text(&format!("{URL} ")),
            linked(&fragment),
            text(".")
        ]))
    );
}
