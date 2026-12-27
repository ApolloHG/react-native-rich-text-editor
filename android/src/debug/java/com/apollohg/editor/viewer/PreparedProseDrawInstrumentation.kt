package com.apollohg.editor.viewer

/** Draw timing for debug and explicitly instrumented release builds. */
internal inline fun recordPreparedProseDraw(draw: () -> Int) {
    val started = PreparedProseInstrumentation.now()
    PreparedProseInstrumentation.drew(started, draw())
}
