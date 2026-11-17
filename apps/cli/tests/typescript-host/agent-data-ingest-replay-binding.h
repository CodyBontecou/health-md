#pragma once
#if !defined(HEALTHMD_SYNTHETIC_INGEST_REPLAY) || HEALTHMD_SYNTHETIC_INGEST_REPLAY != 1
#error "Explicit synthetic replay binding only."
#endif
#include <v8.h>
#include <memory>
namespace healthmd_conformance {
/** Native owner must outlive every V8 callback and CommonEnvironmentSetup.
 * No persistent V8 identity is retained; close retires SQLite before isolate teardown.
 */
class NativeIngestReplayBinding final {
 public:
 static std::unique_ptr<NativeIngestReplayBinding> install(v8::Local<v8::Context>);
 ~NativeIngestReplayBinding();
 void close() noexcept;
 private:
 struct Impl;std::unique_ptr<Impl> impl_;
 explicit NativeIngestReplayBinding(std::unique_ptr<Impl>);
};
}
