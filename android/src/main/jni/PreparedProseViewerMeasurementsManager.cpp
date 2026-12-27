#include "reactnativeproseeditor.h"

#include <android/log.h>
#include <fbjni/fbjni.h>
#include <folly/ScopeGuard.h>
#include <folly/dynamic.h>
#include <limits>
#include <memory>
#include <stdexcept>
#include <optional>
#include <string>
#include <utility>
#include <react/jni/ReadableNativeMap.h>
#include <react/renderer/core/conversions.h>

using namespace facebook::jni;

namespace facebook::react {

namespace {

folly::dynamic optionalStringToDynamic(
    const std::optional<std::string>& value) {
  return value ? folly::dynamic(*value) : folly::dynamic(nullptr);
}

folly::dynamic toDynamic(const PreparedProseViewerProps& props) {
  // The generated component props are deliberately copied into a ReadableMap
  // for FabricUIManager.measure; the Java manager is the only Android layout
  // boundary and owns DIP-to-pixel normalization.
  return folly::dynamic::object
      ("sourceKind", props.sourceKind == PreparedProseViewerSourceKind::Html ? "html" : "json")
      ("source", props.source)
      ("configJson", props.configJson)
      ("themeJson", optionalStringToDynamic(props.themeJson))
      ("imagePolicyJson", optionalStringToDynamic(props.imagePolicyJson))
      ("imagesEnabled", props.imagesEnabled)
      ("collapsesWhenEmpty", props.collapsesWhenEmpty)
      ("enableLinkTaps", props.enableLinkTaps)
      ("fontEnvironmentRevision", props.fontEnvironmentRevision);
}

auto readableMap(folly::dynamic data) {
  const auto nativeMap = ReadableNativeMap::newObjectCxxArgs(std::move(data));
  return make_local(reinterpret_cast<ReadableMap::javaobject>(nativeMap.get()));
}

void reportBridgeFailure(const char* operation, const char* cause) noexcept {
  if (facebook::jni::Environment::isGlobalJvmAvailable()) {
    // Java exception messages can contain document content.
    __android_log_print(ANDROID_LOG_ERROR, "PreparedProseViewer",
                        "%s failed (%s)", operation, cause);
  }
}

class AndroidLeaseLifecycleBridge final {
 public:
  static AndroidLeaseLifecycleBridge& processLifetime() {
    // Intentionally process-lifetime: VM teardown can occur from an
    // unattached native thread, where destroying a JNI global is unsafe.
    static auto* const bridge = new AndroidLeaseLifecycleBridge(
        facebook::jni::make_global(facebook::jni::findClassStatic(
            "com/apollohg/editor/viewer/FabricLeaseHandleBridge")));
    return *bridge;
  }

  explicit AndroidLeaseLifecycleBridge(
      facebook::jni::global_ref<facebook::jni::JClass> bridgeClass)
      : bridgeClass_(std::move(bridgeClass)),
        registerLease_(bridgeClass_->getStaticMethod<void(jint, jint, jlong)>(
            "registerNativeLease")),
        finalizeLease_(bridgeClass_->getStaticMethod<void(jint, jint, jlong)>(
            "finalizeNativeLease")),
        beginNativeMeasure_(
            bridgeClass_->getStaticMethod<void(jlong)>("beginNativeMeasure")),
        beginNativeFinalLayout_(bridgeClass_->getStaticMethod<void(jlong, jint, jint)>(
            "beginNativeFinalLayout")),
        endNativeMeasure_(
            bridgeClass_->getStaticMethod<void()>("endNativeMeasure")) {}

  void registerLease(SurfaceId surfaceId, Tag componentTag, uint64_t leaseHandle) const {
    registerLease_(bridgeClass_, static_cast<jint>(surfaceId),
                   static_cast<jint>(componentTag),
                   static_cast<jlong>(leaseHandle));
  }

  void finalizeLease(SurfaceId surfaceId, Tag componentTag, uint64_t leaseHandle) const {
    finalizeLease_(bridgeClass_, static_cast<jint>(surfaceId),
                   static_cast<jint>(componentTag),
                   static_cast<jlong>(leaseHandle));
  }

  void beginNativeMeasure(uint64_t leaseHandle) const {
    beginNativeMeasure_(bridgeClass_, static_cast<jlong>(leaseHandle));
  }

  void beginNativeFinalLayout(
      uint64_t leaseHandle,
      int32_t contentOriginXPx,
      int32_t contentOriginYPx) const {
    beginNativeFinalLayout_(
        bridgeClass_,
        static_cast<jlong>(leaseHandle),
        static_cast<jint>(contentOriginXPx),
        static_cast<jint>(contentOriginYPx));
  }

  void endNativeMeasure() const noexcept {
    try {
      endNativeMeasure_(bridgeClass_);
    } catch (const std::exception&) {
      reportBridgeFailure("Clear measurement thread state", "JNI");
    }
  }

