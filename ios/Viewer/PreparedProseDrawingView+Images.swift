import UIKit

/// Mapping/reference overhead only. Decoded image allocations are owned and
/// accounted for by the shared native image cache.
internal enum PreparedProseImagePixelMapAccounting {
    static let mapRetainedBytes = 48
    static let entryRetainedBytes = 48

    static func retainedBytes(entryCount: Int) -> Int {
        guard entryCount > 0 else { return 0 }
        return PreparedProseDrawingView.saturatingAdd(
            mapRetainedBytes,
            PreparedProseDrawingView.saturatingMultiply(entryCount, entryRetainedBytes)
        )
    }
}

extension PreparedProseDrawingView {
    @objc public static let imageMetadataDidResolve = Notification.Name("com.apollohg.editor.viewer.imageMetadataDidResolve")
    @objc public static let imageResourceDidFail = Notification.Name("com.apollohg.editor.viewer.imageResourceDidFail")

    /// This map owns only mapping/reference overhead. The shared native image
    /// cache is the sole owner charged for a decoded CGImage allocation.
    internal var retainedImagePixelsBytesForTesting: Int {
        PreparedProseImagePixelMapAccounting.retainedBytes(entryCount: imagePixels.count)
    }

    @objc(configureImagesWithGeneration:imagesEnabled:policyJSON:)
    public func configureImages(generation: String, imagesEnabled: Bool, policyJSON: String?) {
        configureImages(generation: generation, imagesEnabled: imagesEnabled, policy: ImageLoadingPolicy.from(json: policyJSON))
    }

    func configureImages(generation: String, imagesEnabled: Bool, policy: ImageLoadingPolicy, owner: RenderImageLoadOwner? = nil) {
        if let owner { imagePipeline.bind(owner: owner) }
        imagePipeline.onPixels = { [weak self] attachment, image in self?.imagePixels[attachment.id] = image }
        imagePipeline.onIntrinsicMetadata = { [weak self] attachment, size in
            guard let self, self.imagePipeline.acceptsCompletion(generation: generation) else { return }
            self.onImageIntrinsicMetadata?(attachment, size)
            guard self.imageRevisions.recordIntrinsicSize(size, for: attachment.id, ordinal: attachment.ordinal, declaredSize: attachment.declaredSize)
            else { return }
            NotificationCenter.default.post(
                name: Self.imageMetadataDidResolve,
                object: self,
                userInfo: ["generation": generation, "revision": self.imageRevisions.revision]
            )
        }
        imagePipeline.onResourceFailure = { [weak self] attachment in
            guard let self,
                  self.imagePipeline.acceptsCompletion(generation: generation),
                  self.imageRevisions.recordResourceFailure(for: attachment.ordinal)
            else { return }
            NotificationCenter.default.post(
                name: Self.imageResourceDidFail,
                object: self,
                userInfo: ["generation": generation, "attachment": attachment.id]
            )
        }
        imagePipeline.begin(
            generation: generation,
            imagesEnabled: imagesEnabled,
            policy: policy
        )
        imageRevisions.admit(attachmentCount: layout?.imageAttachments.count ?? 0)
    }

    /// Phase one of Fabric setup: semantic props/state have been accepted but
    /// no mounted artifact exists yet. This clears active intrinsic fallback
    /// before measurement/preparation and phase two only binds ordinals.
    @objc(beginSemanticImageGeneration:)
    public func beginSemanticImageGeneration(_ generation: String) {
        guard imageRevisions.beginSemanticGeneration(generation) else { return }
        cancelConfiguredImages()
    }

    func updateVisibleImages(in visible: CGRect, snapshot: ViewerTablePresentationSnapshot) {
        let attachments: [ViewerImageAttachment] = snapshot.images.compactMap { image in
            let bounds = image.bounds.intersection(image.clip)
            guard !bounds.isNull, !bounds.isEmpty else { return nil }
            return ViewerImageAttachment(
                ordinal: image.attachment.ordinal,
                id: image.attachment.id,
                source: image.attachment.source,
                bounds: bounds,
                declaredSize: image.attachment.declaredSize
            )
        }
        let retainedIDs = imagePipeline.updateVisibleRect(visible, attachments: attachments)
        onVisibleRectChange?(visible)
        guard imagePixels.keys.contains(where: { !retainedIDs.contains($0) }) else { return }
        imagePixels = imagePixels.filter { retainedIDs.contains($0.key) }
    }

    @objc public func cancelConfiguredImages() {
        imagePipeline.cancel()
        imagePixels = [:]
    }

    /// A semantic prop replacement starts a new source-qualified publication
    /// generation. Attachment-revision replacements deliberately do not call
    /// this: they are the one reflow being deduplicated.
    @objc public func resetIntrinsicImagePublication() {
        imageRevisions.reset()
    }
}
