import CoreText
import UIKit

@objc public protocol PreparedProseDrawingViewInteractionDelegate: AnyObject {
    func preparedProseDrawingView(_ view: PreparedProseDrawingView, didActivateLink href: String, text: String) -> Bool
    func preparedProseDrawingView(_ view: PreparedProseDrawingView, didActivateMention docPos: UInt32, label: String, attrsJSON: String) -> Bool
    func preparedProseDrawingView(
        _ view: PreparedProseDrawingView,
        didActivateInlineNode nodeType: String,
        docPos: UInt32,
        text: String,
        attrsJSON: String
    ) -> Bool
}

/// A rendering-only view: it consumes already prepared Core Text lines.
@objc(PREPPreparedProseDrawingView)
public final class PreparedProseDrawingView: UIView {
    struct TableLayerCell: Equatable {
        let tableID: String
        let sourceIndex: Int
    }

    private enum TableLayerName: String {
        case above, boundRow, boundCell, below
    }

    private struct BoundCellChrome: Equatable {
        let row: Int
        let column: Int
        let rowspan: Int
        let colspan: Int
        let isHeader: Bool
        let attributesKey: String?
        let clip: CGRect
        let drawingBounds: CGRect
        let displayScaleBits: UInt64
        let borderWidth: CGFloat
        let borderColor: UIColor
        let headerBackgroundColor: UIColor
    }

    private struct TableLayerState {
        let cell: TableLayerCell?
        let window: CGRect
        let frame: CGRect
        let row: CGRect
        let rowOffsets: [CGFloat]
        let revision: UInt64?
        let appearance: String
        let excludesContent: Bool
        let chrome: BoundCellChrome?
    }

    let aboveLayer = CALayer()
    let boundRowLayer = CALayer()
    let boundCellLayer = CALayer()
    let belowLayer = CALayer()
    private(set) var layerRedrawsForTesting: [String: Int] = [:]
    var usesEditAnchoredLayers = false {
        didSet {
            guard usesEditAnchoredLayers != oldValue else { return }
            clearTableLayers()
            setNeedsDisplay()
        }
    }
    var tableLayerCell: TableLayerCell? {
        didSet {
            if tableLayerCell != oldValue { invalidateTableLayers(); setNeedsDisplay() }
        }
    }
    var tableLayerRevision: UInt64?
    var tableLayerChanges: TableFrameChanges?
    var tableLayerAppearance = ""
    private var tableLayerState: TableLayerState?

    private var tableLayers: [CALayer] { [aboveLayer, boundRowLayer, boundCellLayer, belowLayer] }

    private var retainedTableLayerBytes: Int {
        let stateBytes = tableLayerState.map { state in
            Self.saturatingAdd(
                MemoryLayout<TableLayerState>.stride,
                Self.saturatingAdd(
                    Self.saturatingMultiply(state.rowOffsets.count, MemoryLayout<CGFloat>.stride),
                    Self.saturatingAdd(state.appearance.utf8.count, state.chrome?.attributesKey?.utf8.count ?? 0)
                )
            )
        } ?? 0
        return tableLayers.reduce(stateBytes) { total, layer in
            guard let contents = layer.contents else { return total }
            let image = unsafeDowncast(contents as AnyObject, to: CGImage.self)
            return Self.saturatingAdd(total, image.bytesPerRow * image.height)
        }
    }

    private func clearTableLayers() {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        defer { CATransaction.commit() }
        tableLayerState = nil
        for layer in tableLayers {
            layer.contents = nil
            layer.isHidden = true
        }
    }

    private func invalidateTableLayers() {
        tableLayerState = nil
    }

    let codeHighlightingSession = NativeCodeHighlightingSession()
    var onCodeHighlightingResolved: ((String) -> Void)?
    var onCodeHighlightingFailure: ((Error) -> Void)?
    @objc public static let codeHighlightingDidResolve = Notification.Name("com.apollohg.editor.viewer.codeHighlightingDidResolve")
    @objc public static let codeHighlightingDidFail = Notification.Name("com.apollohg.editor.viewer.codeHighlightingDidFail")

    deinit { codeHighlightingSession.cancel() }

    var imagePixels: [String: UIImage] = [:] {
        didSet {
            invalidateTableLayers()
            PreparedProseInstrumentation.retained(.image, scope: "drawing-\(ObjectIdentifier(self))", bytes: retainedImagePixelsBytesForTesting)
            setNeedsDisplay()
        }
    }
    internal var preparedSurfaceRetainedBytesForTesting: Int {
        Self.saturatingAdd(
            Self.saturatingAdd(
                Self.saturatingAdd(layout?.retainedBytes ?? 0, retainedTableLayerBytes),
                imageRevisions.retainedPublicationBytesForTesting
            ),
            Self.saturatingAdd(
                retainedImagePixelsBytesForTesting,
                tablePresentationOwner.retainedBytes
            )
        )
    }
    internal var tablePresentationRetainedBytesForTesting: Int {
        tablePresentationOwner.retainedBytes
    }
    internal var imageRevisionForTesting: UInt64 { imageRevisions.revision }
    internal var observedViewportViewCountForTesting: Int { observedViewportViewIDs.count }
    internal var imageRevisionStateForTesting: ViewerAttachmentRevisionState { imageRevisions }
    private func updateSidecarInstrumentation() {
        PreparedProseInstrumentation.retained(
            .sidecars,
            scope: "drawing-\(ObjectIdentifier(self))",
            bytes: Self.saturatingAdd(
                imageRevisions.retainedPublicationBytesForTesting,
                tablePresentationOwner.retainedBytes
            )
        )
    }
    let imagePipeline: ViewerImagePipeline
    private(set) var imageRevisions = ViewerAttachmentRevisionState()
    var preparesTableCellsOnViewportChange = false {
        didSet { updateConfiguredImagesForVisibleWindow() }
    }
    private var isUpdatingTablePresentation = false
    private var needsTablePresentationRefresh = false
    private var viewportObservations: [NSKeyValueObservation] = []
    private var observedViewportViewIDs: [ObjectIdentifier] = []
    private var scrollObservations: [NSKeyValueObservation] = []
    private var observedScrollViewIDs: [ObjectIdentifier] = []
    private var tableOwnerIdentityOverride: String?
    private var mountedTableOwnerIdentity: String?
    private var tableInteractionController: TableInteractionController?
    var layout: PreparedProseLayout? {
        didSet {
            guard oldValue !== layout else { return }
            if layout == nil { clearTableLayers(); tablePresentationOwner.retainCells([]) } else if tableLayerState?.revision == layout?.key.attachmentRevision { invalidateTableLayers() }
            tableInteractionController?.cancelMotion()
            let nextOwner = layout.map { tableOwnerIdentityOverride ?? $0.key.semanticKey }
                ?? tableOwnerIdentityOverride
            if nextOwner == nil || nextOwner != mountedTableOwnerIdentity {
                tablePresentationOwner = ViewerTablePresentationOwner()
            } else if let layout {
                tablePresentationOwner.retain(surfaces: ViewerTablePresentation.surfaces(in: layout))
            }
            mountedTableOwnerIdentity = nextOwner
            if preparesTableCellsOnViewportChange { updateConfiguredImagesForVisibleWindow() }
            updateSidecarInstrumentation()
            invalidateAccessibilityNodes()
            setNeedsDisplay()
        }
    }
    private var tablePresentationOwner = ViewerTablePresentationOwner()
    private var drawnPresentationWindow: CGRect?
    fileprivate var accessibilityPresentationGeneration = 0
    @objc public var onTableGeometryChanged: (() -> Void)?
    var onMountedTableCellsDrawnForTesting: ((Int) -> Void)?
    var onTableChromeDrawnForTesting: ((Int) -> Void)?
    var onTableRichFragmentDrawnForTesting: (() -> Void)?
    weak var excludedTableCellContentLayout: PreparedProseLayout? {
        didSet {
            if oldValue !== excludedTableCellContentLayout { setNeedsDisplay() }
        }
    }
    var selectedTableCellSourceIndices: [String: Set<Int>] = [:] {
        didSet {
            if selectedTableCellSourceIndices != oldValue { invalidateTableLayers(); setNeedsDisplay() }
        }
    }
    var selectedTableCellEndpoints: TableSelectionEndpoints? {
        didSet {
            if selectedTableCellEndpoints != oldValue { invalidateTableLayers(); setNeedsDisplay() }
        }
    }
    var remoteTableCellSelections: [RemoteTableCellSelection] = [] {
        didSet {
            if remoteTableCellSelections != oldValue { invalidateTableLayers(); setNeedsDisplay() }
        }
    }
    var activeTableResizeEdge: TableResizeEdge? {
        didSet {
            if activeTableResizeEdge != oldValue { invalidateTableLayers(); setNeedsDisplay() }
        }
    }
    var tableCellDropTarget: TableCellDropTarget? {
        didSet {
            if tableCellDropTarget != oldValue { invalidateTableLayers(); setNeedsDisplay() }
        }
    }

