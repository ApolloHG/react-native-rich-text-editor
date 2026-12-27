#pragma once

#import <Foundation/Foundation.h>
#include <react/renderer/components/ReactNativeProseEditorSpec/Props.h>

#include <cstdint>
#include <optional>
#include <string>

namespace facebook::react::preparedprose {

inline NSString *StringFromStdString(const std::string &value) {
  return [[NSString alloc] initWithBytes:value.data()
                                  length:value.size()
                                encoding:NSUTF8StringEncoding] ?: @"";
}

inline NSString *OptionalStringFromStdString(const std::optional<std::string> &value) {
  return value ? StringFromStdString(*value) : nil;
}

inline NSString *SourceKind(const PreparedProseViewerProps &props) {
  return props.sourceKind == PreparedProseViewerSourceKind::Html ? @"html" : @"json";
}

inline uint64_t FontEnvironmentRevision(const PreparedProseViewerProps &props) {
  return props.fontEnvironmentRevision > 0
      ? static_cast<uint64_t>(props.fontEnvironmentRevision)
      : 0;
}

} // namespace facebook::react::preparedprose
