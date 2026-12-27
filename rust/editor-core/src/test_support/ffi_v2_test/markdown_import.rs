#[test]
fn markdown_import_seeds_commonmark_and_replaces_with_one_undoable_gfm_edit() {
    let id = create_handle(json!({"initialization": {
        "type": "localMarkdown",
        "markdown": "# Notes\n\n~~literal~~\nnext  \nline\n\n- [x] literal"
    }}));
    let initial = document_json_of(&id);
    assert_eq!(state_of(&id)["canUndo"], false);
    assert_eq!(
        initial["content"],
        json!([
            {"type":"heading","attrs":{"level":1},"content":[{"type":"text","text":"Notes"}]},
            {"type":"paragraph","content":[
                {"type":"text","text":"~~literal~~ next"},
                {"type":"hardBreak"},
                {"type":"text","text":"line"}
            ]},
            {"type":"bulletList","content":[{"type":"listItem","content":[
                {"type":"paragraph","content":[{"type":"text","text":"[x] literal"}]}
            ]}]}
        ])
    );

    let replace = json!({
        "version":1, "requestId":"1", "history":"undoableBoundary", "flavor":"gfm",
        "setMarkdown":"- [X] ~~Done~~\n  - [ ] follow up\n- regular\n- [ ] next"
    });
    let commit = ok_json(&v2::editor_v2_replace_document(
        id.clone(),
        replace.to_string(),
    ));
    assert_eq!(commit["changed"], true);
    assert_eq!(
        state_of(&id)["documentRevision"],
        commit["documentRevision"]
    );
    let imported = document_json_of(&id);
    let blocks = &imported["content"];
    assert_eq!(blocks.as_array().unwrap().len(), 3, "{imported}");
    let task = &blocks[0]["content"][0];
    assert_eq!(blocks[0]["type"], "taskList");
    assert_eq!(task["attrs"]["checked"], true);
    assert_eq!(
        task["content"][0]["content"][0],
        json!({"type":"text","text":"Done","marks":[{"type":"strike"}]})
    );
    assert_eq!(task["content"][1]["type"], "taskList");
    assert_eq!(blocks[1]["type"], "bulletList");
    assert_eq!(blocks[2]["type"], "taskList");
    assert_eq!(
        blocks[2]["content"][0]["content"][0]["content"][0]["text"],
        "next"
    );
    ok_json(&v2::editor_v2_undo(id.clone(), history_envelope(2)));
    assert_eq!(document_json_of(&id), initial);
    assert_eq!(state_of(&id)["canUndo"], false);
    ok_json(&v2::editor_v2_redo(id.clone(), history_envelope(3)));
    assert_eq!(document_json_of(&id), imported);

    let mut guarded = json!({
        "version":1, "requestId":"4", "baseDocumentRevision":commit["documentRevision"],
        "history":"resetAndClear", "setMarkdown":""
    });
    let stale = v2::editor_v2_apply_local_api(id.clone(), guarded.to_string());
    assert_eq!(stale.error.unwrap().code, "REVISION_MISMATCH");
    assert_eq!(document_json_of(&id), imported);
    guarded["baseDocumentRevision"] = state_of(&id)["documentRevision"].clone();
    guarded["requestId"] = json!("5");
    ok_json(&v2::editor_v2_apply_local_api(
        id.clone(),
        guarded.to_string(),
    ));
    assert_eq!(
        document_json_of(&id),
        json!({"type":"doc","content":[{"type":"paragraph"}]})
    );
    assert_eq!(state_of(&id)["canUndo"], false);
    destroy_handle(&id);
}

