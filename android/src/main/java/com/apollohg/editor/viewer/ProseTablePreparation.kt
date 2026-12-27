package com.apollohg.editor.viewer

import com.apollohg.editor.ProseViewerError
import com.apollohg.editor.tables.PreparedTableCellContent
import com.apollohg.editor.tables.PreparedViewerTableCell
import com.apollohg.editor.tables.TableCellLayoutStore
import com.apollohg.editor.tables.TableCellPreparationWorker
import com.apollohg.editor.tables.TableGridCell
import com.apollohg.editor.tables.TableGridLayout
import com.apollohg.editor.tables.TableGridRecord
import com.apollohg.editor.tables.TableLayoutDirection
import com.apollohg.editor.tables.TableStyle
import com.apollohg.editor.tables.TableSurfaceSource
import com.apollohg.editor.tables.ViewerTableSurface
import com.apollohg.editor.tables.physical
import com.apollohg.editor.viewer.StaticLayoutAndroidProseLayoutEngine.Companion.MAX_TABLE_PREPARATION_WORKERS
import com.apollohg.editor.viewer.StaticLayoutAndroidProseLayoutEngine.Companion.MINIMUM_CELL_CONTENT_WIDTH_PX
import com.apollohg.editor.viewer.StaticLayoutAndroidProseLayoutEngine.Companion.PHYSICAL_PIXEL_LAYOUT_SCALE

internal class NestedCellLayouts {
    private val layouts = mutableMapOf<Int, Pair<Float, PreparedProseLayout>>()

    fun put(cell: TableGridCell, width: Float, layout: PreparedProseLayout) {
        layouts[cell.sourceIndex] = width to layout
    }

    fun take(cell: TableGridCell, width: Float): PreparedProseLayout? =
        layouts.remove(cell.sourceIndex)?.takeIf { it.first == width }?.second
}

internal suspend fun SequenceScope<PreparationStep>.prepareNestedCells(
    source: TableSurfaceSource,
    record: () -> TableGridRecord,
    viewportWidth: Float,
    style: TableStyle,
    excluded: Set<Int>,
    request: (TableGridCell, Float) -> Preparation
): NestedCellLayouts {
    val nested = NestedCellLayouts()
    if (source.cells.none { cell ->
            cell.elements.any { it is uniffi.editor_core.FfiViewerElement.Table }
        }
    ) {
        return nested
    }
    TableGridLayout(PHYSICAL_PIXEL_LAYOUT_SCALE)
        .measurementInputs(record(), viewportWidth, style)
        .forEach { (cell, pixels) ->
            if (cell.sourceIndex in excluded) return@forEach
            val width = pixels / PHYSICAL_PIXEL_LAYOUT_SCALE
            nested.put(cell, width, requireNotNull(await(request(cell, width))))
        }
    return nested
}

private data class TablePreparationPlan(
    val indices: Set<Int> = emptySet(),
    val transientIndices: Set<Int> = emptySet(),
    val engines: List<StaticLayoutAndroidProseLayoutEngine> = emptyList(),
    val contexts: List<PreparedCellShapeBuildContext> = emptyList(),
    val prepare: List<TableCellPreparationWorker> = emptyList()
)

