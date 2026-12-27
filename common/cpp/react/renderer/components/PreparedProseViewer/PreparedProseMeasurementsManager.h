#pragma once

#include <cstdint>
#include <memory>

#include <react/renderer/components/ReactNativeProseEditorSpec/Props.h>
#include <react/renderer/components/PreparedProseViewer/PreparedProseViewerState.h>
#include <react/renderer/core/LayoutConstraints.h>
#include <react/renderer/core/ReactPrimitives.h>
#include <react/utils/ContextContainer.h>

namespace facebook::react {

struct PreparedProseFinalLayout final {
  int32_t contentWidthPx;
  int32_t contentOriginXPx;
  int32_t contentOriginYPx;
  Float pointScaleFactor;
};

class PreparedProseMeasurementsManager {
 public:
  explicit PreparedProseMeasurementsManager(
      const std::shared_ptr<const ContextContainer>& contextContainer)
      : contextContainer_(contextContainer) {}

  Size measure(
      const PreparedProseViewerProps& props,
      const PreparedProseViewerState& state,
      Float effectiveWidth,
      Float pointScaleFactor,
      uint64_t leaseHandle) const;

  void prepareFinalLayout(
      const PreparedProseViewerProps& props,
      const PreparedProseViewerState& state,
      const PreparedProseFinalLayout& layout,
      uint64_t leaseHandle) const;

  uint64_t bindLeaseLifecycle(const PreparedProseViewerState& state) const;

 private:
  const std::shared_ptr<const ContextContainer> contextContainer_;
};

} // namespace facebook::react
