fn native_frame(id: &str, owner: &str) -> (Value, String) {
    let result = crate::ffi_v2::native_frame::editor_v2_render_native_frame(
        id.into(),
        Some(owner.into()),
        None,
        None,
    );
    assert!(result.error.is_none(), "native frame: {:?}", result.error);
    let frame = result.frame.expect("native frame");
    (
        serde_json::from_str(&frame.snapshot_json).expect("native snapshot"),
        frame
            .position_epoch
            .expect("an owned native frame publishes its position epoch"),
    )
}

#[derive(Debug)]
enum NativeHistoryStep {
    Insert(u32, &'static str),
    Delete(u32, u32),
    Split(u32),
    Undo,
    Redo,
}

fn assert_native_history(initial: &str, steps: &[(NativeHistoryStep, &str)]) {
    use NativeHistoryStep::*;
    let id = create_handle(json!({
        "initialization": { "type": "localHtml", "html": initial }
    }));
    for (request_id, (step, expected)) in (1..).zip(steps) {
        let apply = |intent| native_intent_outcome(&id, request_id, intent);
        let outcome = match step {
            Insert(at, text) => apply(json!({
                "type": INSERT_TEXT_INTENT, "anchor": at, "head": at, "text": text
            })),
            Delete(from, to) => apply(json!({
                "type": DELETE_RANGE_COMMAND, "anchor": from, "head": to
            })),
            Split(at) => apply(json!({"type": "splitBlock", "anchor": at, "head": at})),
            Undo => ok_json(&v2::editor_v2_undo(
                id.clone(),
                history_envelope(request_id),
            )),
            Redo => ok_json(&v2::editor_v2_redo(
                id.clone(),
                history_envelope(request_id),
            )),
        };
        assert_eq!(
            outcome["changed"], true,
            "step {request_id} {step:?}: {outcome:?}"
        );
        let document = ok_json(&v2::editor_v2_get_document_html(id.clone()));
        assert_eq!(document["html"], *expected, "step {request_id} {step:?}");
    }
    destroy_handle(&id);
}

#[test]
fn native_undo_redo_preserves_adjacent_text_across_a_paragraph_split() {
    use NativeHistoryStep::*;
    const ORIGINAL: &str = "<p>a</p>";
    const INSERTED: &str = "<p>xa</p>";
    const DELETED: &str = "<p>x</p>";
    const SPLIT: &str = "<p></p><p>x</p>";
    assert_native_history(
        ORIGINAL,
        &[
            (Insert(0, "x"), INSERTED),
            (Delete(1, 2), DELETED),
            (Split(0), SPLIT),
            (Undo, DELETED),
            (Undo, INSERTED),
            (Undo, ORIGINAL),
            (Redo, INSERTED),
            (Redo, DELETED),
            (Redo, SPLIT),
        ],
    );
}

#[test]
fn native_undo_redo_keeps_the_order_of_text_restored_in_pieces() {
    use NativeHistoryStep::*;
    const ORIGINAL: &str = "<p>abcd</p>";
    const SPLIT: &str = "<p>a</p><p>bcd</p>";
    const INSERTED: &str = "<p>a</p><p>bcd💫üst</p>";
    const SPLIT_INSERTION: &str = "<p>a</p><p>bcd💫ü</p><p>st</p>";
    const DELETED: &str = "<p>a</p><p>b</p><p>st</p>";
    assert_native_history(
        ORIGINAL,
        &[
            (Split(1), SPLIT),
            (Insert(5, "💫üst"), INSERTED),
            (Split(7), SPLIT_INSERTION),
            (Delete(3, 7), DELETED),
            (Undo, SPLIT_INSERTION),
            (Undo, INSERTED),
            (Undo, SPLIT),
            (Undo, ORIGINAL),
            (Redo, SPLIT),
            (Redo, INSERTED),
            (Redo, SPLIT_INSERTION),
            (Redo, DELETED),
        ],
    );
}

#[test]
fn native_undo_reinserts_between_neighbours_recreated_after_undo() {
    use NativeHistoryStep::*;
    const ORIGINAL: &str = "<p>abc</p>";
    const OUTER_LETTERS: &str = "<p>ac</p>";
    const EMPTY: &str = "<p></p>";
    assert_native_history(
        ORIGINAL,
        &[
            (Delete(1, 2), OUTER_LETTERS),
            (Split(0), "<p></p><p>ac</p>"),
            (Undo, OUTER_LETTERS),
            (Delete(0, 2), EMPTY),
            (Undo, OUTER_LETTERS),
            (Undo, ORIGINAL),
            (Redo, OUTER_LETTERS),
            (Redo, EMPTY),
        ],
    );
}

#[test]
fn native_intent_ffi_is_strict_owner_scoped_and_idempotent() {
    let id = create_handle(json!({
        "initialization": {
            "type": "localJson",
            "json": serde_json::from_str::<Value>(JSON_SEED).unwrap(),
        },
    }));
    assert_eq!(state_of(&id)["documentOrigin"], "import");
    let (render, epoch) = native_frame(&id, "4");
    let request = json!({
        "version": 1,
        "requestId": "1",
        "ownerId": "4",
        "positionEpoch": epoch,
        "intent": {
            "type": "insertText",
            "anchor": 2,
            "head": 2,
            "text": "X",
        },
    });

    let first = v2::editor_v2_apply_native_intent(id.clone(), request.to_string());
    let first_value = first.value.clone().expect("first intent succeeds");
    let duplicate = v2::editor_v2_apply_native_intent(id.clone(), request.to_string());
    assert_eq!(duplicate.value.as_deref(), Some(first_value.as_str()));
    assert_eq!(
        document_json_of(&id)["content"][0]["content"][0]["text"],
        "ffXi seed"
    );
    assert_eq!(state_of(&id)["documentOrigin"], "nativeView");
    let (incremental_render, _) = native_frame(&id, "4");
    assert_eq!(incremental_render["renderBlocks"], Value::Null);
    assert!(incremental_render["renderPatch"].is_object());
    assert_eq!(
        incremental_render["renderPatch"]["baseDocumentVersion"],
        render["documentVersion"]
    );

    let mut unknown = request.clone();
    unknown["requestId"] = json!("2");
    unknown["intent"]["unexpected"] = json!(true);
    assert_error(
        &err_json(&v2::editor_v2_apply_native_intent(
            id.clone(),
            unknown.to_string(),
        )),
        "boundary",
        "CONFIG_INVALID",
        Some("2"),
    );

    let mut foreign = request.clone();
    foreign["requestId"] = json!("2");
    foreign["ownerId"] = json!("5");
    assert_eq!(
        err_json(&v2::editor_v2_apply_native_intent(
            id.clone(),
            foreign.to_string(),
        ))
        .code,
        "POSITION_EPOCH_INVALID",
    );

    ok_unit(&v2::editor_v2_release_native_binding(
        id.clone(),
        "4".into(),
    ));
    let (recovered_render, _) = native_frame(&id, "4");
    assert!(recovered_render["renderBlocks"].is_array());
    assert_eq!(recovered_render["renderPatch"], Value::Null);
    assert_eq!(
        err_json(&v2::editor_v2_apply_native_intent(
            id.clone(),
            request.to_string()
        ))
        .code,
        "POSITION_EPOCH_INVALID",
    );
    destroy_handle(&id);
}

#[test]
fn external_full_render_pin_preserves_the_native_patch_base() {
    let document = |first: &str, third: &str| {
        json!({
            "type": "doc",
            "content": [
                {"type": "paragraph", "content": [{"type": "text", "text": first}]},
                {"type": "paragraph", "content": [{"type": "text", "text": "two"}]},
                {"type": "paragraph", "content": [{"type": "text", "text": third}]},
            ],
        })
    };
    let id = create_handle(json!({
        "initialization": {"type": "localJson", "json": document("one", "three")},
    }));
    let (initial, _) = native_frame(&id, "41");
    assert_eq!(initial["renderBlocks"].as_array().unwrap().len(), 3);

    ok_json(&v2::editor_v2_replace_document(
        id.clone(),
        json!({
            "version": 1,
            "requestId": "1",
            "setJson": document("ONE", "three"),
            "history": "resetAndClear",
        })
        .to_string(),
    ));
    let external = ok_json(&v2_render::editor_v2_render_update(id.clone(), None, None));
    let external_revision = external["documentVersion"].as_str().unwrap();
    ok_json(&v2::editor_v2_pin_position_epoch(
        id.clone(),
        "41".into(),
        external_revision.into(),
    ));

    ok_json(&v2::editor_v2_replace_document(
        id.clone(),
        json!({
            "version": 1,
            "requestId": "2",
            "setJson": document("ONE", "THREE"),
            "history": "resetAndClear",
        })
        .to_string(),
    ));
    let (incremental, _) = native_frame(&id, "41");
    assert_eq!(incremental["renderBlocks"], Value::Null);
    assert_eq!(
        incremental["renderPatch"]["baseDocumentVersion"],
        initial["documentVersion"]
    );
    assert_eq!(incremental["renderPatch"]["startIndex"], 0);
    assert_eq!(incremental["renderPatch"]["deleteCount"], 3);
    assert_eq!(
        incremental["renderPatch"]["renderBlocks"]
            .as_array()
            .unwrap()
            .len(),
        3
    );
    destroy_handle(&id);
}

#[test]
fn native_intent_ffi_expires_results_outside_the_replay_window() {
    let id = create_handle(json!({ "initialization": { "type": "localEmpty" } }));
    let (_, epoch) = native_frame(&id, "7");
    for request_id in 1..=257_u64 {
        let result = v2::editor_v2_apply_native_intent(
            id.clone(),
            json!({
                "version": 1,
                "requestId": request_id.to_string(),
                "ownerId": "7",
                "positionEpoch": epoch,
                "intent": { "type": "setSelection", "anchor": 0, "head": 0 },
            })
            .to_string(),
        );
        assert!(
            result.error.is_none(),
            "request {request_id}: {:?}",
            result.error
        );
    }
    let expired = err_json(&v2::editor_v2_apply_native_intent(
        id.clone(),
        json!({
            "version": 1,
            "requestId": "1",
            "ownerId": "7",
            "positionEpoch": epoch,
            "intent": { "type": "setSelection", "anchor": 0, "head": 0 },
        })
        .to_string(),
    ));
    assert_error(&expired, "boundary", "EXPIRED_NATIVE_REQUEST", Some("1"));
    destroy_handle(&id);
}

#[test]
fn v2_u64_wire_fields_are_canonical_decimal_strings_and_inputs_reject_numeric_compatibility() {
    let id = create_handle(json!({ "initialization": { "type": "localEmpty" } }));

    let state = state_of(&id);
    assert_eq!(state["documentRevision"], json!("0"));
    assert_eq!(state["stateRevision"], json!("0"));

    let room_id = create_handle(room_config(None));
    let directive = ok_json(&v2_collab::editor_v2_collaboration_drive(
        room_id.clone(),
        "0".into(),
    ));
    assert_eq!(directive["generationToOpen"], json!("1"));
    destroy_handle(&room_id);

    let maximum = u64::MAX.to_string();
    let error = err_json(&v2::editor_v2_apply_input(
        id.clone(),
        format!(r#"{{"version":1,"requestId":"{maximum}","baseDocumentRevision":"0","text":""}}"#),
    ));
    assert_error(&error, "boundary", "CONFIG_INVALID", Some(&maximum));

    for rejected in ["+1", "01", " 1", "1 ", "1e3"] {
        let error = err_json(&v2::editor_v2_apply_input(
            id.clone(),
            format!(
                r#"{{"version":1,"requestId":"{rejected}","baseDocumentRevision":"0","text":"x"}}"#
            ),
        ));
        assert_error(&error, "boundary", "CONFIG_INVALID", None);
    }

    destroy_handle(&id);
}

#[test]
fn ffi_lease_ids_and_deadlines_are_canonical_decimal_strings() {
    let snapshot = snapshot_source();
    let id = create_handle_with_state(
        room_config(Some(&snapshot)),
        Some(snapshot.encoded_state.clone()),
    );

    let initial = ok_json(&v2_collab::editor_v2_collaboration_drive(
        id.clone(),
        "0".into(),
    ));
    assert_frozen_directive(&initial);
    assert_eq!(initial["transportState"], "Connecting", "{initial:?}");
    assert_eq!(initial["generationToOpen"], "1", "{initial:?}");
    assert_eq!(initial["nextDeadlineMillis"], Value::Null, "{initial:?}");
    assert_eq!(initial["remoteCommitApplied"], false, "{initial:?}");
    assert_eq!(initial["peersChanged"], false, "{initial:?}");
    assert_eq!(initial["renewedLocal"], false, "{initial:?}");
    assert_eq!(initial["expiredPeers"], json!([]), "{initial:?}");

    let opened = ok_json(&v2_collab::editor_v2_collaboration_socket_open(
        id.clone(),
        "1".into(),
        "0".into(),
    ));
    assert_frozen_directive(&opened);
    assert_eq!(opened["transportState"], "Handshaking", "{opened:?}");
    assert_eq!(opened["generationToOpen"], Value::Null, "{opened:?}");

    let lease = ok_lease(&v2_collab::editor_v2_collaboration_lease_outbound(
        id.clone(),
        "1".into(),
    ));
    assert_eq!(lease.lease_id, "1");
    assert!(
        !lease.frame.is_empty(),
        "Sync Step 1 crosses the FFI as bytes"
    );
    ok_json(&v2_collab::editor_v2_collaboration_ack_outbound(
        id.clone(),
        "1".into(),
        lease.lease_id.clone(),
    ));
    assert_empty_lease_v2(&id, "1");

    let malformed_lease = err_json(&v2_collab::editor_v2_collaboration_ack_outbound(
        id.clone(),
        "1".into(),
        "01".into(),
    ));
    assert_error(&malformed_lease, "boundary", "CONFIG_INVALID", None);
    let malformed_generation = err_lease(&v2_collab::editor_v2_collaboration_lease_outbound(
        id.clone(),
        "01".into(),
    ));
    assert_error(&malformed_generation, "boundary", "CONFIG_INVALID", None);

    let closed = ok_json(&v2_collab::editor_v2_collaboration_socket_close(
        id.clone(),
        "1".into(),
        None,
        None,
        "0".into(),
    ));
    assert_frozen_directive(&closed);
    assert_eq!(closed["transportState"], "Disconnected", "{closed:?}");
    assert_eq!(closed["generationToOpen"], Value::Null, "{closed:?}");
    assert_eq!(closed["nextDeadlineMillis"], "500", "{closed:?}");
    destroy_handle(&id);
}