private fun StaticLayoutAndroidProseLayoutEngine.tablePreparationPlan(
    document: ViewerDocument,
    table: TableSurfaceSource,
    tableKey: String,
    theme: PreparedProseTheme,
    cellMode: Boolean,
    context: PreparedCellShapeBuildContext?,
    prepare: (
        List<Pair<TableGridCell, Float>>,
        StaticLayoutAndroidProseLayoutEngine,
        PreparedCellShapeBuildContext?,
        Set<Int>,
        (TableGridCell, Float, PreparedTableCellContent) -> Unit
    ) -> Unit
): TablePreparationPlan {
    val count =
        minOf(
            MAX_TABLE_PREPARATION_WORKERS,
            tablePreparationWorkerLimit.coerceAtLeast(1),
            (Runtime.getRuntime().availableProcessors() - 1).coerceAtLeast(1)
        )
    if (cellMode || theme.codeHighlighting != null ||
        reusableTableCell != null
    ) {
        return TablePreparationPlan()
    }
    val frequencies = table.cells.groupingBy { it.contentKey }.eachCount()
    val eligible = table.cells.filter { source ->
        (context == null || frequencies[source.contentKey] == 1) &&
            document.cellSupportsBackgroundPreparation(source, tableKey)
    }
    val transientIndices = if (table.cells.size >
        TableCellLayoutStore.MAXIMUM_RESIDENT_LAYOUTS
    ) {
        eligible.filter {
            frequencies[it.contentKey] == 1
        }.mapTo(mutableSetOf()) { it.sourceIndex }
    } else {
        emptySet()
    }
    val indices = eligible.mapTo(mutableSetOf()) { it.sourceIndex }
    if (indices.isEmpty()) return TablePreparationPlan(transientIndices = transientIndices)
    val observerLock = Any()
    val engines = List(count) {
        StaticLayoutAndroidProseLayoutEngine(breakStrategy).also { worker ->
            worker.tablePreparationWorkerLimit = 1
            worker.tableCellPreparationObserver =
                { index, contentKey ->
                    synchronized(observerLock) {
                        tableCellPreparationObserver?.invoke(index, contentKey)
                        Unit
                    }
                }
            worker.tableCellLayoutObserverForTesting = { index, layout ->
                synchronized(observerLock) {
                    tableCellLayoutObserverForTesting?.invoke(index, layout)
                    Unit
                }
            }
        }
    }
    val contexts = List(count) { context?.fork() }
    return TablePreparationPlan(
        indices,
        transientIndices,
        engines,
        contexts.filterNotNull(),
        engines.mapIndexed {
                index,
                worker
            ->
            { cells, capture ->
                prepare(cells, worker, contexts[index], transientIndices, capture)
            }
        }
    )
}

private fun ViewerDocument.plainCellMeasurementText(theme: PreparedProseTheme): String? {
    if (!theme.supportsPlainCellMeasurement) return null
    val block = blocks.singleOrNull() ?: return null
    if (block.nodeType != "paragraph" || block.inBlockquote || block.listContext != null ||
        block.listItemBoundary != null || block.listItemAncestors.isNotEmpty() ||
        block.containers.isNotEmpty() ||
        block.isBlockAtom || block.tableKey != null || block.textAlign != null
    ) {
        return null
    }
    val text = if (block.inlines.isEmpty()) {
        ""
    } else {
        val inline = block.inlines.singleOrNull() as? ViewerInline.Text ?: return null
        if (inline.marks.isNotEmpty()) return null
        inline.text
    }
    return text.plainCellMeasurementText()
}

private val PreparedProseTheme.supportsPlainCellMeasurement: Boolean
    get() = sourceTheme?.styleSheet == null && paragraph.canUsePlainTextLayout

private fun String.plainCellMeasurementText(): String? =
    ifEmpty { PlainTableCellMeasurer.EMPTY_TEXT }.takeIf(PlainTableCellMeasurer::supports)

