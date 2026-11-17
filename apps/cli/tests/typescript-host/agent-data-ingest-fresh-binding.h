#pragma once
#include <memory>
#include <v8.h>

namespace healthmd_conformance {
class NativeIngestFreshBinding final {
 public:
  static std::unique_ptr<NativeIngestFreshBinding> install(v8::Local<v8::Context>);
  ~NativeIngestFreshBinding();
  void close() noexcept;

 private:
  struct Impl;
  std::unique_ptr<Impl> impl_;
  explicit NativeIngestFreshBinding(std::unique_ptr<Impl>);
};
}