#[test]
fn markdown_import_gfm_uses_the_configured_list_and_table_roles() {
    let config = json!({"initialization":{
        "type":"localMarkdown", "flavor":"gfm",
        "markdown":"- [x] sent\n\n- [ ] review\n\n| Name | State |\n| --- | --- |\n| Café | **open** |"
    }});
    let created = ok_json(&v2::editor_v2_create(config.to_string(), None));
    let id = created["editorId"].as_str().unwrap();
    let html = ok_json(&v2::editor_v2_get_document_html(id.to_owned()));
    let html = html["html"].as_str().unwrap();
    assert!(
        html.contains("[x] sent") && html.contains("[ ] review"),
        "{html}"
    );
    assert!(html.contains("<table>") && html.contains("Café"), "{html}");
    destroy_handle(id);

    let mut schema = tiptap_schema_json();
    let tables = schema_fixture_json("ProseMirror-named table roles");
    schema["nodes"].as_array_mut().unwrap().extend(
        tables["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|node| node.get("tableRole").is_some())
            .cloned(),
    );
    let id = create_handle(json!({"schema":schema, "initialization":config["initialization"]}));
    let doc = document_json_of(&id);
    let blocks = doc["content"].as_array().unwrap();
    assert_eq!(blocks.len(), 2, "{doc}");
    assert_eq!(blocks[0]["type"], "taskList");
    assert_eq!(blocks[0]["content"][0]["attrs"]["checked"], true);
    let exported = ok_json(&v2::editor_v2_get_document_markdown(
        id.clone(),
        Some("gfm".to_string()),
    ));
    let markdown = exported["markdown"].as_str().unwrap();
    assert!(markdown.contains("- [ ] review"), "{markdown}");
    let rows = &blocks[1]["content"];
    assert_eq!(rows[0]["content"][0]["type"], "table_header");
    assert_eq!(rows[1]["content"][0]["type"], "table_cell");
    assert_eq!(
        rows[1]["content"][0]["content"][0]["content"][0]["text"],
        "Café"
    );
    assert_eq!(
        rows[1]["content"][1]["content"][0]["content"][0]["marks"][0]["type"],
        "bold"
    );
    destroy_handle(&id);
}

#[test]
fn markdown_import_keeps_code_whitespace_block_images_and_inline_html() {
    let source = concat!(
        "> **Strong** and <u>underlined</u>\n\n",
        "```rust extra\n\n  if a < b && c > d {}\n```\n\n",
        "before ![A *picture*](https://example.org/a.png \"title\") after\n\n",
        "    *literal*\n",
    );
    let id = create_handle(json!({"initialization":{"type":"localMarkdown","markdown":source}}));
    let doc = document_json_of(&id);
    let blocks = doc["content"].as_array().unwrap();
    assert_eq!(blocks.len(), 6, "{doc}");
    assert_eq!(blocks[0]["type"], "blockquote");
    assert_eq!(
        blocks[0]["content"][0]["content"][2]["marks"][0]["type"],
        "underline"
    );
    assert_eq!(
        blocks[1],
        json!({"type":"codeBlock","attrs":{"language":"rust"},
        "content":[{"type":"text","text":"\n  if a < b && c > d {}\n"}]})
    );
    assert_eq!(blocks[2]["content"][0]["text"], "before ");
    assert_eq!(
        blocks[3],
        json!({"type":"image","attrs":{"src":"https://example.org/a.png","alt":"A picture","title":"title"}})
    );
    assert_eq!(blocks[4]["content"][0]["text"], " after");
    assert_eq!(blocks[5]["content"][0]["text"], "*literal*\n");
    destroy_handle(&id);
}

#[test]
fn markdown_import_rejects_ambiguous_or_oversize_writes_atomically() {
    const LIMIT: usize = 64 * 1024;
    let id = create_handle(json!({
        "limits":{"editing":{"maxDerivedOutputBytes": LIMIT}},
        "initialization":{"type":"localMarkdown","markdown":"**Keep**"}
    }));
    let before = state_of(&id);
    let original = document_json_of(&id);
    for mut payload in [
        json!({"setMarkdown":"# draft","flavor":"unknown"}),
        json!({"setMarkdown":"# draft","flavor":null}),
        json!({"setMarkdown":"# draft","flavor":{"gfm":null}}),
        json!({"setMarkdown":"# draft","setHtml":"<p>other</p>"}),
        json!({"setMarkdown":"# draft","setJson":{}}),
        json!({"setMarkdown":"# draft","setJson":null}),
        json!({"setHtml":"<p>other</p>","flavor":"gfm"}),
        json!({"setMarkdown":false}),
    ] {
        payload["version"] = json!(1);
        payload["requestId"] = json!("42");
        payload["history"] = json!("undoableBoundary");
        let err = err_json(&v2::editor_v2_replace_document(
            id.clone(),
            payload.to_string(),
        ));
        assert_eq!(err.code, "CONFIG_INVALID", "{payload}");
        assert_eq!(err.request_id.as_deref(), Some("42"));
        payload["baseDocumentRevision"] = before["documentRevision"].clone();
        let err = err_json(&v2::editor_v2_apply_local_api(
            id.clone(),
            payload.to_string(),
        ));
        assert_eq!(err.code, "CONFIG_INVALID", "{payload}");
        assert_eq!(err.request_id.as_deref(), Some("42"));
    }
    let repeated = format!(
        "[a]: https://example.org/{}\n\n{}",
        "a".repeat(1024),
        "[a] ".repeat(100)
    );
    let err = v2::editor_v2_replace_document(
        id.clone(),
        json!({
            "version":1, "requestId":"43", "history":"resetAndClear", "setMarkdown":repeated
        })
        .to_string(),
    )
    .error
    .unwrap();
    assert_eq!(err.code, "DOCUMENT_LIMIT_EXCEEDED");
    assert_eq!(err.limit, Some(LIMIT.to_string()));
    assert_eq!(err.request_id.as_deref(), Some("43"));
    assert_eq!(state_of(&id), before);
    assert_eq!(document_json_of(&id), original);
    destroy_handle(&id);
}

#[test]
fn markdown_import_admits_large_seeds_against_decoded_input_bytes() {
    const MAX_BYTES: usize = 80 * 1024;
    let note = "Café";
    let heading = format!("## {note}\n");
    let source = heading.clone() + &" ".repeat(MAX_BYTES - heading.len());
    let mut config = json!({
        "limits":{"resource":{"maxInputBytes": MAX_BYTES}},
        "initialization":{"type":"localMarkdown", "markdown":source,"flavor":"gfm","selection":"end"}
    });
    let id = create_handle(config.clone());
    let text = ok_json(&v2::editor_v2_get_document_text(id.clone(), None));
    assert_eq!(text["text"], note);
    destroy_handle(&id);
    config["initialization"]["markdown"] = json!(source + "!");
    let err = err_json(&v2::editor_v2_create(config.to_string(), None));
    assert_eq!(err.code, "INPUT_LIMIT_EXCEEDED");
    assert_eq!(err.actual, Some((MAX_BYTES + 1).to_string()));
}

#[test]
fn markdown_insertion_filters_text_after_parsing_and_respects_the_image_policy() {
    let id = create_handle(json!({
        "initialization": {"type":"localEmpty"},
        "policy":{"inputFilter":"^[0-9]$", "allowBase64Images":true}
    }));
    let src = "data:image/png;base64,iVBORw0KGgo=";
    apply_command_transaction(
        &id,
        1,
        json!({
            "type":"insertContentMarkdown",
            "markdown":format!("**abc123**\n\n![icon]({src})")
        }),
    );
    let doc = document_json_of(&id);
    assert_eq!(
        doc["content"][0]["content"][0],
        json!({"type":"text","text":"123","marks":[{"type":"bold"}]}),
        "{doc}"
    );
    assert_eq!(doc["content"][1]["type"], "image", "{doc}");
    assert_eq!(doc["content"][1]["attrs"]["src"], src);
    destroy_handle(&id);
}

#[test]
fn markdown_import_at_selection_replaces_only_the_range_and_undo_restores_it() {
    let id = create_handle(json!({"initialization":{"type":"localHtml","html":"<p>abCDxy</p>"}}));
    let original = document_json_of(&id);
    select_doc_range(&id, 1, 3, 5);
    apply_command_transaction(
        &id,
        2,
        json!({
            "type":"insertContentMarkdown", "markdown":"~~gone~~", "flavor":"gfm"
        }),
    );
    let html = ok_json(&v2::editor_v2_get_document_html(id.clone()));
    assert_eq!(html["html"], "<p>ab<s>gone</s>xy</p>");
    ok_json(&v2::editor_v2_undo(id.clone(), history_envelope(3)));
    assert_eq!(document_json_of(&id), original);
    select_doc_range(&id, 4, 3, 5);
    apply_command_transaction(
        &id,
        5,
        json!({"type":"insertContentMarkdown","markdown":"**one**\n\n# Middle\n\n_two_"}),
    );
    let html = ok_json(&v2::editor_v2_get_document_html(id.clone()));
    assert_eq!(
        html["html"],
        "<p>ab<strong>one</strong></p><h1>Middle</h1><p><em>two</em>xy</p>"
    );
    destroy_handle(&id);
}