 private:
  facebook::jni::global_ref<facebook::jni::JClass> bridgeClass_;
  facebook::jni::JStaticMethod<void(jint, jint, jlong)> registerLease_;
  facebook::jni::JStaticMethod<void(jint, jint, jlong)> finalizeLease_;
  facebook::jni::JStaticMethod<void(jlong)> beginNativeMeasure_;
  facebook::jni::JStaticMethod<void(jlong, jint, jint)> beginNativeFinalLayout_;
  facebook::jni::JStaticMethod<void()> endNativeMeasure_;
};

template <typename Action>
bool withAttachedBridge(const char* operation, Action&& action) noexcept {
  if (!facebook::jni::Environment::isGlobalJvmAvailable()) return false;
  try {
    facebook::jni::ThreadScope threadScope;
    // Release local references and any JniException before detaching this worker.
    try {
      action(AndroidLeaseLifecycleBridge::processLifetime());
      return true;
    } catch (const facebook::jni::JniException&) {
      reportBridgeFailure(operation, "Java exception");
    } catch (const std::exception&) {
      reportBridgeFailure(operation, "native exception");
    }
  } catch (const std::runtime_error&) {
    reportBridgeFailure(operation, "thread attachment");
  }
  return false;
}

Size measureFabric(
    const std::shared_ptr<const ContextContainer>& contextContainer,
    const PreparedProseViewerProps& props,
    const PreparedProseViewerState& state,
    Float width,
    uint64_t leaseHandle,
    const PreparedProseFinalLayout* finalLayout) {
  Size size{};
  const auto* operation = finalLayout ? "Prepare final layout" : "Measure";
  withAttachedBridge(operation, [&](const AndroidLeaseLifecycleBridge& bridge) {
    const auto& fabricUIManager =
        contextContainer->at<jni::global_ref<jobject>>("FabricUIManager");
    static const auto measure = facebook::jni::findClassStatic(
        "com/facebook/react/fabric/FabricUIManager")
        ->getMethod<jlong(
            jint,
            jstring,
            ReadableMap::javaobject,
            ReadableMap::javaobject,
            ReadableMap::javaobject,
            jfloat,
            jfloat,
            jfloat,
            jfloat)>("measure");
    auto stateDynamic = state.getDynamicForLease(leaseHandle);
    folly::dynamic localData = folly::dynamic::object
        ("surfaceId", static_cast<int64_t>(state.surfaceId))
        ("componentTag", static_cast<int64_t>(state.componentTag))
        ("leaseHandle", stateDynamic.at("leaseHandle"));
    const auto localDataMap = readableMap(std::move(localData));
    const auto propsMap = readableMap(toDynamic(props));
    const auto stateMap = readableMap(std::move(stateDynamic));
    const auto componentName = make_jstring("PreparedProseViewer");

    const auto cleanup = folly::makeGuard([&bridge]() noexcept {
      bridge.endNativeMeasure();
    });
    if (finalLayout) {
      bridge.beginNativeFinalLayout(
          leaseHandle, finalLayout->contentOriginXPx, finalLayout->contentOriginYPx);
    } else {
      bridge.beginNativeMeasure(leaseHandle);
    }
    const auto result = measure(
        fabricUIManager,
        state.surfaceId,
        componentName.get(),
        localDataMap.get(),
        propsMap.get(),
        stateMap.get(),
        finalLayout ? width : 0,
        width,
        0,
        std::numeric_limits<Float>::infinity());
    if (!finalLayout) size = yogaMeassureToSize(result);
  });
  return size;
}

} // namespace

uint64_t PreparedProseMeasurementsManager::bindLeaseLifecycle(
    const PreparedProseViewerState& state) const {
  const auto leaseHandle = state.activeLeaseHandle();
  if (leaseHandle == 0) return 0;
  const auto surfaceId = state.surfaceId;
  const auto componentTag = state.componentTag;
  const bool bound = withAttachedBridge("Register lease", [&](const auto& bridge) {
    state.leaseLifecycle->bindTerminalCleanup([surfaceId, componentTag, leaseHandle] {
      withAttachedBridge("Finalize lease", [&](const auto& terminalBridge) {
        terminalBridge.finalizeLease(surfaceId, componentTag, leaseHandle);
      });
    });
    bridge.registerLease(surfaceId, componentTag, leaseHandle);
  });
  return bound ? leaseHandle : 0;
}

Size PreparedProseMeasurementsManager::measure(
    const PreparedProseViewerProps& props,
    const PreparedProseViewerState& state,
    Float effectiveWidth,
    Float /*pointScaleFactor*/,
    uint64_t leaseHandle) const {
  return measureFabric(contextContainer_, props, state, effectiveWidth, leaseHandle, nullptr);
}

void PreparedProseMeasurementsManager::prepareFinalLayout(
    const PreparedProseViewerProps& props,
    const PreparedProseViewerState& state,
    const PreparedProseFinalLayout& layout,
    uint64_t leaseHandle) const {
  if (leaseHandle == 0) return;
  // FabricUIManager scales both DIP constraints to physical pixels.
  const auto width = static_cast<jfloat>(layout.contentWidthPx) / layout.pointScaleFactor;
  measureFabric(contextContainer_, props, state, width, leaseHandle, &layout);
}

} // namespace facebook::react
