#pragma once
#if !defined(HEALTHMD_SYNTHETIC_AGENT_DATA_CANCEL_BARRIER) || HEALTHMD_SYNTHETIC_AGENT_DATA_CANCEL_BARRIER != 1
#error "Synthetic barrier must be explicitly compiled."
#endif
#include <node.h>
#include <v8.h>
#include <memory>
namespace healthmd_conformance {
// Owner must outlive node::CommonEnvironmentSetup. No store access or TS waiter ownership.
class SyntheticSnapshotBarrier final {
 public:
  static std::unique_ptr<SyntheticSnapshotBarrier> install(v8::Local<v8::Context>, v8::Local<v8::Object> native);
  ~SyntheticSnapshotBarrier();
 private:
  struct Impl;
  explicit SyntheticSnapshotBarrier(std::unique_ptr<Impl>);
  std::unique_ptr<Impl> impl_;
};
}