internal suspend fun SequenceScope<PreparationStep>.prepareTableSurface(
    layoutEngine: StaticLayoutAndroidProseLayoutEngine,
    document: ViewerDocument,
    key: ProseLayoutKey,
    theme: PreparedProseTheme,
    density: Float,
    warningSemanticGeneration: String,
    cellMode: Boolean,
    cellShapeContext: PreparedCellShapeBuildContext?,
    tableLayoutStore: Lazy<TableCellLayoutStore>,
    block: ViewerBlock,
    tableWidth: Int,
    blockCursorY: Int
): ViewerTableSurface {
    val tableViewportHeight =
        key.tableMeasurementViewportHeightPx.takeIf { it > 0 }
            ?: layoutEngine.tableMeasurementViewportHeightPx
    val tableKey = requireNotNull(block.tableKey)
    val incremental = layoutEngine.incrementalTableSurface?.invoke(
        tableKey
    )?.takeIf { (surface, changed) ->
        surface.identity == document.tablePresentationIdentity(tableKey) &&
            (
                block.frameRecord == null ||
                    (
                        surface.sourceTable?.cells?.size ==
                            block.frameRecord.cells.size &&
                            changed.all { it in block.frameRecord.cells.indices }
                        )
                )
    }
    val frameRecord = block.frameRecord
    val previousSource = incremental?.first?.sourceTable
    val surfaceSource = if (frameRecord != null && previousSource != null) {
        TableSurfaceSource.from(
            frameRecord,
            previousSource,
            incremental.second
        )
    } else {
        requireNotNull(block.tableSource())
    }
    val childTheme = theme.copy(
        insetTopPx = 0,
        insetRightPx = 0,
        insetBottomPx = 0,
        insetLeftPx = 0
    )
    val shapeStyleDigest by lazy {
        cellShapeStyleDigest(
            childTheme,
            key.nativeFontRevision,
            key.fontEnvironmentRevision
        )
    }
    fun cellBuild(
        cell: TableGridCell,
        child: () -> ViewerDocument,
        childKey: ProseLayoutKey,
        engine: StaticLayoutAndroidProseLayoutEngine,
        context: PreparedCellShapeBuildContext?
    ): Preparation = iterator {
        engine.tableCellPreparationObserver?.invoke(cell.sourceIndex, cell.contentKey)
        val prepared = await(
            engine.preparation(
                child(), childKey, childTheme, childKey.widthPx, density, false,
                warningSemanticGeneration, true, context
            )
        )
        engine.tableCellLayoutObserverForTesting?.invoke(
            cell.sourceIndex,
            requireNotNull(prepared)
        )
        yield(PreparationStep.Complete(prepared))
    }
    fun cellBuilder(
        cell: TableGridCell,
        child: () -> ViewerDocument,
        childKey: ProseLayoutKey,
        engine: StaticLayoutAndroidProseLayoutEngine,
        context: PreparedCellShapeBuildContext?
    ): () -> PreparedProseLayout = {
        requireNotNull(
            cellBuild(cell, child, childKey, engine, context).runToCompletion()
        )
    }
    fun cellPreparation(
        cell: TableGridCell,
        cellWidth: Float,
        worker: StaticLayoutAndroidProseLayoutEngine? = null,
        workerContext: PreparedCellShapeBuildContext? = null,
        retainShape: Boolean = true
    ): Preparation = iterator {
        val engine = worker ?: layoutEngine
        val context = if (worker == null) cellShapeContext else workerContext
        val source = surfaceSource.cells.getOrNull(cell.sourceIndex)
        val childWidth = cellWidth.toInt().coerceAtLeast(MINIMUM_CELL_CONTENT_WIDTH_PX)
        val child = source?.let { document.cellDocument(it, tableKey) }
        if (child == null) {
            yield(
                PreparationStep.Complete(
                    PreparedProseLayout.error(
                        key,
                        cellWidth.toInt(),
                        ProseViewerError.layout("Invalid table cell.")
                    )
                )
            )
            return@iterator
        }
        val childKey = key.copy(semanticKey = child.semanticKey, widthPx = childWidth)
        val build = { cellBuild(cell, { child }, childKey, engine, context) }
        val prepared = if (context == null || theme.codeHighlighting != null) {
            await(build())
        } else {
            val shapeKey =
                cellShapeKey(
                    cell.contentKey,
                    child,
                    childWidth,
                    childTheme,
                    density,
                    shapeStyleDigest,
                    context
                )
            await(
                context.resolution(shapeKey, build, retainShape) { shape ->
                    engine.cellShapeBinding(
                        shape,
                        child,
                        childKey,
                        childTheme,
                        childWidth,
                        density,
                        warningSemanticGeneration,
                        context
                    )
                }
            )
        }
        yield(
            PreparationStep.Complete(
                requireNotNull(prepared).copy(
                    cellPreparation = cellBuilder(cell, {
                        child
                    }, childKey, layoutEngine, null)
                )
            )
        )
    }
    fun prepareCell(
        cell: TableGridCell,
        cellWidth: Float,
        worker: StaticLayoutAndroidProseLayoutEngine? = null,
        workerContext: PreparedCellShapeBuildContext? = null,
        retainShape: Boolean = true
    ): PreparedProseLayout = requireNotNull(
        cellPreparation(cell, cellWidth, worker, workerContext, retainShape)
            .runToCompletion()
    )
    val record by lazy {
        layoutEngine.tableGridConversionObserverForTesting?.invoke()
        TableGridRecord.from(surfaceSource, document.semanticKey).physical(density)
    }
    val tableStyle = theme.tableStyle.physical(density)
    val rtl = TableLayoutDirection.isRightToLeft(
        surfaceSource.direction,
        theme.tableDirection
    )
    val retainedSurface = incremental?.takeIf { (surface, _) ->
        surface.hostViewportWidth == tableWidth.toFloat() &&
            surface.style == tableStyle &&
            surface.isRightToLeft == rtl
    }
    val preparedSurface = if (retainedSurface != null) {
        val (previous, changed) = retainedSurface
        val contents = changed.associateWith { index ->
            val cell = TableGridCell.from(
                surfaceSource.cells[index]
            )
            val frame = requireNotNull(previous.frameOfCell(index))
            prepareCell(
                cell,
                maxOf(
                    0f,
                    frame.width - 2f * (tableStyle.cellPadding + tableStyle.borderWidth)
                )
            )
        }
        layoutEngine.tableIncrementalRelayoutObserver?.invoke()
        previous.replacingCells(
            contents,
            { record },
            surfaceSource,
            document.tableAttributes,
            reusePreparedGeometry = previous.displayScale == PHYSICAL_PIXEL_LAYOUT_SCALE
        ) {
                cell,
                width
            ->
            prepareCell(cell, width)
        }
    } else {
        val measurePlain = layoutEngine.deferredPlainCellMeasurer(childTheme.paragraph)
        val workers =
            layoutEngine.tablePreparationPlan(
                document,
                surfaceSource,
                tableKey,
                theme,
                cellMode,
                cellShapeContext
            ) {
                    inputs,
                    worker,
                    context,
                    transient,
                    capture
                ->
                inputs.chunked(
                    PlainTableCellMeasurer.MAXIMUM_BATCH_CELLS
                ).forEach { batch ->
                    val pending = mutableListOf<Pair<Int, PlainTableCellMeasurement>>()
                    batch.forEachIndexed { index, (cell, width) ->
                        if (layoutEngine.tableCellMeasurementEnabled &&
                            cell.sourceIndex in transient &&
                            !cellMode && tableViewportHeight > 0 &&
                            childTheme.supportsPlainCellMeasurement
                        ) {
                            val detached = surfaceSource.cells.getOrNull(
                                cell.sourceIndex
                            )?.let {
                                PlainTableCellDocument.capture(document, it, tableKey)
                            }
                            val text = detached?.takeIf { it.textAlign == null }
                                ?.text?.plainCellMeasurementText()
                            if (text != null) {
                                val childKey = key.copy(
                                    semanticKey = detached.semanticKey,
                                    widthPx = width.toInt().coerceAtLeast(
                                        MINIMUM_CELL_CONTENT_WIDTH_PX
                                    )
                                )
                                val build =
                                    cellBuilder(
                                        cell,
                                        detached::materialize,
                                        childKey,
                                        layoutEngine,
                                        null
                                    )
                                capture(
                                    cell,
                                    width,
                                    PreparedTableCellContent.EstimatedPlain(
                                        PendingPlainTableCellMeasurement(
                                            PlainTableCellMeasurement(
                                                childKey,
                                                text,
                                                build
                                            ),
                                            measurePlain
                                        )
                                    )
                                )
                                return@forEachIndexed
                            }
                        }
                        val child = if (layoutEngine.tableCellMeasurementEnabled &&
                            cell.sourceIndex in transient
                        ) {
                            surfaceSource.cells.getOrNull(cell.sourceIndex)?.let {
                                document.cellDocument(it, tableKey)
                            }
                        } else {
                            null
                        }
                        val text = child?.plainCellMeasurementText(childTheme)
                        if (text == null) {
                            capture(
                                cell,
                                width,
                                PreparedTableCellContent.Full(
                                    prepareCell(
                                        cell,
                                        width,
                                        worker,
                                        context,
                                        cell.sourceIndex !in transient
                                    )
                                )
                            )
                        } else {
                            val childWidth = width.toInt().coerceAtLeast(
                                MINIMUM_CELL_CONTENT_WIDTH_PX
                            )
                            val childKey = key.copy(
                                semanticKey = child.semanticKey,
                                widthPx = childWidth
                            )
                            val build =
                                cellBuilder(
                                    cell,
                                    { child },
                                    childKey,
                                    layoutEngine,
                                    null
                                )
                            if (!cellMode && tableViewportHeight > 0) {
                                capture(
                                    cell,
                                    width,
                                    PreparedTableCellContent.EstimatedPlain(
                                        PendingPlainTableCellMeasurement(
                                            PlainTableCellMeasurement(
                                                childKey,
                                                text,
                                                build
                                            ),
                                            measurePlain
                                        )
                                    )
                                )
                            } else {
                                val cached = context?.resolveCached(
                                    cellShapeKey(
                                        cell.contentKey,
                                        child,
                                        childWidth,
                                        childTheme,
                                        density,
                                        shapeStyleDigest,
                                        context
                                    )
                                ) { shape ->
                                    worker.cellShapeBinding(
                                        shape,
                                        child,
                                        childKey,
                                        childTheme,
                                        childWidth,
                                        density,
                                        warningSemanticGeneration,
                                        context
                                    ).runToCompletion()
                                }
                                if (cached !=
                                    null
                                ) {
                                    capture(
                                        cell,
                                        width,
                                        PreparedTableCellContent.Full(
                                            cached.copy(cellPreparation = build)
                                        )
                                    )
                                } else {
                                    pending +=
                                        index to
                                        PlainTableCellMeasurement(childKey, text, build)
                                }
                            }
                        }
                    }
                    val measured = PlainTableCellMeasurer.measure(
                        pending.map {
                            it.second
                        }
                    ) { text, width ->
                        worker.staticLayout(
                            text,
                            childTheme.paragraph,
                            width,
                            usePlainText = true
                        )
                    }
                    pending.zip(measured).forEach { (pendingCell, content) ->
                        val (cell, width) = batch[pendingCell.first]
                        capture(cell, width, content)
                    }
                }
            }
        val reuseCell: (
            (
                TableGridCell,
                Float
            ) -> PreparedViewerTableCell?
        )? = if (cellMode) {
            null
        } else {
            layoutEngine.reusableTableCell?.let { reuse ->
                { cell, width ->
                    surfaceSource.cells.getOrNull(cell.sourceIndex)?.let {
                        reuse(
                            it,
                            width.toInt().coerceAtLeast(MINIMUM_CELL_CONTENT_WIDTH_PX)
                        )
                    }
                }
            }
        }
        val nestedCells = if (reuseCell == null) {
            prepareNestedCells(
                surfaceSource,
                { record },
                tableWidth.toFloat(),
                tableStyle,
                workers.indices
            ) { cell, width ->
                cellPreparation(
                    cell,
                    width,
                    retainShape = cell.sourceIndex !in workers.transientIndices
                )
            }
        } else {
            NestedCellLayouts()
        }
        try {
            ViewerTableSurface(
                document.tablePresentationIdentity(tableKey),
                record,
                tableWidth.toFloat(),
                tableStyle,
                rtl,
                displayScale = PHYSICAL_PIXEL_LAYOUT_SCALE,
                sourceTable = surfaceSource,
                editorTableId = tableKey,
                sourceAttributes = document.tableAttributes,
                layoutStore = tableLayoutStore.value,
                reuseCell = reuseCell,
                prepareCellWorkers = workers.prepare,
                parallelCellIndices = workers.indices,
                transientCellIndices = workers.transientIndices
            ) { cell, width ->
                nestedCells.take(cell, width) ?: prepareCell(
                    cell,
                    width,
                    retainShape = cell.sourceIndex !in workers.transientIndices
                )
            }
        } finally {
            workers.contexts.forEach { it.close() }
            layoutEngine.recordTableWorkerCounts(workers.engines)
        }
    }
    return if (!cellMode && tableViewportHeight > 0) {
        preparedSurface.measuringViewport(
            -blockCursorY.toFloat(),
            (tableViewportHeight - blockCursorY).toFloat()
        )
    } else {
        preparedSurface
    }
}
