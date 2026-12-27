import UIKit

enum TableSelectionHandleRole: Int {
    case anchor
    case head
}

struct TableSelectionHandle {
    let role: TableSelectionHandleRole
    let tableID: String
    let sourcePosition: UInt32
    let center: CGPoint
    let clip: CGRect
    let color: UIColor
}

struct TableSelectionEndpoints: Equatable {
    let tableID: String
    let anchor: UInt32
    let head: UInt32
}

struct RemoteTableCellSelection: Equatable {
    let tableID: String
    let sourceIndices: Set<Int>
    let color: UIColor
}

struct TableCellDropTarget: Equatable {
    let tableID: String
    let sourceIndex: Int
}

struct TableResizeEdge: Equatable {
    let tableID: String
    let column: Int
}

struct TableResizeEdgeHit: Equatable {
    let edge: TableResizeEdge
    let columnWidth: CGFloat
    let minimumColumnWidth: CGFloat
    let rightToLeft: Bool
}

extension ViewerTablePresentedCell {
    func isRealTableCell(in sourceIndices: Set<Int>) -> Bool {
        surface.sourceTable != nil && sourceIndices.contains(sourceIndex)
    }
}

extension PreparedProseDrawingView {
    enum TableHandleMetrics {
        static let radius: CGFloat = 8
        static let hitDiameter: CGFloat = 44
    }

    func selectedTableCellRects(tableID: String) -> [CGRect]? {
        tableCellRects(tableID: tableID, sourceIndices: selectedTableCellSourceIndices[tableID] ?? [])
    }

    func tableCellRects(tableID: String, sourceIndices: Set<Int>) -> [CGRect]? {
        guard let snapshot = mountedTablePresentation(),
              snapshot.tables.contains(where: { $0.surface.identity == tableID })
        else { return nil }
        return snapshot.cells.filter { $0.surface.identity == tableID && $0.isRealTableCell(in: sourceIndices) }
            .map { $0.bounds.intersection($0.clip) }
            .filter { !$0.isNull && !$0.isEmpty }
    }

    func selectionHandles(visibleIn requestedViewport: CGRect? = nil) -> [TableSelectionHandle] {
        guard let endpoints = selectedTableCellEndpoints,
              let selectedPositions = selectedTableCellSourceIndices[endpoints.tableID],
              let visible = tableSelectionViewport()?.intersection(requestedViewport ?? .infinite),
              !visible.isNull, !visible.isEmpty,
              let snapshot = mountedTablePresentation(),
              let table = snapshot.tables.first(where: { $0.surface.identity == endpoints.tableID })
        else { return [] }
        let cells = snapshot.cells.filter {
            $0.surface === table.surface && $0.isRealTableCell(in: selectedPositions)
        }
        let selected = selectedPositions.compactMap { table.surface.cell(sourceIndex: $0) }
            .filter { _ in table.surface.sourceTable != nil }
        guard selected.contains(where: { tableCellDocumentPosition?(endpoints.tableID, $0.sourceIndex) == endpoints.anchor }),
              selected.contains(where: { tableCellDocumentPosition?(endpoints.tableID, $0.sourceIndex) == endpoints.head }),
              let firstCell = selected.min(by: { lhs, rhs in
                  let lhsFrame = table.surface.frame(ofCell: lhs)
                  let rhsFrame = table.surface.frame(ofCell: rhs)
                  if lhsFrame.minY != rhsFrame.minY { return lhsFrame.minY < rhsFrame.minY }
                  let left = table.surface.direction == .rightToLeft ? -lhsFrame.maxX : lhsFrame.minX
                  let right = table.surface.direction == .rightToLeft ? -rhsFrame.maxX : rhsFrame.minX
                  return left == right ? lhs.sourceIndex < rhs.sourceIndex : left < right
              }),
              let lastCell = selected.max(by: { lhs, rhs in
                  let lhsFrame = table.surface.frame(ofCell: lhs)
                  let rhsFrame = table.surface.frame(ofCell: rhs)
                  if lhsFrame.maxY != rhsFrame.maxY { return lhsFrame.maxY < rhsFrame.maxY }
                  let left = table.surface.direction == .rightToLeft ? -lhsFrame.minX : lhsFrame.maxX
                  let right = table.surface.direction == .rightToLeft ? -rhsFrame.minX : rhsFrame.maxX
                  return left == right ? lhs.sourceIndex < rhs.sourceIndex : left < right
              })
        else { return [] }
        let first = tableCellGeometry(firstCell, in: table)
        let last = tableCellGeometry(lastCell, in: table)
        let inset = TableHandleMetrics.radius
        let rtl = table.surface.direction == .rightToLeft
        let firstCenter = CGPoint(
            x: rtl ? first.bounds.maxX - inset : first.bounds.minX + inset,
            y: first.bounds.minY + inset
        )
        let lastCenter = CGPoint(
            x: rtl ? last.bounds.minX + inset : last.bounds.maxX - inset,
            y: last.bounds.maxY - inset
        )
        let forward = endpoints.anchor <= endpoints.head
        let handles = [
            TableSelectionHandle(
                role: forward ? .anchor : .head,
                tableID: endpoints.tableID,
                sourcePosition: forward ? endpoints.anchor : endpoints.head,
                center: firstCenter,
                clip: table.clip,
                color: table.surface.style.selectionColor.withAlphaComponent(1)
            ),
            TableSelectionHandle(
                role: forward ? .head : .anchor,
                tableID: endpoints.tableID,
                sourcePosition: forward ? endpoints.head : endpoints.anchor,
                center: lastCenter,
                clip: table.clip,
                color: table.surface.style.selectionColor.withAlphaComponent(1)
            )
        ]
        return handles.filter { handle in
            visible.contains(handle.center) && table.clip.contains(handle.center)
                && cells.contains(where: { $0.bounds.contains(handle.center) })
        }
    }