    private enum TableResizeMetrics {
        static let indicatorWidth: CGFloat = 2
    }

    private static let redrawHysteresisViewports: CGFloat = 0.5

    @objc public func install(layout: PreparedProseLayout?) {
        guard self.layout !== layout else { return }
        self.layout = layout
        scheduleCodeHighlighting()
    }

    func setTableOwnerIdentity(_ identity: String?) {
        guard tableOwnerIdentityOverride != identity else { return }
        tableOwnerIdentityOverride = identity
        clearTableLayers()
        tableInteractionController?.cancelMotion()
        tablePresentationOwner = ViewerTablePresentationOwner()
        mountedTableOwnerIdentity = nil
        updateSidecarInstrumentation()
        updateConfiguredImagesForVisibleWindow()
        invalidateAccessibilityNodes()
        onTableGeometryChanged?()
        setNeedsDisplay()
    }

    var onImageIntrinsicMetadata: ((ViewerImageAttachment, CGSize) -> Void)?

    /// Fabric has already reset this sidecar during Yoga preparation. Mount
    /// only transfers the stable surface owner; it must not reopen metadata or
    /// error publication by resetting a second time.
    @objc(bindFabricAttachmentStateSurfaceId:componentTag:leaseHandle:)
    public func bindFabricAttachmentState(surfaceId: Int64, componentTag: Int64, leaseHandle: UInt64) {
        guard let state = FabricAttachmentSidecars.state(
            for: .init(surfaceId: surfaceId, componentTag: componentTag),
            leaseHandle: leaseHandle
        ) else { return }
        imageRevisions = state
    }

    func performTablePresentationUpdate(_ update: () -> Void) {
        let wasUpdating = isUpdatingTablePresentation
        isUpdatingTablePresentation = true
        update()
        isUpdatingTablePresentation = wasUpdating
        if !wasUpdating, needsTablePresentationRefresh { updateConfiguredImagesForVisibleWindow() }
    }

    @objc public func updateConfiguredImagesForVisibleWindow() {
        needsTablePresentationRefresh = true
        guard !isUpdatingTablePresentation else { return }
        needsTablePresentationRefresh = false
        refreshScrollObservations()
        refreshViewportObservations()
        let prepared = preparesTableCellsOnViewportChange ? presentationSnapshot() : nil
        guard let layout, let visible = configuredVisibleRect() else {
            imagePipeline.leaveViewport()
            if !imagePixels.isEmpty { imagePixels = [:] }
            onVisibleRectChange?(nil)
            return
        }
        let snapshot = prepared ?? ViewerTablePresentation.project(
            layout: layout, owner: tablePresentationOwner, viewport: .known(visible)
        )
        updateVisibleImages(in: visible, snapshot: snapshot)
    }

    func mountedTablePresentation() -> ViewerTablePresentationSnapshot? {
        presentationSnapshot()
    }

    func tableCellGeometry(tableID: String, sourceIndex: Int) -> ViewerTableCellGeometry? {
        guard let layout,
              let table = ViewerTablePresentation.rootTables(in: layout).first(where: { $0.surface.identity == tableID }),
              let cell = table.surface.cell(sourceIndex: sourceIndex)
        else { return nil }
        return tableCellGeometry(cell, in: table)
    }

    func tableCellGeometry(_ cell: PreparedViewerTableCell, in table: ViewerTablePresentedTable) -> ViewerTableCellGeometry {
        ViewerTablePresentation.geometry(cell, in: table, owner: tablePresentationOwner)
    }

    func presentedTableCell(tableID: String, sourceIndex: Int) -> ViewerTablePresentedCell? {
        guard let table = presentationSnapshot()?.tables.first(where: { $0.surface.identity == tableID }),
              let cell = table.surface.cell(sourceIndex: sourceIndex)
        else { return nil }
        return ViewerTablePresentation.present(cell, in: table, owner: tablePresentationOwner)
    }

    func tableSelectionViewport() -> CGRect? {
        configuredVisibleRect()
    }

    private func isSelectedTableCell(_ cell: ViewerTablePresentedCell) -> Bool {
        cell.isRealTableCell(in: selectedTableCellSourceIndices[cell.surface.identity] ?? [])
    }

    func tableLogicalOffset(for identity: String) -> CGFloat {
        guard let surface = presentationSnapshot()?.tables.first(where: { $0.surface.identity == identity })?.surface
        else { return 0 }
        return tablePresentationOwner.logicalOffset(for: surface)
    }

    private func rootTable(_ identity: String, in snapshot: ViewerTablePresentationSnapshot) -> ViewerTablePresentedTable? {
        snapshot.tables.first { $0.parentScrollIdentity == nil && $0.surface.identity == identity }
    }

    private func tableContentOriginX(_ table: ViewerTablePresentedTable) -> CGFloat {
        table.bounds.minX - tablePresentationOwner.physicalOffset(for: table.surface)
    }

    func columnTrailingEdgeX(for edge: TableResizeEdge) -> CGFloat? {
        guard let snapshot = presentationSnapshot(),
              let table = rootTable(edge.tableID, in: snapshot),
              edge.column >= 0, edge.column < table.surface.layout.columnWidths.count
        else { return nil }
        let logical = table.surface.layout.columnWidths.prefix(edge.column + 1).reduce(CGFloat.zero, +)
        let origin = tableContentOriginX(table)
        return table.surface.direction == .rightToLeft
            ? origin + table.surface.bounds.width - logical
            : origin + logical
    }

    func tableChain(at point: CGPoint) -> [String] {
        guard let snapshot = presentationSnapshot(),
              let deepest = snapshot.tables.last(where: { $0.clip.contains(point) && $0.bounds.contains(point) })
        else { return [] }
        var chain: [String] = []
        var table: ViewerTablePresentedTable? = deepest
        while let current = table {
            chain.append(current.surface.scrollIdentity)
            table = current.parentScrollIdentity.flatMap { parent in
                snapshot.tables.last { $0.surface.scrollIdentity == parent }
            }
        }
        return chain
    }

    func tableScrollRange(in chain: [String]) -> (offset: CGFloat, maximum: CGFloat) {
        guard let snapshot = presentationSnapshot() else { return (0, 0) }
        return chain.reduce(into: (offset: CGFloat.zero, maximum: CGFloat.zero)) { range, identity in
            guard let surface = snapshot.tables.first(where: { $0.surface.scrollIdentity == identity })?.surface else { return }
            let maximum = max(0, surface.bounds.width - surface.hostViewportWidth)
            range.offset += min(maximum, max(0, tablePresentationOwner.physicalOffset(for: surface)))
            range.maximum += maximum
        }
    }

    @discardableResult
    func scrollTables(
        in chain: [String],
        by physicalDelta: CGFloat,
        physicalOverscroll: CGFloat = 0,
        overscrollIdentity: String? = nil
    ) -> CGFloat {
        guard physicalDelta.isFinite, physicalOverscroll.isFinite,
              physicalDelta != 0 || overscrollIdentity != nil,
              let snapshot = presentationSnapshot()
        else { return physicalDelta }
        let overscrollSurface = overscrollIdentity.flatMap { identity in
            snapshot.tables.first { $0.surface.scrollIdentity == identity }?.surface
        }
        let oldOverscrollOffset = overscrollSurface.map { tablePresentationOwner.physicalOffset(for: $0) }
        if let overscrollSurface { tablePresentationOwner.setPhysicalOverscroll(0, for: overscrollSurface) }
        var remaining = physicalDelta
        var changed = false
        for identity in chain where remaining != 0 {
            guard let surface = snapshot.tables.first(where: { $0.surface.scrollIdentity == identity })?.surface
            else { return remaining }
            let old = tablePresentationOwner.logicalOffset(for: surface)
            let direction: CGFloat = surface.direction == .rightToLeft ? 1 : -1
            tablePresentationOwner.setLogicalOffset(old + remaining * direction, for: surface)
            let consumed = (tablePresentationOwner.logicalOffset(for: surface) - old) / direction
            remaining -= consumed
            changed = changed || consumed != 0
        }
        if let overscrollSurface {
            tablePresentationOwner.setPhysicalOverscroll(physicalOverscroll, for: overscrollSurface)
            changed = changed || oldOverscrollOffset != tablePresentationOwner.physicalOffset(for: overscrollSurface)
        }
        if changed {
            invalidateTableLayers()
            updateSidecarInstrumentation()
            updateConfiguredImagesForVisibleWindow()
            onTableGeometryChanged?()
            setNeedsDisplay()
        }
        return remaining
    }

    @objc(setTableLogicalOffset:sourceIdentity:)
    public func setTableLogicalOffset(_ offset: CGFloat, sourceIdentity: String) {
        tableInteractionController?.cancelMotion()
        guard let layout,
              let surface = ViewerTablePresentation.surfaces(in: layout).first(where: { $0.identity == sourceIdentity })
        else { return }
        tablePresentationOwner.setLogicalOffset(offset, for: surface)
        invalidateTableLayers()
        updateSidecarInstrumentation()
        updateConfiguredImagesForVisibleWindow()
        onTableGeometryChanged?()
        setNeedsDisplay()
    }

