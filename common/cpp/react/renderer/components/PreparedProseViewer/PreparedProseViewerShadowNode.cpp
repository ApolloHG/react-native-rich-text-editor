#include "PreparedProseViewerShadowNode.h"

#include <react/renderer/core/LayoutContext.h>

#include <cmath>
#include <atomic>
#include <limits>
#include <optional>

namespace facebook::react {

namespace {

bool HasRepresentablePhysicalWidth(Float width, Float scale) {
  if (!std::isfinite(width) || width <= 0 || !std::isfinite(scale) ||
      scale <= 0) {
    return false;
  }
  const double physicalWidth = static_cast<double>(width) * static_cast<double>(scale);
  if (!std::isfinite(physicalWidth) || physicalWidth <= 0) {
    return false;
  }
  const double roundedWidth = std::round(physicalWidth);
  const double largestConvertible = std::nextafter(
      static_cast<double>(std::numeric_limits<long long>::max()), 0.0);
  return std::isfinite(roundedWidth) && roundedWidth > 0 &&
      roundedWidth <= largestConvertible;
}

std::optional<int32_t> CheckedPhysicalPixel(
    Float value,
    Float scale,
    bool allowZero) {
  if (!std::isfinite(value) || !std::isfinite(scale) || scale <= 0) {
    return std::nullopt;
  }
  const auto physical = std::round(
      static_cast<double>(value) * static_cast<double>(scale));
  if (!std::isfinite(physical) || (!allowZero && physical <= 0) ||
      physical < static_cast<double>(std::numeric_limits<int32_t>::min()) ||
      physical > static_cast<double>(std::numeric_limits<int32_t>::max())) {
    return std::nullopt;
  }
  return static_cast<int32_t>(physical);
}

uint64_t NextFabricLeaseHandle() {
  // The Android JNI contract is a signed jlong.  Stop rather than wrapping:
  // aliasing a still-live owner would be worse than declining a theoretical
  // 9e18th viewer incarnation.
  static std::atomic<int64_t> next{0};
  for (;;) {
    auto current = next.load(std::memory_order_relaxed);
    if (current < 0 || current == std::numeric_limits<int64_t>::max()) {
      return 0;
    }
    // compare_exchange_weak writes the observed value back to `current` on a
    // collision. Restart from that value: falling through after a failed
    // zero-to-one race would hand the losing family an invalid zero handle.
    if (next.compare_exchange_weak(
            current, current + 1, std::memory_order_relaxed,
            std::memory_order_relaxed)) {
      return static_cast<uint64_t>(current + 1);
    }
  }
}

} // namespace

extern const char PreparedProseViewerComponentName[] = "PreparedProseViewer";

ShadowNodeTraits PreparedProseViewerShadowNode::BaseTraits() {
  auto traits = ConcreteViewShadowNode::BaseTraits();
  traits.set(ShadowNodeTraits::Trait::LeafYogaNode);
  traits.set(ShadowNodeTraits::Trait::MeasurableYogaNode);
  return traits;
}

PreparedProseViewerShadowNode::ConcreteStateData
PreparedProseViewerShadowNode::initialStateData(
    const Props::Shared& /*props*/,
    const ShadowNodeFamily::Shared& family,
    const ComponentDescriptor& /*componentDescriptor*/) {
  PreparedProseViewerState state;
  state.leaseHandle = NextFabricLeaseHandle();
  state.surfaceId = family->getSurfaceId();
  state.componentTag = family->getEventEmitter()->getEventTarget()->getTag();
  state.leaseLifecycle = std::make_shared<PreparedProseViewerLeaseLifecycle>();
  return state;
}

void PreparedProseViewerShadowNode::setMeasurementsManager(
    const std::shared_ptr<PreparedProseMeasurementsManager>&
        measurementsManager) {
  ensureUnsealed();
  measurementsManager_ = measurementsManager;
}

Size PreparedProseViewerShadowNode::measureContent(
    const LayoutContext& layoutContext,
    const LayoutConstraints& layoutConstraints) const {
  const auto maximumWidth = layoutConstraints.maximumSize.width;
  const auto pointScaleFactor = layoutContext.pointScaleFactor;
  if (!measurementsManager_) {
    return {};
  }

  const auto hasUsableMeasurement =
      HasRepresentablePhysicalWidth(maximumWidth, pointScaleFactor);
  const auto effectiveWidth = hasUsableMeasurement
      ? std::round(maximumWidth * pointScaleFactor) / pointScaleFactor
      : maximumWidth;
  const auto& props = getConcreteProps();
  const auto& state = getStateData();
  // The committed state mints this once, before Yoga's first measurement.
  // A delayed callback from a released incarnation may still calculate an
  // unowned size, but it must never recreate a Fabric lease or sidecar.
  const auto leaseHandle = measurementsManager_->bindLeaseLifecycle(state);
  return measurementsManager_->measure(
      props, state, effectiveWidth, pointScaleFactor, leaseHandle);
}

void PreparedProseViewerShadowNode::layout(LayoutContext layoutContext) {
  ConcreteViewShadowNode::layout(layoutContext);
  if (!measurementsManager_) {
    return;
  }
  const auto metrics = getLayoutMetrics();
  const auto contentFrame = metrics.getContentFrame();
  const auto scale = metrics.pointScaleFactor;
  const auto widthPx = CheckedPhysicalPixel(contentFrame.size.width, scale, false);
  const auto originXPx = CheckedPhysicalPixel(contentFrame.origin.x, scale, true);
  const auto originYPx = CheckedPhysicalPixel(contentFrame.origin.y, scale, true);
  if (!widthPx || !originXPx || !originYPx) {
    return;
  }
  const auto& props = getConcreteProps();
  const auto& state = getStateData();
  const auto leaseHandle = measurementsManager_->bindLeaseLifecycle(state);
  if (leaseHandle == 0) {
    return;
  }
  measurementsManager_->prepareFinalLayout(
      props, state, {*widthPx, *originXPx, *originYPx, scale}, leaseHandle);
}

} // namespace facebook::react
