package com.apollohg.editor

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
internal class EditorInstrumentationTest : EditorInputConnectionTestFixture() {
    @Test
    fun `test callbacks can intercept native editing only in instrumented builds`() {
        val harness = realExternalCompositionHarness("bravo")
        try {
            val editor = harness.editText
            val edits = mutableListOf<Pair<String, Int>>()
            editor.onInsertTextInRustForTesting = { text, position -> edits.add(text to position) }
            editor.insertTextInRust("Alpha ", 0)
            if (BuildConfig.PREPARED_PROSE_INSTRUMENTATION) {
                assertEquals(listOf("Alpha " to 0), edits)
                assertEquals("bravo", editor.text.toString())
            } else {
                assertEquals(emptyList<Pair<String, Int>>(), edits)
                assertEquals("Alpha bravo", editor.text.toString())
            }
        } finally {
            harness.adapter.destroy()
        }
    }

    @Test
    fun `release updates ignore test failures and recording unless explicitly enabled`() {
        val harness = realExternalCompositionHarness("Bravo")
        try {
            val editor = harness.editText
            val update = requireNotNull(harness.adapter.setContentHtml("<p>Alpha</p>"))
            editor.captureApplyUpdateTraceForTesting = true
            editor.throwOnNextApplyUpdateForTesting = IllegalStateException("injected failure")
            if (BuildConfig.PREPARED_PROSE_INSTRUMENTATION) {
                assertThrows(IllegalStateException::class.java) {
                    editor.applyUpdateJSON(update, notifyListener = false)
                }
            }
            editor.applyUpdateJSON(update, notifyListener = false)
            assertEquals("Alpha", editor.text.toString())
            if (BuildConfig.PREPARED_PROSE_INSTRUMENTATION) {
                assertNotNull(editor.lastApplyUpdateTrace())
            } else {
                assertNull(editor.lastApplyUpdateTrace())
            }
        } finally {
            harness.adapter.destroy()
        }
    }
}
