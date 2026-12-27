#import <Foundation/Foundation.h>
#import <UIKit/UIKit.h>

#if __has_include("ReactNativeProseEditor-Swift.h")
#import "ReactNativeProseEditor-Swift.h"
#else
#error "ReactNativeProseEditor Swift compatibility header is unavailable; verify the pod module name and consumer codegen"
#endif

#include <react/renderer/components/PreparedProseViewer/PreparedProseMeasurementsManager.h>

#include "PreparedProsePropsConversions.h"

namespace facebook::react {
using namespace preparedprose;

uint64_t PreparedProseMeasurementsManager::bindLeaseLifecycle(
    const PreparedProseViewerState& state) const {
  const auto leaseHandle = state.activeLeaseHandle();
  if (leaseHandle == 0) return 0;
  const auto surfaceId = state.surfaceId;
  const auto componentTag = state.componentTag;
  [[PREPPreparedProseLayoutRegistry sharedRegistry]
      registerFabricLeaseSurfaceId:static_cast<int64_t>(surfaceId)
                    componentTag:static_cast<int64_t>(componentTag)
                     leaseHandle:leaseHandle];
  state.leaseLifecycle->bindTerminalCleanup([surfaceId, componentTag, leaseHandle] {
    [[PREPPreparedProseLayoutRegistry sharedRegistry]
        releaseFabricLeaseSurfaceId:static_cast<int64_t>(surfaceId)
                  componentTag:static_cast<int64_t>(componentTag)
                   leaseHandle:leaseHandle];
  });
  return leaseHandle;
}

Size PreparedProseMeasurementsManager::measure(
    const PreparedProseViewerProps& props,
    const PreparedProseViewerState& state,
    Float effectiveWidth,
    Float pointScaleFactor,
    uint64_t leaseHandle) const {
  @autoreleasepool {
    const auto size = [[PREPPreparedProseLayoutRegistry sharedRegistry]
        measureSurfaceId:static_cast<int64_t>(state.surfaceId)
          componentTag:static_cast<int64_t>(state.componentTag)
           leaseHandle:leaseHandle
            sourceKind:SourceKind(props)
                    source:StringFromStdString(props.source)
                configJSON:StringFromStdString(props.configJson)
                 themeJSON:OptionalStringFromStdString(props.themeJson)
           imagePolicyJSON:OptionalStringFromStdString(props.imagePolicyJson)
            imagesEnabled:props.imagesEnabled
      collapsesWhenEmpty:props.collapsesWhenEmpty
       attachmentRevision:state.attachmentRevision
       nativeFontRevision:state.nativeFontRevision
          nativeFontScale:state.nativeFontScale
  fontEnvironmentRevision:FontEnvironmentRevision(props)
       userInterfaceStyle:state.userInterfaceStyle
     accessibilityContrast:state.accessibilityContrast
              widthPoints:effectiveWidth
                     scale:pointScaleFactor];
    // A release may race a Yoga callback already in flight. The shadow state
    // owns the lifecycle flag, so remove only this exact handle after the
    // synchronous registry call if the callback lost that race.
    if (leaseHandle != 0 && state.leaseLifecycle && !state.leaseLifecycle->isActive()) {
      [[PREPPreparedProseLayoutRegistry sharedRegistry]
          releaseFabricLeaseSurfaceId:static_cast<int64_t>(state.surfaceId)
                    componentTag:static_cast<int64_t>(state.componentTag)
                     leaseHandle:leaseHandle];
    }
    return {static_cast<Float>(size.width), static_cast<Float>(size.height)};
  }
}

void PreparedProseMeasurementsManager::prepareFinalLayout(
    const PreparedProseViewerProps&,
    const PreparedProseViewerState&,
    const PreparedProseFinalLayout&,
    uint64_t) const {
  // The iOS component view consumes Fabric's final content frame directly.
}

} // namespace facebook::react
