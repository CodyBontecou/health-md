#include "retained-context.h"
#include <cstdio>
#include <cstdlib>
#include <string_view>
#include <type_traits>
#include <utility>

using namespace healthmd_conformance;
namespace {
int checks = 0;
void check(bool condition, const char* fixed_label) {
  ++checks;
  if (!condition) {
    std::fprintf(stderr, "retained context conformance failed: %s\n", fixed_label);
    std::exit(1);
  }
}
Uuid owner() { Uuid value{}; value.fill(0x11); return value; }
Uuid peer() { Uuid value{}; value.fill(0x22); return value; }
Identity identity() { return {1, owner()}; }
Client client() {
  return {peer(), "Synthetic Source", Platform::absent, std::vector<std::uint8_t>(32, 0x5a),
          "2026-07-24T10:11:12Z", "2026-07-24T10:11:12Z"};
}
TrustState trust() { return {owner(), {client()}}; }
std::unique_ptr<RetainedContext> opened(const std::shared_ptr<MemoryProvider>& provider) {
  auto result = RetainedContext::open(provider);
  check(std::holds_alternative<std::unique_ptr<RetainedContext>>(result), "context opens");
  return std::get<std::unique_ptr<RetainedContext>>(std::move(result));
}
Metadata metadata(const RetainedContext& context) {
  auto result = context.snapshot();
  check(std::holds_alternative<Metadata>(result), "metadata success");
  return std::get<Metadata>(std::move(result));
}
void failure(const SnapshotResult& result, Failure expected) {
  check(std::holds_alternative<Failure>(result), "fixed failure variant");
  check(std::get<Failure>(result) == expected, "fixed failure code");
}
template <typename T> concept PublicSecret = requires(T value) { value.reconnect_secret; };
template <typename T> concept PublicPayload = requires(T value) { value.trust(); };
static_assert(!PublicSecret<Metadata> && !PublicSecret<SourceMetadata> && !PublicSecret<RetainedContext>);
static_assert(!PublicPayload<MemoryProvider> && !PublicPayload<RetainedContext>);
static_assert(!std::is_copy_constructible_v<RetainedContext>);

void missingAndIdentityPriority() {
  auto provider = std::make_shared<MemoryProvider>(identity(), std::monostate{});
  auto context = opened(provider);
  auto first = metadata(*context); auto second = metadata(*context);
  check(first.sources.empty() && second.sources.empty(), "missing trust empty");
  check(first.installation_id == "11111111-1111-1111-1111-111111111111" &&
        second.installation_id == first.installation_id, "same retained owner");
  check(provider->identityReads() == 1 && provider->trustReads() == 2, "one identity fresh trust reads");
  for (const Identity invalid : {Identity{0, owner()}, Identity{2, owner()}, Identity{65535, owner()}, Identity{1, {}}}) {
    auto bad = std::make_shared<MemoryProvider>(invalid, Failure::direct_trust_invalid);
    auto result = RetainedContext::open(bad);
    check(std::get<Failure>(result) == Failure::direct_storage_unavailable, "identity failure before trust");
    check(bad->identityReads() == 1 && bad->trustReads() == 0, "invalid identity no trust access");
  }
  auto null = RetainedContext::open(nullptr);
  check(std::get<Failure>(null) == Failure::direct_storage_unavailable, "missing provider unavailable");
}

void actualAcceptedTypedValues() {
  auto value = trust();
  // Rust permits arbitrary nonnil UUID version/variant bits. No v4 enforcement.
  value.clients[0].installation_id[6] = 0x03;
  value.clients[0].installation_id[8] = 0xff;
  value.clients[0].display_name = std::string("\0\n\t\x7f", 4) + "Straße 🩺";
  value.clients[0].paired_at = std::string("native\0opaque", 13);
  value.clients[0].last_connected_at = "already native formatted clock";
  const auto original = value.clients[0];
  value.clients.push_back(original); // Duplicate IDs and equal-name order are accepted.
  auto third = original; third.installation_id = owner(); third.display_name = std::string(70000, 'x');
  third.platform = Platform::ios; value.clients.push_back(third);
  auto fourth = original; fourth.platform = Platform::android; value.clients.push_back(fourth);
  auto provider = std::make_shared<MemoryProvider>(identity(), value);
  auto context = opened(provider); const auto result = metadata(*context);
  check(result.sources.size() == 4, "duplicates retained");
  check(result.sources[0].installation_id == "22222222-2222-0322-ff22-222222222222", "all UUID bits preserved");
  check(result.sources[0].installation_id == result.sources[1].installation_id, "duplicate UUID no dedup");
  check(result.sources[2].installation_id == result.installation_id, "peer owner equality permitted");
  check(result.sources[0].display_name == original.display_name && result.sources[0].display_name[0] == '\0', "control Unicode NUL preserved");
  check(result.sources[2].display_name == third.display_name, "unbounded name no invented cap");
  check(result.sources[0].paired_at == original.paired_at && result.sources[0].last_connected_at == original.last_connected_at,
        "native clocks opaque length preserved");
  check(result.sources[0].platform == Platform::absent && result.sources[2].platform == Platform::ios &&
        result.sources[3].platform == Platform::android, "native platform tags preserved");
  check(result.sources[1].display_name == original.display_name && result.sources[2].display_name == third.display_name,
        "provided native order unchanged");
  auto detached = result; detached.sources[0].display_name = "caller-owned change"; detached.sources.clear();
  check(metadata(*context).sources[0].display_name == original.display_name, "metadata detached from native provider");
  // No public projection field has a secret member; reconnect material remains in provider's private payload.
  for (const auto& projected : result.sources) {
    check(projected.display_name.find(std::string(32, 'Z')) == std::string::npos &&
          projected.paired_at.find(std::string(32, 'Z')) == std::string::npos &&
          projected.last_connected_at.find(std::string(32, 'Z')) == std::string::npos, "secret sentinel not projected");
  }
}

void allClientsValidateBeforeAnyProjection() {
  for (int kind = 0; kind < 7; ++kind) {
    auto value = trust(); value.clients.push_back(client());
    switch (kind) {
      case 0: value.owner_installation_id = peer(); break;
      case 1: value.clients.back().installation_id = {}; break;
      case 2: value.clients.back().display_name.clear(); break;
      case 3: value.clients.back().platform = Platform::cli; break; // parsed wire macos_cli
      case 4: value.clients.back().reconnect_secret.resize(31); break;
      case 5: value.clients.back().reconnect_secret.resize(33); break;
      case 6: value.clients.back().platform = static_cast<Platform>(255); break; // not a Rust enum inhabitant
    }
    auto provider = std::make_shared<MemoryProvider>(identity(), std::move(value));
    auto context = opened(provider);
    failure(context->snapshot(), Failure::direct_trust_invalid);
    failure(context->snapshot(), Failure::direct_trust_invalid);
    check(provider->identityReads() == 1 && provider->trustReads() == 2, "invalid trust not reset or stale fallback");
  }
}

void refreshRevocationAndFailures() {
  auto provider = std::make_shared<MemoryProvider>(identity(), trust());
  auto context = opened(provider); const auto first = metadata(*context);
  provider->setTrust(std::monostate{});
  const auto empty = metadata(*context);
  check(empty.sources.empty() && empty.installation_id == first.installation_id, "revoked trust not cached");
  auto mismatch = trust(); mismatch.owner_installation_id = peer(); provider->setTrust(std::move(mismatch));
  failure(context->snapshot(), Failure::direct_trust_invalid);
  provider->setTrust(Failure::direct_storage_unavailable);
  failure(context->snapshot(), Failure::direct_storage_unavailable);
  provider->setTrust(Failure::direct_storage_outcome_unknown);
  failure(context->snapshot(), Failure::direct_storage_outcome_unknown);
  // Typed decode failure provided by a future native parser, NOT JSON coverage here.
  provider->setTrust(Failure::direct_trust_invalid);
  failure(context->snapshot(), Failure::direct_trust_invalid);
  provider->setTrust(trust());
  check(metadata(*context).sources.size() == 1, "provider recovery same owner");
  check(provider->identityReads() == 1 && provider->trustReads() == 7, "fresh load each snapshot");
  for (const Failure code : {Failure::direct_trust_invalid, Failure::direct_storage_unavailable, Failure::direct_storage_outcome_unknown}) {
    const std::string_view text(failureCode(code));
    check(text == "direct_trust_invalid" || text == "direct_storage_unavailable" || text == "direct_storage_outcome_unknown", "redacted fixed error catalog");
  }
}

void retainedProviderLifetime() {
  std::weak_ptr<MemoryProvider> weak;
  std::unique_ptr<RetainedContext> context;
  {
    auto provider = std::make_shared<MemoryProvider>(identity(), trust()); weak = provider;
    context = opened(provider);
  }
  check(!weak.expired(), "context retains provider custody");
  check(metadata(*context).sources.size() == 1, "retained context remains readable");
  context.reset();
  check(weak.expired(), "native provider released with context");
}
}  // namespace
int main() {
  missingAndIdentityPriority(); actualAcceptedTypedValues(); allClientsValidateBeforeAnyProjection();
  refreshRevocationAndFailures(); retainedProviderLifetime();
  std::printf("retained-context: %d health-free checks passed\n", checks);
}
