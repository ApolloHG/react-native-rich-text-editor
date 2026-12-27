package com.apollohg.editor

import android.view.inputmethod.EditorInfo
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
internal class EditorInputConnectionBehaviorTest : EditorInputConnectionTestFixture() {
    private companion object {
        const val BLOCK_BACKSPACE =
            """{"kind":"command","command":"deleteBackward","action":{"type":"block"}}"""
        const val PARENTHESES = """{"kind":"pair","open":"(","close":")"}"""
    }

    private fun withRule(rule: String, block: (RealExternalCompositionHarness) -> Unit) {
        val config =
            """{"initialization":{"type":"localEmpty"},"policy":{"behaviorRules":[$rule]}}"""
        val harness = realExternalCompositionHarness("abc", config)
        try {
            harness.editText.setSelection(2)
            harness.adapter.syncSelection(2, 2)
            block(harness)
        } finally {
            harness.adapter.destroy()
        }
    }

    @Test
    fun `blocked soft backspace restores optimistic deletion and the original caret`() {
        withRule(BLOCK_BACKSPACE) { (_, adapter, editText) ->
            val input = requireNotNull(editText.onCreateInputConnection(EditorInfo()))
            val revision = adapter.baseDocumentRevision
            assertTrue(input.deleteSurroundingText(1, 0))
            assertEquals("abc", editText.text.toString())
            assertEquals("abc", editText.lastAuthorizedText)
            assertEquals(2, editText.selectionStart)
            assertEquals(2, editText.selectionEnd)
            assertEquals(revision, adapter.baseDocumentRevision)
            assertNull(adapter.pendingInputRuleCaret)
            assertFalse(editText.hasDeferredRustUpdateApplicationForTesting())
        }
    }

    @Test
    fun `a pair overrides the IME cursor once without arming shortcut reversal`() {
        withRule(PARENTHESES) { (_, adapter, editText) ->
            val input = requireNotNull(editText.onCreateInputConnection(EditorInfo()))
            assertTrue(input.commitText("(", 0))
            assertEquals("ab()c", editText.text.toString())
            assertEquals(3, editText.selectionStart)
            assertEquals(3, editText.selectionEnd)
            assertNull(adapter.pendingInputRuleCaret)
            assertFalse(editText.hasDeferredRustUpdateApplicationForTesting())

            val next = editText.activeInputConnection
                ?: requireNotNull(editText.onCreateInputConnection(EditorInfo()))
            assertTrue(next.commitText("x", 0))
            assertEquals("ab(x)c", editText.text.toString())
            assertEquals(3, editText.selectionEnd)
            assertEquals("<p>ab(x)c</p>", adapter.documentHtml())
        }
    }

    @Test
    fun `soft backspace between delimiters replaces the optimistic single delete with both`() {
        withRule(PARENTHESES) { (_, adapter, editText) ->
            val input = requireNotNull(editText.onCreateInputConnection(EditorInfo()))
            assertTrue(input.commitText("(", 1))
            val next = editText.activeInputConnection
                ?: requireNotNull(editText.onCreateInputConnection(EditorInfo()))
            assertTrue(next.deleteSurroundingText(1, 0))
            assertEquals("abc", editText.text.toString())
            assertEquals("<p>abc</p>", adapter.documentHtml())
            assertEquals(2, editText.selectionStart)
            assertEquals(2, editText.selectionEnd)
        }
    }
}