    private func presentationSnapshot() -> ViewerTablePresentationSnapshot? {
        layout.map { ViewerTablePresentation.project(layout: $0, owner: tablePresentationOwner, viewport: presentationViewport()) }
    }

    private func presentationViewport() -> ViewerTablePresentationViewport {
        guard window != nil else {
            return preparesTableCellsOnViewportChange ? .known(.zero) : .unknown
        }
        guard !isHidden, alpha > 0 else { return .known(.zero) }
        guard let visible = configuredVisibleRect() else { return .known(.zero) }
        return .known(visible)
    }

    @objc public var errorDomain: String? { layout?.error?.domain }
    @objc public var errorCode: String? { layout?.error?.code }
    @objc public var errorMessage: String? { layout?.error?.message }

    @objc public func atomLayoutsJSON(origin: CGPoint) -> String {
        guard let layout else { return "[]" }
        let snapshot = ViewerTablePresentation.project(
            layout: layout,
            owner: tablePresentationOwner,
            viewport: presentationViewport()
        )
        let mountedLayouts = Set(snapshot.mountedCells.map { ObjectIdentifier($0.content) })
        let atoms: [[String: Any]] = snapshot.atoms.map { presented in
            let atom = presented.atom
            var value: [String: Any] = [
                "nodeType": atom.nodeType,
                "docPos": atom.docPos,
                "attrsJson": atom.attrsJSON,
                "x": presented.bounds.minX + origin.x,
                "y": presented.bounds.minY + origin.y,
                "width": atom.bounds.width,
                "height": atom.bounds.height
            ]
            guard presented.layout !== layout else { return value }
            let rawClip = presented.clip
            let clip = [rawClip.minX, rawClip.minY, rawClip.width, rawClip.height]
                .allSatisfy(\.isFinite)
                ? rawClip
                : CGRect(x: presented.bounds.minX, y: presented.bounds.minY, width: 0, height: 0)
            let translatedClip = clip.offsetBy(dx: origin.x, dy: origin.y)
            value["presentation"] = [
                "clip": [
                    "x": translatedClip.minX,
                    "y": translatedClip.minY,
                    "width": max(0, translatedClip.width),
                    "height": max(0, translatedClip.height)
                ],
                "candidate": mountedLayouts.contains(ObjectIdentifier(presented.layout))
            ]
            return value
        }
        guard let data = try? JSONSerialization.data(withJSONObject: atoms, options: [.sortedKeys]) else { return "[]" }
        return String(data: data, encoding: .utf8) ?? "[]"
    }

    /// The owner chooses its delivery channel (UIKit delegate or Fabric event).
    var onActivateInteraction: ((PreparedProseInteraction) -> Bool)?
    var onVisibleRectChange: ((CGRect?) -> Void)?
    @objc public weak var interactionDelegate: PreparedProseDrawingViewInteractionDelegate?
    @objc public var linkInteractionsEnabled = true {
        didSet {
            guard oldValue != linkInteractionsEnabled else { return }
            invalidateAccessibilityNodes()
        }
    }
    @objc public var inlineNodeInteractionsEnabled = false {
        didSet {
            guard oldValue != inlineNodeInteractionsEnabled else { return }
            invalidateAccessibilityNodes()
        }
    }
    private var accessibilityElementsByIndex: [Int: NSObject] = [:]
    private var accessibilityItemsCache: (generation: Int, items: [TableAccessibilityItem])?
    private enum AccessibilityAnnouncement {
        case structure
        case content(NSObject)
    }
    private var materializedAccessibilityStructure: [TableAccessibilityStructure] = []
    private var pendingAccessibilityAnnouncement: AccessibilityAnnouncement?
    private var accessibilityAnnouncementScheduled = false
    var accessibilityFocusProbe: (NSObject) -> Bool = { $0.accessibilityElementIsFocused() }
    var onAccessibilityLayoutChangedForTesting: ((Any?) -> Void)?
    var tableDocumentPosition: ((String) -> UInt32?)?
    var tableCellDocumentPosition: ((String, Int) -> UInt32?)?
    weak var tableAccessibilityEditing: TableAccessibilityEditing?
    weak var accessibilityRevealScrollView: UIScrollView?
    internal var materializedAccessibilityElementCountForTesting: Int { accessibilityElementsByIndex.count }

