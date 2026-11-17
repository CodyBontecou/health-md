#pragma once
#if !defined(HEALTHMD_SYNTHETIC_HOST_CONFORMANCE) || HEALTHMD_SYNTHETIC_HOST_CONFORMANCE != 1
#error "Synthetic cursor MAC conformance only."
#endif
#if !defined(__APPLE__)
#error "First native cursor MAC host qualifies macOS only."
#endif
#include <array>
#include <cstdint>
#include <memory>
#include <span>
#include <variant>
#include <utility>
namespace healthmd_conformance {
class NativeCursorMacSession;
class NativeCursorMacHandle final {
  friend class NativeCursorMacSession;
  struct State;
  NativeCursorMacHandle(std::shared_ptr<const void> owner, std::shared_ptr<State> state)
      : owner_(std::move(owner)), state_(std::move(state)) {}
  std::shared_ptr<const void> owner_;
  std::shared_ptr<State> state_;
};
using CursorMacCapability=std::shared_ptr<const NativeCursorMacHandle>;
enum class NativeCursorMacError { unavailable };
struct NativeCursorMacStats {
  std::uint64_t creates=0, signs=0, verifies=0, closes=0, live=0, random_fills=0;
  std::uint64_t signed_bytes=0, verified_bytes=0;
};
class NativeCursorMacSession final {
 public:
  NativeCursorMacSession();
  ~NativeCursorMacSession();
  NativeCursorMacSession(const NativeCursorMacSession&)=delete;
  NativeCursorMacSession& operator=(const NativeCursorMacSession&)=delete;
  std::variant<CursorMacCapability,NativeCursorMacError> create() noexcept;
  std::variant<std::array<std::uint8_t,32>,NativeCursorMacError> sign(
      const CursorMacCapability&,std::span<const std::uint8_t>) noexcept;
  std::variant<bool,NativeCursorMacError> verify(const CursorMacCapability&,
      std::span<const std::uint8_t>,std::span<const std::uint8_t>) noexcept;
  bool close(const CursorMacCapability&) noexcept;
  void closeAll() noexcept;
  NativeCursorMacStats stats() const noexcept;
 private:
  struct Impl;
  std::unique_ptr<Impl> impl_;
};
}
