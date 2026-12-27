package com.apollohg.editor

import android.app.Activity
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Rect
import android.os.Bundle
import android.view.inputmethod.EditorInfo
import android.widget.FrameLayout
import androidx.core.view.accessibility.AccessibilityNodeInfoCompat
import com.apollohg.editor.viewer.PreparedProseAccessibilityNode
import com.apollohg.editor.viewer.PreparedProseDrawingView
import com.apollohg.editor.viewer.PreparedProseInteraction
import com.apollohg.editor.viewer.PreparedProseLayout
import com.apollohg.editor.viewer.ProseLayoutKey

class AndroidApi24SmokeActivity : Activity() {
    private lateinit var editor: EditorEditText
    private lateinit var viewer: PreparedProseDrawingView
    private var viewerActivations = 0

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        editor = EditorEditText(this)
        viewer = PreparedProseDrawingView(this).apply {
            onInteractionActivated = {
                viewerActivations += 1
                true
            }
            install(preparedLayout())
        }
        setContentView(
            FrameLayout(this).apply {
                addView(editor, FrameLayout.LayoutParams(320, 96))
                addView(
                    viewer,
                    FrameLayout.LayoutParams(200, 48).apply {
                        leftMargin = 12
                        topMargin = 108
                    }
                )
            }
        )
    }

    fun runApi24SmokeAssertions() {
        checkEditorInput()
        check(EditorCoreJni.isBound) { "The installed editor core did not load on API 24" }
        val (adapter, token) = createPairedV2TestEditor()
        try {
            editor.bindEditor(token)
            checkEditorInput(adapter)
        } finally {
            editor.unbindEditor()
            releasePairedV2TestEditor(token)
        }
        checkToolbarGlyphs()
        runViewerAccessibilityAssertions()
    }

    private fun checkEditorInput(adapter: EditorV2Adapter? = null) {
        check(editor.requestFocus())
        val emptyDocument = adapter?.let { requireNotNull(it.documentJson()) }
        val emptyRender = editor.text.toString()
        check(editor.isRenderedContentEmpty())
        val inputConnection = requireNotNull(editor.onCreateInputConnection(EditorInfo()))
        val text = "é"
        check(inputConnection.commitText(text, 1))
        check(editor.text?.toString() == text)
        if (adapter != null) {
            check(requireNotNull(adapter.documentHtml()).contains(text)) {
                "The IME commit did not reach the native document"
            }
        }
        check(
            requireNotNull(editor.onCreateInputConnection(EditorInfo())).deleteSurroundingText(1, 0)
        )
        check(editor.isRenderedContentEmpty() && editor.text.toString() == emptyRender) {
            "delete retained '${editor.text}' at " +
                "${editor.selectionStart}..${editor.selectionEnd}: " +
                editor.imeTraceSnapshotForTesting().joinToString("\n")
        }
        check(adapter?.documentJson() == emptyDocument)
        editor.draw(Canvas(Bitmap.createBitmap(320, 96, Bitmap.Config.ARGB_8888)))
    }

    private fun checkToolbarGlyphs() {
        val paint = Paint().apply {
            typeface = requireNotNull(MaterialIconRegistry.typeface(this@AndroidApi24SmokeActivity))
        }
        ToolbarDefaultIconId.entries.forEach { icon ->
            val name = requireNotNull(NativeToolbarIcon.defaultMaterialIconName(icon))
            val glyph = requireNotNull(MaterialIconRegistry.glyphForName(this, name))
            check(paint.hasGlyph(glyph)) { "No glyph in installed toolbar font for $name" }
        }
    }

    fun runViewerAccessibilityAssertions() {
        check(viewer.width == 200)
        viewer.draw(Canvas(Bitmap.createBitmap(200, 48, Bitmap.Config.ARGB_8888)))
        val node = requireNotNull(viewer.accessibilityNodeProvider.createAccessibilityNodeInfo(1))
        check(AccessibilityNodeInfoCompat.wrap(node).isScreenReaderFocusable)
        check(node.isVisibleToUser)
        val clippedNode = requireNotNull(
            viewer.accessibilityNodeProvider.createAccessibilityNodeInfo(2)
        )
        check(!clippedNode.isVisibleToUser)
        check(
            !viewer.accessibilityNodeProvider.performAction(
                2,
                android.view.accessibility.AccessibilityNodeInfo.ACTION_CLICK,
                null
            )
        )
        check(
            !viewer.accessibilityNodeProvider.performAction(
                2,
                android.view.accessibility.AccessibilityNodeInfo.ACTION_ACCESSIBILITY_FOCUS,
                null
            )
        )
        check(viewerActivations == 0)
        check(
            viewer.accessibilityNodeProvider.performAction(
                1,
                android.view.accessibility.AccessibilityNodeInfo.ACTION_ACCESSIBILITY_FOCUS,
                null
            )
        )
        viewer.visibility = android.view.View.INVISIBLE
        val hiddenNode = requireNotNull(
            viewer.accessibilityNodeProvider.createAccessibilityNodeInfo(1)
        )
        check(!hiddenNode.isVisibleToUser)
        check(!hiddenNode.isAccessibilityFocused)
    }

    private fun preparedLayout() = PreparedProseLayout(
        key = ProseLayoutKey(
            semanticKey = "api-24-smoke",
            widthPx = 176,
            themeDigest = "fixture",
            nativeFontRevision = 0,
            fontEnvironmentRevision = 0,
            densityBits = resources.displayMetrics.density.toRawBits().toLong(),
            attachmentRevision = 0,
            generationIdentity = "api-24-smoke"
        ),
        widthPx = 176,
        heightPx = 48,
        blocks = emptyList(),
        interactions = listOf(
            PreparedProseInteraction(
                kind = PreparedProseInteraction.Kind.LINK,
                rects = listOf(Rect(12, 0, 80, 40)),
                href = "https://example.test",
                visibleText = "link",
                label = "link"
            ),
            PreparedProseInteraction(
                kind = PreparedProseInteraction.Kind.LINK,
                rects = listOf(Rect(12, 56, 80, 80)),
                href = "https://example.test/clipped",
                visibleText = "clipped",
                label = "clipped"
            )
        ),
        accessibilityNodes = listOf(
            PreparedProseAccessibilityNode(
                interactionIndex = 0,
                role = PreparedProseAccessibilityNode.Role.LINK,
                label = "link",
                bounds = Rect(12, 0, 80, 40)
            ),
            PreparedProseAccessibilityNode(
                interactionIndex = 1,
                role = PreparedProseAccessibilityNode.Role.LINK,
                label = "clipped",
                bounds = Rect(12, 56, 80, 80)
            )
        ),
        retainedBytes = 0
    )
}