    func hitSelectionHandle(at point: CGPoint, visibleIn viewport: CGRect? = nil) -> TableSelectionHandle? {
        guard let visible = tableSelectionViewport()?.intersection(viewport ?? .infinite),
              visible.contains(point)
        else { return nil }
        let radiusSquared = pow(TableHandleMetrics.hitDiameter / 2, 2)
        return selectionHandles(visibleIn: viewport).compactMap { handle -> (TableSelectionHandle, CGFloat)? in
            let distance = pow(point.x - handle.center.x, 2) + pow(point.y - handle.center.y, 2)
            return distance <= radiusSquared ? (handle, distance) : nil
        }.min { lhs, rhs in
            lhs.1 == rhs.1 ? lhs.0.role.rawValue < rhs.0.role.rawValue : lhs.1 < rhs.1
        }?.0
    }

    func selectedTableCell(at point: CGPoint, tableID: String, visibleIn viewport: CGRect? = nil) -> UInt32? {
        guard let visible = tableSelectionViewport()?.intersection(viewport ?? .infinite),
              visible.contains(point),
              let snapshot = mountedTablePresentation(),
              let table = snapshot.tables.first(where: { $0.surface.identity == tableID })
        else { return nil }
        return snapshot.cells.first(where: {
            $0.surface === table.surface && $0.surface.sourceTable != nil
                && $0.bounds.contains(point) && $0.clip.contains(point)
        }).flatMap { tableCellDocumentPosition?(tableID, $0.sourceIndex) }
    }

    func hitResizeEdge(at point: CGPoint, visibleIn viewport: CGRect? = nil) -> TableResizeEdgeHit? {
        guard let visible = tableSelectionViewport()?.intersection(viewport ?? .infinite),
              visible.contains(point),
              let snapshot = mountedTablePresentation()
        else { return nil }
        let reach = TableHandleMetrics.hitDiameter / 2
        var best: (hit: TableResizeEdgeHit, distance: CGFloat)?
        for table in snapshot.tables where table.parentScrollIdentity == nil {
            guard table.clip.minY <= point.y, point.y < table.clip.maxY,
                  let sourceTable = table.surface.sourceTable
            else { continue }
            let sourceCells = sourceTable.cells
            let widths = table.surface.layout.columnWidths
            let rowOffsets = table.surface.layout.rowOffsets
            let selectedColumns = selectedWholeColumns(tableID: table.surface.identity, in: sourceTable)
            let rightToLeft = table.surface.direction == .rightToLeft
            for cell in snapshot.cells where cell.surface === table.surface {
                let index = cell.cell.sourceIndex
                guard index < sourceCells.count,
                      cell.bounds.minY <= point.y, point.y < cell.bounds.maxY
                else { continue }
                let source = sourceCells[index]
                let column = Int(source.column + source.colspan) - 1
                let row = Int(source.row)
                let handleRowHeight = row + 1 < rowOffsets.count ? rowOffsets[row + 1] - rowOffsets[row] : 0
                let inHandleRow = row == table.surface.columnEdgeHandleRows[column]
                    && point.y < cell.bounds.minY + handleRowHeight
                guard inHandleRow || selectedColumns.contains(column) else { continue }
                let x = rightToLeft ? cell.bounds.minX : cell.bounds.maxX
                let distance = abs(point.x - x)
                guard distance <= reach,
                      x >= table.clip.minX, x <= table.clip.maxX,
                      x >= visible.minX, x <= visible.maxX
                else { continue }
                guard column >= 0, column < widths.count else { continue }
                if let current = best,
                   current.distance < distance || (current.distance == distance && current.hit.edge.column <= column) {
                    continue
                }
                best = (TableResizeEdgeHit(
                    edge: TableResizeEdge(tableID: table.surface.identity, column: column),
                    columnWidth: widths[column],
                    minimumColumnWidth: table.surface.style.minColumnWidth,
                    rightToLeft: rightToLeft
                ), distance)
            }
        }
        return best?.hit
    }

    private func selectedWholeColumns(tableID: String, in table: TableSurfaceSource) -> Range<Int> {
        guard let endpoints = selectedTableCellEndpoints, endpoints.tableID == tableID,
              let positions = selectedTableCellSourceIndices[tableID],
              let anchor = table.cells.first(where: { tableCellDocumentPosition?(tableID, $0.sourceIndex) == endpoints.anchor }),
              let head = table.cells.first(where: { tableCellDocumentPosition?(tableID, $0.sourceIndex) == endpoints.head }),
              min(anchor.row, head.row) == 0,
              max(anchor.row + anchor.rowspan, head.row + head.rowspan) == table.rows
        else { return 0..<0 }
        let selected = table.cells.filter { positions.contains($0.sourceIndex) }
        guard let left = selected.map(\.column).min(),
              let right = selected.map({ $0.column + $0.colspan }).max()
        else { return 0..<0 }
        return Int(left)..<Int(right)
    }
}
