package com.apollohg.editor
import android.app.Activity
import android.os.Looper
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.ExtractedTextRequest
import android.view.inputmethod.InputConnection
import android.view.inputmethod.InputMethodManager
import com.apollohg.editor.EditorInputReportingTest.RecordingInputMethodManager
import com.apollohg.editor.tables.TableCollaborationRelay
import com.apollohg.editor.tables.TableRoomSeed
import java.time.Duration
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadow.api.Shadow

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], shadows = [RecordingInputMethodManager::class])
internal class NativeEditorExpoViewControlledUpdateRemoteRefreshTest :
    NativeEditorExpoViewControlledUpdateTestFixture() {
    private fun EditorEditText.imeRecorder(): RecordingInputMethodManager =
        Shadow.extract(context.getSystemService(InputMethodManager::class.java))

    @Test
    fun `typing in a list keeps the IME connected as a peer edits the preceding paragraph`() {
        val room = TableRoomSeed(
            """{"initialization":{"type":"localHtml","html":"","snapshotScope":{
                "documentId":"typing","lineageId":"native-editor|typing"}}}""",
            """{"type":"doc","content":[
                {"type":"paragraph","content":[{"type":"text","text":"Peer"}]},
                {"type":"bullet_list","content":[{"type":"list_item","content":[
                    {"type":"paragraph","content":[{"type":"text","text":"One"}]}
                ]}]}
            ]}"""
        )
        val activity = Robolectric.buildActivity(Activity::class.java).setup().get()
        val expo = testExpoContext(activity)
        val view = NativeEditorExpoView(expo.context, expo.appContext)
        val adapter = room.makeAdapter()
        val peer = room.makeAdapter()
        val token = EditorV2Registry.register(adapter)
        try {
            val relay = TableCollaborationRelay(listOf(adapter.editorId, peer.editorId))
            relay.exchangeUntilIdle()
            bindFocusedViewForTypingTest(activity, view, token, mutableListOf())
            val editor = view.richTextView.editorEditText
            editor.setSelection(editor.length())
            val input = requireNotNull(editor.onCreateInputConnection(EditorInfo()))
            val recorder = editor.imeRecorder()
            val main = shadowOf(Looper.getMainLooper())
            main.idle()
            val typed = " the team will check this now"
            val remoteKey = "x"
            for ((index, key) in typed.withIndex()) {
                assertTrue("commit key $index", input.commitText(key.toString(), 1))
                main.idle()
                assertTrue(
                    "peer did not receive key $index",
                    peer.editorId in relay.exchangeUntilIdle()
                )
                requireNotNull(peer.refreshFromRustState(null))
                requireNotNull(peer.insertText(remoteKey, 0))
                assertTrue(
                    "missing peer edit after key $index",
                    adapter.editorId in relay.exchangeUntilIdle()
                )

                editor.clearImeTraceForTesting()
                recorder.selections.clear()
                NativeEditorViewRegistry.rebaseAfterRemoteCommit(adapter.editorId)
                main.idle()

                val expected = remoteKey.repeat(index + 1) + "Peer\nOne" + typed.take(index + 1)
                val trace = editor.imeTraceSnapshotForTesting()
                assertFalse(
                    "key $index restarted the IME: $trace",
                    trace.any { it.startsWith("restartInput:") }
                )
                assertSame("connection after key $index", input, editor.activeInputConnection)
                val surrounding = requireNotNull(input.getSurroundingText(editor.length(), 0, 0))
                assertEquals("text after key $index", expected, surrounding.text.toString())
                val caret = expected.length
                assertEquals(
                    "IME caret after key $index",
                    listOf(listOf(caret, caret, -1, -1)),
                    recorder.selections
                )
            }
            assertEquals(requireNotNull(adapter.documentHtml()), peer.documentHtml())
        } finally {
            view.handleDetachedFromWindowForTesting()
            NativeEditorViewRegistry.unregister(token, view)
            EditorV2Registry.remove(adapter.editorId)
            adapter.destroy()
            peer.destroy()
            activity.finish()
        }
    }

    @Test
    fun `prop update generated by adapter refresh renders remote replace without typing`() {
        val expoContext = testExpoContext(RuntimeEnvironment.getApplication())
        val view = NativeEditorExpoView(expoContext.context, expoContext.appContext)
        val backend = FakeEditorV2Backend()
        val adapter = attachAdapterForViewTest(backend)
        val viewToken = EditorV2Registry.register(adapter)
        val editText = view.richTextView.editorEditText
        try {
            view.onAddonEventForTesting = {}
            view.onEditorUpdateForTesting = {}
            view.onEditorReadyForTesting = {}
            view.onSelectionChangeForTesting = {}
            view.setAttachedToNativeWindowForTesting(true)
            view.setEditorId(viewToken)

            val session = backend.sessions.getValue(adapter.editorId)
            session.text = StringBuilder("Remote replace sync")
            session.revision += 1u
            val update = requireNotNull(adapter.refreshFromRustState(null))
            assertTrue(JSONObject(update).has("selection"))
            assertTrue(JSONObject(update).has("scalarLength"))

            view.setPendingEditorUpdateJson(update)
            view.setPendingEditorUpdateEditorId(viewToken)
            view.setPendingEditorUpdateRevision(1)
            view.applyPendingEditorUpdateIfNeeded()

            assertEquals("Remote replace sync", editText.text?.toString())
        } finally {
            EditorV2Registry.remove(adapter.editorId)
            NativeEditorViewRegistry.unregister(viewToken, view)
        }
    }

    @Test
    fun `a remote commit rebases the view so the next keystroke is not refused`() {
        val activity = Robolectric.buildActivity(Activity::class.java).setup().get()
        val expoContext = testExpoContext(activity, activity)
        val view = NativeEditorExpoView(expoContext.context, expoContext.appContext)
        val backend = FakeEditorV2Backend()
        val adapter = attachAdapterForViewTest(backend)
        val viewToken = EditorV2Registry.register(adapter)
        val payloads = mutableListOf<Map<String, Any>>()
        try {
            bindFocusedViewForTypingTest(activity, view, viewToken, payloads)
            val editText = view.richTextView.editorEditText
            val input = requireNotNull(editText.onCreateInputConnection(EditorInfo()))
            assertTrue(input.commitText("a", 1))
            shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(200))
            input.getExtractedText(
                ExtractedTextRequest(),
                InputConnection.GET_EXTRACTED_TEXT_MONITOR
            )
            val recorder = editText.imeRecorder()
            recorder.extracted.clear()

            val session = backend.sessions.getValue(adapter.editorId)
            session.text.append("R")
            session.revision += 1uL
            NativeEditorViewRegistry.rebaseAfterRemoteCommit(adapter.editorId)
            shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(200))

            assertEquals(
                "the remote commit is visible without a JS round trip",
                "aR",
                editText.text.toString()
            )

            assertEquals(
                "a full render must only publish the final caret between a and R",
                listOf(1 to 1),
                recorder.extracted.map { (_, text) -> text.selectionStart to text.selectionEnd }
            )
            backend.calls.clear()
            assertTrue(input.commitText("b", 1))
            assertEquals(
                "the rebase means the keystroke is admitted first time",
                1L,
                backend.calls.count { it == "applyNativeIntent" }.toLong()
            )
            assertEquals("abR", editText.text.toString())
        } finally {
            EditorV2Registry.remove(adapter.editorId)
            NativeEditorViewRegistry.unregister(viewToken, view)
        }
    }

    @Test
    fun `only the current native owner consumes a remote commit refresh`() {
        val firstExpoContext = testExpoContext(RuntimeEnvironment.getApplication())
        val secondExpoContext = testExpoContext(RuntimeEnvironment.getApplication())
        val firstView = NativeEditorExpoView(firstExpoContext.context, firstExpoContext.appContext)
        val secondView =
            NativeEditorExpoView(secondExpoContext.context, secondExpoContext.appContext)
        val backend = FakeEditorV2Backend()
        val adapter = attachAdapterForViewTest(backend)
        val viewToken = EditorV2Registry.register(adapter)
        try {
            listOf(firstView, secondView).forEach { view ->
                view.onEditorUpdateForTesting = {}
                view.onAddonEventForTesting = {}
                view.onEditorReadyForTesting = {}
                view.onSelectionChangeForTesting = {}
                view.setAttachedToNativeWindowForTesting(true)
                view.setEditorId(viewToken)
            }
            val session = backend.sessions.getValue(adapter.editorId)
            session.text.append("Remote")
            session.revision += 1uL
            backend.calls.clear()

            NativeEditorViewRegistry.rebaseAfterRemoteCommit(adapter.editorId)
            shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(200))

            assertEquals("", firstView.richTextView.editorEditText.text.toString())
            assertEquals("Remote", secondView.richTextView.editorEditText.text.toString())
            assertEquals(1, backend.calls.count { it == "renderNativeFrame" })
        } finally {
            EditorV2Registry.remove(adapter.editorId)
            NativeEditorViewRegistry.unregister(viewToken, firstView)
            NativeEditorViewRegistry.unregister(viewToken, secondView)
        }
    }

    @Test
    fun `controlled push at an already rendered revision keeps newer typed text`() {
        val activity = Robolectric.buildActivity(Activity::class.java).setup().get()
        val expoContext = testExpoContext(activity, activity)
        val view = NativeEditorExpoView(expoContext.context, expoContext.appContext)
        val backend = FakeEditorV2Backend()
        val adapter = attachAdapterForViewTest(backend)
        val viewToken = EditorV2Registry.register(adapter)
        val payloads = mutableListOf<Map<String, Any>>()
        try {
            bindFocusedViewForTypingTest(activity, view, viewToken, payloads)
            val editText = view.richTextView.editorEditText

            assertTrue(commitBoundText(view, "a"))
            shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(200))
            val deliveredRevision = payloads.last()["documentRevision"] as String

            assertTrue(commitBoundText(view, "b"))
            assertEquals("ab", editText.text.toString())

            view.setPendingEditorUpdateJson(atomicRenderUpdateJson("a", deliveredRevision))
            view.setPendingEditorUpdateEditorId(viewToken)
            view.setPendingEditorUpdateRevision(1)
            view.applyPendingEditorUpdateIfNeeded()
            shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(200))

            assertEquals(
                "a superseded push must not rewind the typed character",
                "ab",
                editText.text.toString()
            )
            assertTrue(
                view.imeTraceSnapshotForTypingTest().any {
                    it.startsWith("pendingEditorUpdateSuperseded")
                }
            )
        } finally {
            EditorV2Registry.remove(adapter.editorId)
            NativeEditorViewRegistry.unregister(viewToken, view)
        }
    }

    @Test
    fun `controlled push at equal rendered revision is not superseded`() {
        val activity = Robolectric.buildActivity(Activity::class.java).setup().get()
        val expoContext = testExpoContext(activity, activity)
        val view = NativeEditorExpoView(expoContext.context, expoContext.appContext)
        val backend = FakeEditorV2Backend()
        val adapter = attachAdapterForViewTest(backend)
        val viewToken = EditorV2Registry.register(adapter)
        val payloads = mutableListOf<Map<String, Any>>()
        try {
            bindFocusedViewForTypingTest(activity, view, viewToken, payloads)
            assertTrue(commitBoundText(view, "a"))
            shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(200))
            val revision = payloads.last()["documentRevision"] as String

            view.setPendingEditorUpdateJson(atomicRenderUpdateJson("a", revision))
            view.setPendingEditorUpdateEditorId(viewToken)
            view.setPendingEditorUpdateRevision(3)
            view.applyPendingEditorUpdateIfNeeded()

            assertFalse(
                view.imeTraceSnapshotForTypingTest().any {
                    it.startsWith("pendingEditorUpdateSuperseded")
                }
            )
            assertEquals(0, view.pendingEditorUpdateRevisionForTesting())
        } finally {
            EditorV2Registry.remove(adapter.editorId)
            NativeEditorViewRegistry.unregister(viewToken, view)
        }
    }
}
