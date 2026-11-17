#pragma once
#if !defined(HEALTHMD_SYNTHETIC_HOST_CONFORMANCE) || HEALTHMD_SYNTHETIC_HOST_CONFORMANCE != 1
#error "Synthetic native hash conformance only."
#endif
#if !defined(__APPLE__)
#error "This first native hash host qualifies macOS only."
#endif
#include <cstdint>
#include <memory>
#include <span>
#include <string>
#include <utility>
#include <variant>
namespace healthmd_conformance {
class NativeValueSha256Session;
class NativeValueSha256Handle final {
  friend class NativeValueSha256Session;
  struct State;
  NativeValueSha256Handle(std::shared_ptr<const void> owner, std::shared_ptr<State> state)
      : owner_(std::move(owner)), state_(std::move(state)) {}
  std::shared_ptr<const void> owner_;
  std::shared_ptr<State> state_;
};
using ValueSha256Capability = std::shared_ptr<const NativeValueSha256Handle>;
enum class NativeValueSha256Error { unavailable };
struct NativeValueSha256Stats {
  std::uint64_t creates=0, updates=0, finishes=0, discards=0, live=0, updated_bytes=0;
};
class NativeValueSha256Session final {
 public:
  NativeValueSha256Session();
  ~NativeValueSha256Session();
  NativeValueSha256Session(const NativeValueSha256Session&)=delete;
  NativeValueSha256Session& operator=(const NativeValueSha256Session&)=delete;
  std::variant<ValueSha256Capability,NativeValueSha256Error> create() noexcept;
  bool update(const ValueSha256Capability&, std::span<const std::uint8_t>) noexcept;
  std::variant<std::string,NativeValueSha256Error> finish(const ValueSha256Capability&) noexcept;
  bool discard(const ValueSha256Capability&) noexcept;
  void close() noexcept;
  NativeValueSha256Stats stats() const noexcept;
 private:
  struct Impl;
  std::unique_ptr<Impl> impl_;
};
}