    private lazy var tapRecognizer: UITapGestureRecognizer = {
        let recognizer = UITapGestureRecognizer(target: self, action: #selector(handleTap(_:)))
        recognizer.cancelsTouchesInView = false
        return recognizer
    }()

    public override init(frame: CGRect) {
        imagePipeline = ViewerImagePipeline(policy: .default)
        super.init(frame: frame)
        configureDrawingView()
    }

    init(frame: CGRect, imagePipeline: ViewerImagePipeline) {
        self.imagePipeline = imagePipeline
        super.init(frame: frame)
        configureDrawingView()
    }

    private func configureDrawingView() {
        isAccessibilityElement = false
        addGestureRecognizer(tapRecognizer)
    }

    public override func didMoveToSuperview() {
        super.didMoveToSuperview()
        if isUserInteractionEnabled {
            installTableInteraction(on: superview)
        }
        updateConfiguredImagesForVisibleWindow()
    }

    public override func didMoveToWindow() {
        super.didMoveToWindow()
        if window == nil { tableInteractionController?.cancelMotion(); clearTableLayers() }
        if window == nil { codeHighlightingSession.cancel() } else { scheduleCodeHighlighting() }
        updateConfiguredImagesForVisibleWindow()
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("PreparedProseDrawingView does not support NSCoder") }

    func installTableInteraction(on host: UIView?) {
        tableInteractionController?.detach()
        tableInteractionController = host.map { TableInteractionController(host: $0, drawing: self) }
    }

    func cancelTableMotion() {
        tableInteractionController?.cancelMotion()
    }

    nonisolated static func saturatingAdd(_ left: Int, _ right: Int) -> Int {
        guard left <= Int.max - right else { return Int.max }
        return left + right
    }

    nonisolated static func saturatingMultiply(_ left: Int, _ right: Int) -> Int {
        guard left > 0, right > 0 else { return 0 }
        guard left <= Int.max / right else { return Int.max }
        return left * right
    }

    private func configuredVisibleRect() -> CGRect? {
        editorVisibleRectInWindow
    }

    private var ancestorScrollViews: [UIScrollView] {
        var scrollViews: [UIScrollView] = []
        var ancestor = superview
        while let view = ancestor {
            if let scrollView = view as? UIScrollView { scrollViews.append(scrollView) }
            ancestor = view.superview
        }
        return scrollViews
    }

    private func refreshScrollObservations() {
        let activeScrollViews = window == nil || preparesTableCellsOnViewportChange ? [] : ancestorScrollViews
        let nextIDs = activeScrollViews.map(ObjectIdentifier.init)
        guard nextIDs != observedScrollViewIDs else { return }
        scrollObservations.removeAll()
        observedScrollViewIDs = nextIDs
        scrollObservations = activeScrollViews.map { scrollView in
            scrollView.observe(\.contentOffset, options: [.new]) { [weak self] _, _ in
                self?.redrawIfVisibleRectLeftDrawnWindow()
                self?.updateConfiguredImagesForVisibleWindow()
                self?.onTableGeometryChanged?()
            }
        }
    }

    private func refreshViewportObservations() {
        var views: [UIView] = []
        if preparesTableCellsOnViewportChange, layout != nil {
            var current: UIView? = self
            while let view = current {
                views.append(view)
                current = view.superview
            }
        }
        let nextIDs = views.map(ObjectIdentifier.init)
        guard nextIDs != observedViewportViewIDs else { return }
        viewportObservations.removeAll()
        observedViewportViewIDs = nextIDs
        viewportObservations = views.flatMap { view in
            [
                view.observe(\.bounds, options: [.new]) { [weak self] _, _ in self?.tableViewportDidChange() },
                view.observe(\.frame, options: [.new]) { [weak self] _, _ in self?.tableViewportDidChange() },
                view.observe(\.center, options: [.new]) { [weak self] _, _ in self?.tableViewportDidChange() },
                view.observe(\.transform, options: [.new]) { [weak self] _, _ in self?.tableViewportDidChange() },
                view.observe(\.clipsToBounds, options: [.new]) { [weak self] _, _ in self?.tableViewportDidChange() },
                view.observe(\.isHidden, options: [.new]) { [weak self] _, _ in self?.tableViewportDidChange() },
                view.observe(\.alpha, options: [.new]) { [weak self] _, _ in self?.tableViewportDidChange() }
            ]
        }
    }

    private func tableViewportDidChange() {
        needsTablePresentationRefresh = true
        guard !isUpdatingTablePresentation else { return }
        redrawIfVisibleRectLeftDrawnWindow()
        updateConfiguredImagesForVisibleWindow()
        onTableGeometryChanged?()
    }

    private func redrawIfVisibleRectLeftDrawnWindow() {
        guard let visible = configuredVisibleRect(),
              drawnPresentationWindow?.contains(visible.insetBy(
                  dx: -visible.width * Self.redrawHysteresisViewports,
                  dy: -visible.height * Self.redrawHysteresisViewports
              )) != true
        else { return }
        setNeedsDisplay()
    }

    func interaction(at point: CGPoint) -> PreparedProseInteraction? {
        presentationSnapshot()?.interactions.first { interaction in
            (linkInteractionsEnabled || interaction.interaction.kind != .link) &&
                (inlineNodeInteractionsEnabled || interaction.interaction.kind != .inlineNode) &&
                interaction.rects.contains { $0.contains(point) } && interaction.clip.contains(point)
        }?.interaction
    }

    @objc private func handleTap(_ recognizer: UITapGestureRecognizer) {
        guard recognizer.state == .ended,
              let interaction = interaction(at: recognizer.location(in: self))
        else { return }
        _ = activate(interaction)
    }

    @discardableResult
    private func activate(_ interaction: PreparedProseInteraction) -> Bool {
        if let onActivateInteraction { return onActivateInteraction(interaction) }
        switch interaction.kind {
        case .link:
            guard linkInteractionsEnabled, let href = interaction.href else { return false }
            return interactionDelegate?.preparedProseDrawingView(self, didActivateLink: href, text: interaction.visibleText) ?? false
        case .mention:
            guard let docPos = interaction.docPos, let attrsJSON = interaction.attrsJSON else { return false }
            return interactionDelegate?.preparedProseDrawingView(
                self,
                didActivateMention: docPos,
                label: interaction.label,
                attrsJSON: attrsJSON
            ) ?? false
        case .inlineNode:
            guard inlineNodeInteractionsEnabled,
                  let nodeType = interaction.nodeType,
                  let docPos = interaction.docPos,
                  let attrsJSON = interaction.attrsJSON
            else { return false }
            return interactionDelegate?.preparedProseDrawingView(
                self,
                didActivateInlineNode: nodeType,
                docPos: docPos,
                text: interaction.label,
                attrsJSON: attrsJSON
            ) ?? false
        }
    }

    public override func accessibilityElementCount() -> Int { accessibilityItems.count }

    public override func accessibilityElement(at index: Int) -> Any? {
        let items = accessibilityItems
        guard items.indices.contains(index), layout != nil else { return nil }
        if let existing = accessibilityElementsByIndex[index] { return existing }
        let element: NSObject
        switch items[index] {
        case let .node(presented):
            element = PreparedProseDrawingAccessibilityElement(container: self, presented: presented)
        case let .table(table) where table.frame != nil:
            element = TableAccessibilityFrameElement(drawingView: self, source: .drawn(table))
        case let .table(table):
            element = TableAccessibilityTableElement(drawingView: self, table: table)
        case let .detachedFrame(frame):
            element = TableAccessibilityFrameElement(drawingView: self, source: .detached(frame))
        }
        accessibilityElementsByIndex[index] = element
        return element
    }

    public override func index(ofAccessibilityElement element: Any) -> Int {
        reconcileAccessibilityElementsIfNeeded()
        guard let element = element as? NSObject,
              let index = accessibilityElementsByIndex.first(where: { $0.value === element })?.key
        else { return NSNotFound }
        return index
    }

    func isLiveAccessibilityElement(_ element: NSObject) -> Bool {
        reconcileAccessibilityElementsIfNeeded()
        return layout != nil && accessibilityElementsByIndex.values.contains { $0 === element }
    }

    func reconcileAccessibilityElementsIfNeeded() {
        _ = accessibilityItems
    }

    private func refreshAccessibilityElement(_ element: NSObject, with item: TableAccessibilityItem) {
        switch (element, item) {
        case let (node as PreparedProseDrawingAccessibilityElement, .node(presented)):
            node.presented = presented
        case let (frame as TableAccessibilityFrameElement, .table(table)):
            frame.refresh(.drawn(table))
        case let (table as TableAccessibilityTableElement, .table(presented)):
            table.refresh(presented)
        case let (frame as TableAccessibilityFrameElement, .detachedFrame(detached)):
            frame.refresh(.detached(detached))
        default:
            break
        }
    }

    private func focusableAccessibilityElements() -> [NSObject] {
        accessibilityElementsByIndex.values.flatMap { element -> [NSObject] in
            (element as? TableAccessibilityTableElement)?.materializedElements ?? [element]
        }
    }

    private func reconcileAccessibilityElements(with items: [TableAccessibilityItem]) {
        let structure = TableAccessibility.structure(of: items)
        defer { materializedAccessibilityStructure = structure }
        guard !accessibilityElementsByIndex.isEmpty else { return }
        guard structure == materializedAccessibilityStructure else {
            accessibilityElementsByIndex.removeAll(keepingCapacity: true)
            if accessibilityAnnouncementScheduled { pendingAccessibilityAnnouncement = .structure }
            return
        }
        let before = focusableAccessibilityElements().map { ($0, $0.accessibilityLabel, $0.accessibilityValue) }
        for (index, element) in accessibilityElementsByIndex {
            refreshAccessibilityElement(element, with: items[index])
        }
        guard accessibilityAnnouncementScheduled, pendingAccessibilityAnnouncement == nil,
              let changed = before.first(where: { element, label, value in
                  accessibilityFocusProbe(element)
                      && (element.accessibilityLabel != label || element.accessibilityValue != value)
              })?.0
        else { return }
        pendingAccessibilityAnnouncement = .content(changed)
    }

    public override var accessibilityCustomRotors: [UIAccessibilityCustomRotor]? {
        get { [linkRotor] }
        set { }
    }

    private lazy var linkRotor = UIAccessibilityCustomRotor(systemType: .link) { [weak self] predicate in
        self?.linkRotorResult(predicate)
    }

    private func linkRotorResult(_ predicate: UIAccessibilityCustomRotorSearchPredicate) -> UIAccessibilityCustomRotorItemResult? {
        let targets: [NSObject] = (0..<accessibilityElementCount()).flatMap { index -> [NSObject] in
            switch accessibilityElement(at: index) {
            case let node as PreparedProseDrawingAccessibilityElement where node.presented.node.role == .link:
                return [node]
            case let table as TableAccessibilityTableElement:
                return table.table.cells.indices.filter { table.table.cells[$0].containsLink }
                    .compactMap(table.cellElement(at:))
            default:
                return []
            }
        }
        let current = predicate.currentItem.targetElement.flatMap { target in
            targets.firstIndex { $0 === (target as AnyObject) }
        }
        let next: Int
        switch (predicate.searchDirection, current) {
        case (.next, nil): next = 0
        case (.previous, nil): next = targets.count - 1
        case let (.next, index?): next = index + 1
        case let (.previous, index?): next = index - 1
        @unknown default: return nil
        }
        guard targets.indices.contains(next) else { return nil }
        return UIAccessibilityCustomRotorItemResult(targetElement: targets[next], targetRange: nil)
    }

    private var accessibilityItems: [TableAccessibilityItem] {
        if let cached = accessibilityItemsCache, cached.generation == accessibilityPresentationGeneration {
            return cached.items
        }
        var items: [TableAccessibilityItem] = []
        if let layout, let snapshot = presentationSnapshot() {
            items = TableAccessibility.items(
                root: layout, rootNodes: readableAccessibilityNodes(snapshot.accessibilityNodes).filter { $0.layout === layout },
                linksEnabled: linkInteractionsEnabled,
                inlineNodesPressable: inlineNodeInteractionsEnabled,
                detachedFrames: tableAccessibilityEditing?.detachedTableAccessibilityFrames() ?? [],
                tableDocumentPosition: tableDocumentPosition
            )
        }
        accessibilityItemsCache = (accessibilityPresentationGeneration, items)
        reconcileAccessibilityElements(with: items)
        return items
    }

    func invalidateTableAccessibility() {
        invalidateAccessibilityNodes()
    }

    func tableAccessibilityCell(tableID: String, sourceIndex: Int) -> TableAccessibilityCell? {
        accessibilityItems.lazy.compactMap { item -> TableAccessibilityCell? in
            guard case let .table(table) = item, table.identity == tableID,
                  let cell = table.surface.cell(sourceIndex: sourceIndex)
            else { return nil }
            return table.cellIndex(sourceIndex: cell.sourceIndex).map { table.cells[$0] }
        }.first
    }

    func accessibilityScreenFrame(_ rect: CGRect, clip: CGRect) -> CGRect {
        guard layout != nil else { return .zero }
        return accessibilityScreenRect(rect.intersection(clip), in: self)
    }

    func presentedRootTable(_ surface: ViewerTableSurface) -> ViewerTablePresentedTable? {
        layout.flatMap { ViewerTablePresentation.rootTables(in: $0).first { $0.surface === surface } }
    }

    func accessibilityCellGeometry(_ cell: TableAccessibilityCell) -> ViewerTableCellGeometry? {
        presentedRootTable(cell.surface).map {
            ViewerTablePresentation.geometry(cell.cell, in: $0, owner: tablePresentationOwner)
        }
    }

    func tableAccessibilityInteractions(for cell: TableAccessibilityCell) -> [ViewerTablePresentedAccessibilityNode] {
        guard cell.cell.accessibilitySummary.contains(where: { $0.interactionIndex != nil }),
              let table = presentedRootTable(cell.surface) else { return [] }
        let presented = ViewerTablePresentation.present(cell.cell, in: table, owner: tablePresentationOwner)
        return readableAccessibilityNodes(
            ViewerTablePresentation.contentAccessibilityNodes(of: presented, owner: tablePresentationOwner)
        ).filter { $0.node.interactionIndex != nil }
    }

    func revealTableAccessibilityCell(_ cell: TableAccessibilityCell) {
        guard let presented = accessibilityCellGeometry(cell) else { return }
        let visible = presented.bounds.intersection(presented.clip)
        if !visible.isNull, visible.width >= min(presented.bounds.width, presented.clip.width) {
            revealInEnclosingScrollView(presented.bounds)
            return
        }
        let surface = cell.surface
        let logical = surface.layout.columnWidths.prefix(cell.columns.location).reduce(CGFloat.zero, +)
        if tableLogicalOffset(for: surface.identity) != logical {
            setTableLogicalOffset(logical, sourceIdentity: surface.identity)
        }
        guard let revealed = accessibilityCellGeometry(cell) else { return }
        revealInEnclosingScrollView(revealed.bounds)
        let element = (0..<accessibilityElementCount()).lazy.compactMap { index in
            (self.accessibilityElement(at: index) as? TableAccessibilityTableElement)
                .flatMap { $0.table.identity == surface.identity ? $0.cellElement(sourceIndex: cell.sourceIndex) : nil }
        }.first
        UIAccessibility.post(notification: .layoutChanged, argument: element)
    }

    private func revealInEnclosingScrollView(_ rect: CGRect) {
        guard let scrollView = accessibilityRevealScrollView ?? ancestorScrollViews.first else { return }
        scrollView.scrollRectToVisible(convert(rect, to: scrollView), animated: false)
    }

    private func readableAccessibilityNodes(
        _ nodes: [ViewerTablePresentedAccessibilityNode]
    ) -> [ViewerTablePresentedAccessibilityNode] {
        nodes.compactMap { presented in
            guard presented.node.presence.isPresent(inlineNodesPressable: inlineNodeInteractionsEnabled) else { return nil }
            guard !linkInteractionsEnabled, presented.node.role == .link else { return presented }
            return ViewerTablePresentedAccessibilityNode(
                node: PreparedProseAccessibilityNode(
                    interactionIndex: nil,
                    role: .text,
                    label: presented.node.label,
                    rects: presented.rects,
                    sourceBlockIndex: presented.node.sourceBlockIndex,
                    presence: presented.node.presence
                ),
                sourceIdentity: presented.sourceIdentity,
                interactionSourceIdentity: nil,
                rects: presented.rects,
                clip: presented.clip,
                layout: presented.layout
            )
        }
    }

    fileprivate func accessibilityFrame(
        for node: ViewerTablePresentedAccessibilityNode
    ) -> CGRect {
        guard self.layout != nil else { return .zero }
        let rect = clippedAccessibilityRects(for: node).reduce(CGRect.null) { $0.union($1) }
        guard !rect.isNull, !rect.isEmpty else { return .zero }
        return accessibilityScreenFrame(rect, clip: .infinite)
    }

    fileprivate func accessibilityPath(
        for node: ViewerTablePresentedAccessibilityNode
    ) -> UIBezierPath? {
        let rects = clippedAccessibilityRects(for: node)
        guard self.layout != nil, let screen = window?.screen.coordinateSpace, !rects.isEmpty else { return nil }
        let path = UIBezierPath()
        for rect in rects {
            path.move(to: convert(CGPoint(x: rect.minX, y: rect.minY), to: screen))
            path.addLine(to: convert(CGPoint(x: rect.maxX, y: rect.minY), to: screen))
            path.addLine(to: convert(CGPoint(x: rect.maxX, y: rect.maxY), to: screen))
            path.addLine(to: convert(CGPoint(x: rect.minX, y: rect.maxY), to: screen))
            path.close()
        }
        return path
    }

    func activateAccessibilityNode(
        _ node: ViewerTablePresentedAccessibilityNode
    ) -> Bool {
        guard self.layout != nil,
              !clippedAccessibilityRects(for: node).isEmpty,
              let interactionIndex = node.node.interactionIndex,
              let interaction = node.layout.interactions[safe: interactionIndex]
        else { return false }
        return activate(interaction)
    }

    private func clippedAccessibilityRects(
        for node: ViewerTablePresentedAccessibilityNode
    ) -> [CGRect] {
        node.rects.compactMap { rect in
            let clipped = rect.intersection(node.clip)
            guard clipped.origin.x.isFinite, clipped.origin.y.isFinite,
                  clipped.width.isFinite, clipped.height.isFinite,
                  !clipped.isNull, !clipped.isEmpty
            else { return nil }
            return clipped
        }
    }

    private func invalidateAccessibilityNodes() {
        accessibilityPresentationGeneration &+= 1
        accessibilityItemsCache = nil
        guard window != nil else {
            accessibilityElementsByIndex.removeAll()
            return
        }
        guard !accessibilityElementsByIndex.isEmpty, !accessibilityAnnouncementScheduled else { return }
        accessibilityAnnouncementScheduled = true
        DispatchQueue.main.async { [weak self] in self?.announceAccessibilityChange() }
    }

    private func announceAccessibilityChange() {
        if window != nil { reconcileAccessibilityElementsIfNeeded() }
        let pending = pendingAccessibilityAnnouncement
        pendingAccessibilityAnnouncement = nil
        accessibilityAnnouncementScheduled = false
        guard window != nil, let announcement = pending else { return }
        let argument: Any?
        switch announcement {
        case .structure: argument = nil
        case let .content(element): argument = element
        }
        onAccessibilityLayoutChangedForTesting?(argument)
        UIAccessibility.post(notification: .layoutChanged, argument: argument)
    }

    /// Converts an artifact-top baseline to the flipped Core Graphics coordinate system.
    /// The view bounds, not the intrinsic artifact height, defines the flip origin.
    static func textPosition(
        baselineFromArtifactTop: CGFloat,
        in bounds: CGRect,
        artifactHeight _: CGFloat
    ) -> CGPoint {
        CGPoint(x: 0, y: bounds.height - baselineFromArtifactTop)
    }

    public override func draw(_ rect: CGRect) {
        let drawStarted = PreparedProseInstrumentation.now()
        guard let layout, let context = UIGraphicsGetCurrentContext(), !layout.blocks.isEmpty else { return }
        let viewport = presentationViewport()
        drawnPresentationWindow = viewport.window
        let snapshot = ViewerTablePresentation.project(layout: layout, owner: tablePresentationOwner, viewport: viewport)
        onMountedTableCellsDrawnForTesting?(snapshot.mountedCells.count)

        if usesEditAnchoredLayers {
            updateTableLayers(snapshot: snapshot)
        } else {
            paint(snapshot: snapshot, layout: layout, rect: rect, context: context)
        }
        PreparedProseInstrumentation.drew(drawStarted, visibleBlocks: snapshot.blocks.count)
    }

    private func paint(
        snapshot: ViewerTablePresentationSnapshot,
        layout: PreparedProseLayout,
        rect: CGRect,
        context: CGContext,
        excludedRect: CGRect? = nil
    ) {
        context.saveGState()
        defer { context.restoreGState() }
        if let content = layout.decorations.first, let box = content.styleBox {
            context.addPath(box.path(in: content.bounds).cgPath)
            context.clip()
        }
        let visibleCells = usesEditAnchoredLayers ? snapshot.mountedCells.filter { cell in
            let visible = cell.bounds.intersection(rect)
            return !visible.isNull && !visible.isEmpty && excludedRect?.contains(visible) != true
        } : snapshot.mountedCells
        let mountedLayoutIDs = Set(visibleCells.map { ObjectIdentifier($0.content) })
        let excludedLayoutID = excludedTableCellContentLayout.map(ObjectIdentifier.init)
        drawHierarchicalBackgrounds(snapshot, visibleCells: visibleCells, mountedLayoutIDs: mountedLayoutIDs, excludedLayoutID: excludedLayoutID, dirtyRect: rect, context: context)
        for remote in remoteTableCellSelections {
            for cell in visibleCells
                where cell.surface.identity == remote.tableID && cell.isRealTableCell(in: remote.sourceIndices) {
                fillTableCell(cell, color: remote.color, context: context)
            }
        }
        for cell in visibleCells where isSelectedTableCell(cell) {
            fillTableCell(cell, color: cell.surface.style.selectionColor, context: context)
        }
        if let target = tableCellDropTarget {
            for cell in visibleCells
                where cell.surface.identity == target.tableID && cell.isRealTableCell(in: [target.sourceIndex]) {
                fillTableCell(cell, color: cell.surface.style.selectionColor, context: context)
            }
        }
        context.saveGState()
        context.translateBy(x: 0, y: bounds.height)
        context.scaleBy(x: 1, y: -1)
        let scale = CGFloat(Double(bitPattern: layout.key.displayScaleBits))
        let visibleBlocks = snapshot.blocks.filter { presented in
            (presented.layout === layout || mountedLayoutIDs.contains(ObjectIdentifier(presented.layout))) &&
                ObjectIdentifier(presented.layout) != excludedLayoutID &&
                presented.block.bounds.offsetBy(dx: presented.origin.x, dy: presented.origin.y).intersects(rect)
        }
        // Keep paint phases global across the visible range: a nested code
        // background must never cover a quote border from an adjacent block.
        for presented in visibleBlocks {
            drawPresented(presented, context: context) { fragment in drawBackground(fragment, in: context) }
        }
        drawTableChromeBorders(visibleCells, context: context)
        for presented in visibleBlocks {
            drawPresented(presented, context: context) { fragment in drawBorderOrRule(fragment, in: context, scale: scale) }
        }
        for presented in visibleBlocks where presented.block.tableSurface?.layout.failure != nil {
            drawTableFailure(presented, context: context)
        }
        let attachmentsByBlock = Dictionary(
            uniqueKeysWithValues: snapshot.images.compactMap { image in
                image.block.map { (ObjectIdentifier($0), image.attachment) }
            }
        )
        for presented in visibleBlocks {
            let attachment = attachmentsByBlock[ObjectIdentifier(presented.block)]
            drawPresented(presented, context: context) { fragment in
                if presented.layout !== layout, fragment.kind == .text {
                    onTableRichFragmentDrawnForTesting?()
                }
                drawForeground(fragment, in: context, attachment: attachment)
            }
        }
        context.restoreGState()
        if let visible = configuredVisibleRect() {
            context.saveGState()
            context.clip(to: visible)
            for handle in selectionHandles(visibleIn: visible) {
                context.saveGState()
                context.clip(to: handle.clip)
                let radius = TableHandleMetrics.radius
                let circle = CGRect(
                    x: handle.center.x - radius,
                    y: handle.center.y - radius,
                    width: radius * 2,
                    height: radius * 2
                )
                context.setFillColor(handle.color.cgColor)
                context.fillEllipse(in: circle)
                context.restoreGState()
            }
            if let edge = activeTableResizeEdge,
               let table = rootTable(edge.tableID, in: snapshot),
               let x = columnTrailingEdgeX(for: edge) {
                context.saveGState()
                context.clip(to: table.clip)
                context.setFillColor(table.surface.style.resizeHandleColor.cgColor)
                context.fill(CGRect(
                    x: x - TableResizeMetrics.indicatorWidth / 2,
                    y: table.bounds.minY,
                    width: TableResizeMetrics.indicatorWidth,
                    height: table.bounds.height
                ))
                context.restoreGState()
            }
            context.restoreGState()
        }
    }

    private func alignedTableLayerRect(_ rect: CGRect, scale: CGFloat) -> CGRect {
        guard !rect.isNull, !rect.isEmpty else { return rect }
        let minX = ((rect.minX - bounds.minX) * scale).rounded()
        let maxX = ((rect.maxX - bounds.minX) * scale).rounded()
        let minY = ((rect.minY - bounds.minY) * scale).rounded()
        let maxY = ((rect.maxY - bounds.minY) * scale).rounded()
        return CGRect(
            x: bounds.minX + minX / scale,
            y: bounds.minY + minY / scale,
            width: (maxX - minX) / scale,
            height: (maxY - minY) / scale
        )
    }

    private func recordTableLayer(
        _ target: CALayer,
        name: TableLayerName,
        rect proposedRect: CGRect,
        excluding excluded: CGRect? = nil,
        snapshot: ViewerTablePresentationSnapshot,
        layout: PreparedProseLayout
    ) {
        let scale = CGFloat(Double(bitPattern: layout.key.displayScaleBits))
        let rect = alignedTableLayerRect(proposedRect, scale: scale)
        let excluded = excluded.map { alignedTableLayerRect($0, scale: scale) }
        guard !rect.isNull, !rect.isEmpty else {
            target.isHidden = true
            target.contents = nil
            return
        }
        let format = UIGraphicsImageRendererFormat()
        format.scale = scale
        format.opaque = false
        let image = UIGraphicsImageRenderer(bounds: rect, format: format).image { renderer in
            let context = renderer.cgContext
            context.clip(to: rect)
            if let excluded, rect.intersects(excluded) {
                context.addRect(rect)
                context.addRect(excluded.intersection(rect))
                context.clip(using: .evenOdd)
            }
            paint(snapshot: snapshot, layout: layout, rect: rect, context: context, excludedRect: excluded)
        }
        target.contentsScale = scale
        target.contents = image.cgImage
        target.frame = rect
        target.isHidden = false
        layerRedrawsForTesting[name.rawValue, default: 0] += 1
    }

    private func boundCellChrome(_ presented: ViewerTablePresentedCell, layout: PreparedProseLayout) -> BoundCellChrome? {
        guard excludedTableCellContentLayout === presented.content, presented.cell.isPositionFree,
              presented.surface.layout.failure == nil, layout.decorations.isEmpty,
              layout.blocks.count == 1, let block = layout.blocks.first,
              block.tableSurface === presented.surface, block.fragments.isEmpty,
              block.atomSlot == nil, block.imageAttachment == nil,
              selectedTableCellSourceIndices.isEmpty, selectedTableCellEndpoints == nil,
              remoteTableCellSelections.isEmpty, tableCellDropTarget == nil, activeTableResizeEdge == nil
        else { return nil }
        let cell = presented.cell
        let style = presented.surface.style
        return BoundCellChrome(
            row: cell.row,
            column: cell.column,
            rowspan: cell.rowspan,
            colspan: cell.colspan,
            isHeader: cell.isHeader,
            attributesKey: cell.attributesKey,
            clip: presented.clip,
            drawingBounds: bounds,
            displayScaleBits: layout.key.displayScaleBits,
            borderWidth: style.borderWidth,
            borderColor: style.borderColor.resolvedColor(with: traitCollection),
            headerBackgroundColor: style.headerBackgroundColor.resolvedColor(with: traitCollection)
        )
    }

    private func updateTableLayers(snapshot: ViewerTablePresentationSnapshot) {
        guard let layout else { clearTableLayers(); return }
        let window = configuredVisibleRect() ?? bounds
        guard !window.isEmpty, !window.isNull else { clearTableLayers(); return }
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        defer { CATransaction.commit() }
        for child in tableLayers where child.superlayer !== layer { layer.addSublayer(child) }
        layer.masksToBounds = true
        let presented = tableLayerCell.flatMap { binding in
            snapshot.tables.first { $0.surface.identity == binding.tableID }.flatMap { table in
                table.surface.cell(sourceIndex: binding.sourceIndex).map {
                    ViewerTablePresentation.present($0, in: table, owner: tablePresentationOwner)
                }
            }
        }
        guard let binding = tableLayerCell, let presented else {
            if tableLayerState?.cell != nil || tableLayerState?.window != window ||
                tableLayerState?.revision != tableLayerRevision || tableLayerState?.appearance != tableLayerAppearance {
                clearTableLayers()
                recordTableLayer(aboveLayer, name: .above, rect: window, snapshot: snapshot, layout: layout)
            }
            tableLayerState = TableLayerState(
                cell: nil,
                window: window,
                frame: .zero,
                row: .zero,
                rowOffsets: [],
                revision: tableLayerRevision,
                appearance: tableLayerAppearance,
                excludesContent: false,
                chrome: nil
            )
            return
        }
        let frame = presented.bounds
        var firstRow = presented.cell.row
        var lastRow = firstRow + presented.cell.rowspan
        let cells = snapshot.mountedCells.filter { $0.surface.identity == binding.tableID }
        while true {
            let previous = firstRow..<lastRow
            for cell in cells where cell.cell.row < lastRow && cell.cell.row + cell.cell.rowspan > firstRow {
                firstRow = min(firstRow, cell.cell.row)
                lastRow = max(lastRow, cell.cell.row + cell.cell.rowspan)
            }
            if previous == firstRow..<lastRow { break }
        }
        let offsets = presented.surface.layout.rowOffsets
        let originY = frame.minY - offsets[presented.cell.row]
        let row = CGRect(
            x: window.minX,
            y: originY + offsets[firstRow],
            width: window.width,
            height: offsets[lastRow] - offsets[firstRow]
        )
        let rowOffsets = offsets[firstRow...lastRow].map { $0 - offsets[firstRow] }
        let old = tableLayerState
        let excludesContent = excludedTableCellContentLayout === presented.content
        let chrome = boundCellChrome(presented, layout: layout)
        let unchangedChrome = chrome != nil && old?.chrome == chrome && old?.row == row && old?.rowOffsets == rowOffsets
        let changedRevision = old?.revision != tableLayerRevision
        let changesAreBoundCellOnly = tableLayerChanges.map { changes in
            !changes.fullReset && changes.replacedTables.isEmpty && changes.removedTables.isEmpty &&
                changes.changedCells.allSatisfy { key, cells in
                    key == binding.tableID && cells.isSubset(of: IndexSet(integer: binding.sourceIndex))
                }
        } ?? false
        let reusable = old?.cell == binding && old?.window == window &&
            old?.appearance == tableLayerAppearance && old?.row.minY == row.minY &&
            old?.frame.minX == frame.minX && old?.frame.width == frame.width &&
            (!changedRevision || changesAreBoundCellOnly)
        let belowRect = CGRect(
            x: window.minX,
            y: max(row.maxY, window.minY),
            width: window.width,
            height: max(0, window.maxY - max(row.maxY, window.minY))
        )
        if !reusable {
            clearTableLayers()
            recordTableLayer(
                aboveLayer,
                name: .above,
                rect: CGRect(
                    x: window.minX,
                    y: window.minY,
                    width: window.width,
                    height: max(0, min(row.minY, window.maxY) - window.minY)
                ),
                snapshot: snapshot,
                layout: layout
            )
            recordTableLayer(belowLayer, name: .below, rect: belowRect, snapshot: snapshot, layout: layout)
        } else if let old, old.row.height != row.height {
            let delta = row.height - old.row.height
            let scale = CGFloat(Double(bitPattern: layout.key.displayScaleBits))
            let rasterDelta = (delta * scale).rounded() / scale
            let fractionalTranslation = abs(delta - rasterDelta) > max(row.maxY.ulp, old.row.maxY.ulp)
            belowLayer.position.y += rasterDelta
            let required = alignedTableLayerRect(belowRect, scale: scale)
            let coverage = alignedTableLayerRect(belowLayer.frame, scale: scale)
            if fractionalTranslation || coverage.minY > required.minY || coverage.maxY < required.maxY {
                recordTableLayer(belowLayer, name: .below, rect: belowRect, snapshot: snapshot, layout: layout)
            }
        }
        if !reusable || old?.rowOffsets != rowOffsets {
            recordTableLayer(
                boundRowLayer,
                name: .boundRow,
                rect: row.intersection(window),
                excluding: frame,
                snapshot: snapshot,
                layout: layout
            )
        }
        if !reusable || old?.frame != frame || old?.excludesContent != excludesContent || old?.chrome != chrome ||
            old?.row != row || old?.rowOffsets != rowOffsets || (changedRevision && !unchangedChrome) {
            recordTableLayer(
                boundCellLayer,
                name: .boundCell,
                rect: frame.intersection(window),
                snapshot: snapshot,
                layout: layout
            )
        }
        tableLayerState = TableLayerState(
            cell: binding,
            window: window,
            frame: frame,
            row: row,
            rowOffsets: rowOffsets,
            revision: tableLayerRevision,
            appearance: tableLayerAppearance,
            excludesContent: excludesContent,
            chrome: chrome
        )
    }

    private func fillTableCell(_ cell: ViewerTablePresentedCell, color: UIColor, context: CGContext) {
        guard !cell.clip.isNull, !cell.clip.isEmpty else { return }
        context.saveGState()
        context.clip(to: cell.clip)
        context.setFillColor(color.cgColor)
        context.fill(cell.bounds)
        context.restoreGState()
    }

    private func drawTableFailure(_ presented: ViewerTablePresentedBlock, context: CGContext) {
        guard !presented.clip.isNull, !presented.clip.isEmpty,
              let tableBounds = presented.block.tableBounds else { return }
        context.saveGState()
        context.clip(to: flipped(presented.clip))
        context.translateBy(x: presented.origin.x, y: -presented.origin.y)
        let rect = CGRect(x: tableBounds.minX, y: bounds.height - tableBounds.maxY, width: tableBounds.width, height: tableBounds.height)
        context.setFillColor(UIColor.systemRed.withAlphaComponent(0.18).cgColor)
        context.fill(rect)
        context.setStrokeColor(UIColor.systemRed.cgColor)
        context.setLineWidth(1)
        context.stroke(rect)
        context.restoreGState()
    }

    private func drawHierarchicalBackgrounds(
        _ snapshot: ViewerTablePresentationSnapshot,
        visibleCells: [ViewerTablePresentedCell],
        mountedLayoutIDs: Set<ObjectIdentifier>,
        excludedLayoutID: ObjectIdentifier?,
        dirtyRect: CGRect,
        context: CGContext
    ) {
        let layouts = Dictionary(uniqueKeysWithValues: snapshot.layouts.map { (ObjectIdentifier($0.layout), $0) })
        let blocks = Dictionary(grouping: snapshot.blocks, by: { ObjectIdentifier($0.layout) })
        let cells = Dictionary(grouping: visibleCells, by: { ObjectIdentifier($0.surface) })

        enum BackgroundStep {
            case layout(ViewerTablePresentedLayout)
            case surface(ViewerTableSurface)
        }

        guard let root = snapshot.layouts.first else { return }
        var pending: [BackgroundStep] = [.layout(root)]
        while let step = pending.popLast() {
            switch step {
            case let .layout(presented):
                guard !presented.clip.isNull, !presented.clip.isEmpty else { continue }
                if ObjectIdentifier(presented.layout) != excludedLayoutID {
                    context.saveGState()
                    context.clip(to: presented.clip)
                    context.translateBy(x: presented.origin.x, y: presented.origin.y)
                    for fragment in presented.layout.decorations {
                        guard fragment.bounds.offsetBy(dx: presented.origin.x, dy: presented.origin.y).intersects(dirtyRect) else { continue }
                        fragment.styleBox?.draw(in: fragment.bounds, context: context)
                    }
                    context.restoreGState()
                }
                let surfaces = (blocks[ObjectIdentifier(presented.layout)] ?? []).compactMap(\.block.tableSurface)
                pending.append(contentsOf: surfaces.reversed().map(BackgroundStep.surface))
            case let .surface(surface):
                let surfaceCells = cells[ObjectIdentifier(surface)] ?? []
                context.saveGState()
                context.setFillColor(surface.style.headerBackgroundColor.resolvedColor(with: traitCollection).cgColor)
                for cell in surfaceCells where cell.cell.isHeader {
                    let rect = cell.bounds.intersection(cell.clip)
                    guard !rect.isNull, !rect.isEmpty else { continue }
                    context.addRect(rect)
                }
                // One fill keeps shared fractional edges opaque during scrolling.
                context.fillPath()
                context.restoreGState()
                let children = surfaceCells.compactMap { cell -> ViewerTablePresentedLayout? in
                    guard mountedLayoutIDs.contains(ObjectIdentifier(cell.content)) else { return nil }
                    return layouts[ObjectIdentifier(cell.content)]
                }
                pending.append(contentsOf: children.reversed().map(BackgroundStep.layout))
            }
        }
    }

    private func drawTableChromeBorders(_ cells: [ViewerTablePresentedCell], context: CGContext) {
        for cell in cells where !cell.clip.isNull && !cell.clip.isEmpty {
            onTableChromeDrawnForTesting?(cell.sourceIndex)
        }
        let groups = Dictionary(grouping: cells, by: { ObjectIdentifier($0.surface) })
        var paintedSurfaces = Set<ObjectIdentifier>()
        for cell in cells {
            let identity = ObjectIdentifier(cell.surface)
            guard let surfaceCells = groups[identity], paintedSurfaces.insert(identity).inserted else { continue }
            var index = 0
            while index < surfaceCells.count {
                let first = surfaceCells[index]
                let path = CGMutablePath()
                repeat {
                    let cell = surfaceCells[index]
                    index += 1
                    guard !cell.clip.isNull, !cell.clip.isEmpty else { continue }
                    let width = cell.surface.style.borderWidth
                    guard width > 0 else { continue }
                    let half = width / 2
                    let startsColumn = cell.cell.column == 0
                    let endsColumn = cell.cell.column + cell.cell.colspan == cell.surface.layout.columnWidths.count
                    let rtl = cell.surface.direction == .rightToLeft
                    let bounds = cell.bounds
                    let left = min(bounds.width, (rtl ? endsColumn : startsColumn) ? width : half)
                    let right = min(bounds.width, (rtl ? startsColumn : endsColumn) ? width : half)
                    let top = min(bounds.height, cell.cell.row == 0 ? width : half)
                    let bottom = min(bounds.height,
                        cell.cell.row + cell.cell.rowspan == cell.surface.layout.rowOffsets.count - 1 ? width : half)
                    path.addRects([
                        flipped(CGRect(x: bounds.minX, y: bounds.minY, width: left, height: bounds.height)),
                        flipped(CGRect(x: bounds.maxX - right, y: bounds.minY, width: right, height: bounds.height)),
                        flipped(CGRect(x: bounds.minX, y: bounds.minY, width: bounds.width, height: top)),
                        flipped(CGRect(x: bounds.minX, y: bounds.maxY - bottom, width: bounds.width, height: bottom))
                    ])
                } while index < surfaceCells.count && surfaceCells[index].clip == first.clip
                guard !path.isEmpty else { continue }
                context.saveGState()
                context.clip(to: flipped(first.clip))
                context.setFillColor(first.surface.style.borderColor.cgColor)
                context.addPath(path)
                // One fill keeps shared fractional edges and translucent junctions continuous.
                context.fillPath()
                context.restoreGState()
            }
        }
    }

    private func flipped(_ rect: CGRect) -> CGRect {
        CGRect(x: rect.minX, y: bounds.height - rect.maxY, width: rect.width, height: rect.height)
    }

    private func drawPresented(
        _ presented: ViewerTablePresentedBlock,
        context: CGContext,
        draw: (PreparedProseFragment) -> Void
    ) {
        guard !presented.clip.isNull, !presented.clip.isEmpty else { return }
        context.saveGState()
        context.clip(to: flipped(presented.clip))
        context.translateBy(x: presented.origin.x, y: -presented.origin.y)
        presented.block.fragments.forEach(draw)
        context.restoreGState()
    }

    private func drawingRect(for fragment: PreparedProseFragment) -> CGRect {
        CGRect(
            x: fragment.bounds.minX,
            y: bounds.height - fragment.bounds.maxY,
            width: fragment.bounds.width,
            height: fragment.bounds.height
        )
    }

    private func drawBackground(_ fragment: PreparedProseFragment, in context: CGContext) {
        guard fragment.kind == .background || fragment.kind == .atom || fragment.kind == .image || fragment.kind == .inlineNode else { return }
        let rect = drawingRect(for: fragment)
        if let box = fragment.styleBox {
            context.saveGState()
            context.translateBy(x: 0, y: bounds.height)
            context.scaleBy(x: 1, y: -1)
            if let piece = fragment.inlineNodePiece {
                box.drawSliced(piece, in: context)
            } else {
                box.draw(in: fragment.bounds, context: context)
            }
            context.restoreGState()
            return
        }
        context.setFillColor(fragment.color ?? UIColor.clear.cgColor)
        context.addPath(UIBezierPath(roundedRect: rect, cornerRadius: fragment.cornerRadius).cgPath)
        context.drawPath(using: .fill)
    }

    private func drawBorderOrRule(_ fragment: PreparedProseFragment, in context: CGContext, scale: CGFloat) {
        let rect = drawingRect(for: fragment)
        switch fragment.kind {
        case .border:
            context.setFillColor(fragment.color ?? UIColor.clear.cgColor)
            context.fill(rect)
        case .rule:
            let unit = scale.isFinite && scale > 0 ? 1 / scale : 1
            let alignedY = (rect.minY / unit).rounded() * unit
            context.setFillColor(fragment.color ?? UIColor.clear.cgColor)
            context.fill(CGRect(x: rect.minX, y: alignedY, width: rect.width, height: max(unit, rect.height)))
        case .atom where fragment.strokeWidth > 0:
            context.setStrokeColor(fragment.borderColor ?? fragment.color ?? UIColor.clear.cgColor)
            context.setLineWidth(fragment.strokeWidth)
            let inset = fragment.strokeWidth / 2
            context.addPath(
                UIBezierPath(
                    roundedRect: rect.insetBy(dx: inset, dy: inset),
                    cornerRadius: max(0, fragment.cornerRadius - inset)
                ).cgPath
            )
            context.drawPath(using: .stroke)
        default:
            break
        }
    }

    private func drawForeground(_ fragment: PreparedProseFragment, in context: CGContext, attachment presentedAttachment: ViewerImageAttachment? = nil) {
        let rect = CGRect(
            x: fragment.bounds.minX,
            y: bounds.height - fragment.bounds.maxY,
            width: fragment.bounds.width,
            height: fragment.bounds.height
        )
        switch fragment.kind {
        case .text:
            guard let line = fragment.line else { return }
            context.textPosition = CGPoint(x: fragment.origin.x, y: bounds.height - fragment.origin.y)
            CTLineDraw(line, context)
        case .atom:
            guard let line = fragment.line else { return }
            context.textPosition = CGPoint(x: fragment.origin.x, y: bounds.height - fragment.origin.y)
            CTLineDraw(line, context)
        case .image:
            guard let attachment = presentedAttachment ?? layout?.imageAttachments.first(where: { $0.bounds == fragment.bounds }),
                  let image = imagePixels[attachment.id] else { return }
            context.saveGState()
            context.translateBy(x: rect.minX, y: rect.maxY)
            context.scaleBy(x: 1, y: -1)
            let localBounds = CGRect(origin: .zero, size: rect.size)
            if let box = fragment.styleBox {
                context.addPath(box.path(in: localBounds, inner: true).cgPath)
                context.clip()
                context.clip(to: localBounds.inset(by: box.inset))
                image.draw(in: box.imageRect(image.size, in: localBounds))
            } else { image.draw(in: localBounds) }
            context.restoreGState()
        case .marker:
            if fragment.label == "•", fragment.line == nil {
                context.setFillColor(fragment.color ?? UIColor.label.cgColor)
                context.fillEllipse(in: rect)
            } else if let line = fragment.line {
                context.textPosition = CGPoint(x: fragment.origin.x, y: bounds.height - fragment.origin.y)
                CTLineDraw(line, context)
            } else if let box = fragment.styleBox {
                context.saveGState()
                context.translateBy(x: 0, y: bounds.height)
                context.scaleBy(x: 1, y: -1)
                EditorStyleSheet.drawCheckbox(box, in: fragment.bounds, checked: fragment.checked, context: context)
                context.restoreGState()
            } else {
                drawTaskMarker(in: rect, checked: fragment.checked, color: UIColor(cgColor: fragment.color ?? UIColor.label.cgColor))
            }
        case .strike:
            context.setFillColor(fragment.color ?? UIColor.clear.cgColor)
            context.addPath(UIBezierPath(roundedRect: rect, cornerRadius: fragment.cornerRadius).cgPath)
            context.fillPath()
        case .background, .border, .rule, .inlineNode:
            break
        }
    }

    private func drawTaskMarker(in rect: CGRect, checked: Bool, color: UIColor) {
        let inset = max(1, rect.height * 0.2)
        let box = CGRect(x: rect.minX + inset, y: rect.minY + inset, width: rect.height - inset * 2, height: rect.height - inset * 2)
        let path = UIBezierPath(roundedRect: box, cornerRadius: box.width * 0.2)
        color.setStroke()
        path.lineWidth = max(1, box.width * 0.1)
        path.stroke()
        guard checked else { return }
        let check = UIBezierPath()
        check.move(to: CGPoint(x: box.minX + box.width * 0.2, y: box.midY))
        check.addLine(to: CGPoint(x: box.minX + box.width * 0.43, y: box.maxY - box.height * 0.2))
        check.addLine(to: CGPoint(x: box.maxX - box.width * 0.16, y: box.minY + box.height * 0.2))
        check.lineCapStyle = .round
        check.lineJoinStyle = .round
        check.lineWidth = max(1.4, box.width * 0.12)
        color.setStroke()
        check.stroke()
    }
}

private final class PreparedProseDrawingAccessibilityElement: UIAccessibilityElement {
    weak var drawingView: PreparedProseDrawingView?
    var presented: ViewerTablePresentedAccessibilityNode

    init(container: PreparedProseDrawingView, presented: ViewerTablePresentedAccessibilityNode) {
        drawingView = container
        self.presented = presented
        super.init(accessibilityContainer: container)
    }

    private var isCurrent: Bool { drawingView?.isLiveAccessibilityElement(self) == true }

    override var accessibilityLabel: String? {
        get {
            drawingView?.reconcileAccessibilityElementsIfNeeded()
            return presented.node.label
        }
        set { }
    }
    override var accessibilityTraits: UIAccessibilityTraits {
        get {
            switch presented.node.role {
            case .text, .separator:
                return .staticText
            case .heading:
                return [.staticText, .header]
            case .link:
                return .link
            case .mention, .inlineNode:
                return .button
            case .image:
                return .image
            }
        }
        set { }
    }
    override var accessibilityFrame: CGRect {
        get {
            guard isCurrent, let drawingView else { return .zero }
            return drawingView.accessibilityFrame(for: presented)
        }
        set { }
    }
    override var accessibilityPath: UIBezierPath? {
        get {
            guard isCurrent, let drawingView else { return nil }
            return drawingView.accessibilityPath(for: presented)
        }
        set { }
    }
    override func accessibilityActivate() -> Bool {
        guard isCurrent, let drawingView else { return false }
        return drawingView.activateAccessibilityNode(presented)
    }
}

private extension Array {
    subscript(safe index: Int) -> Element? { indices.contains(index) ? self[index] : nil }
}
