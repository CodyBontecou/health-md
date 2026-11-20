// Closed native recovery proof child. Owner supervises permits/holders/deadlines externally.
#include "synthetic-ordinary-quota-interop.h"
#include "identity-publication.h"
#include "codec/native-identity.h"
#include <filesystem>
#include <iostream>
#include <stdexcept>
#ifndef HEALTHMD_QUOTA_RECOVERY_STATE_ROOT
#error "Compile fixed task-owned synthetic state root, no discovery."
#endif
#if !defined(HEALTHMD_SYNTHETIC_QUOTA_RECOVERY) || HEALTHMD_SYNTHETIC_QUOTA_RECOVERY != 1
#error "Explicit synthetic recovery proof only."
#endif
using namespace healthmd_conformance;
namespace {
void check(bool value) { if (!value) throw std::runtime_error("native recovery proof failed"); }
void permit() { check(std::cin.get() == 'P'); }
void bytes(const std::vector<std::uint8_t>& value) {
  std::cout.write(reinterpret_cast<const char*>(value.data()), static_cast<std::streamsize>(value.size()));
  std::cout << '\n' << std::flush;
}
}
int main(int argc, char** argv) {
  try {
    check(argc == 3);
    const std::string mode(argv[1]), slot(argv[2]);
    check(mode == "stale-prune" || mode == "active-holder" || mode == "interrupted" || mode == "unsafe-entry");
    check(slot == "0" || slot == "1");
    const std::filesystem::path base(HEALTHMD_QUOTA_RECOVERY_STATE_ROOT);
    check(base.is_absolute() && base.filename() == "state" && base.parent_path().filename() == "held-reservation-recovery-stage");
    const auto path = base / mode / slot;
    auto admitted = ExistingIdentityRoot::open(path.string());
    check(std::holds_alternative<ExistingIdentityRoot>(admitted));
    auto root = std::move(std::get<ExistingIdentityRoot>(admitted));
    // Actual StorageLayout::prepare precedes even an existing identity read. Keep its
    // fixed ordinary directory effects separate from quota/recovery admission.
    check(SyntheticOrdinaryQuotaLease::prepareClosedRecoveryLayout(root) == SyntheticRecoveryLayoutResult::prepared);
    // Preserve actual IdentityStore early-existing order: do not prune or reserve at all.
    auto existing = root.admitExisting();
    if (auto* file = std::get_if<ExistingIdentityFile>(&existing)) {
      auto read = file->readAll();
      check(std::holds_alternative<std::vector<std::uint8_t>>(read));
      const auto& raw = std::get<std::vector<std::uint8_t>>(read);
      const auto decoded = healthmd_native_prototype::decodeNativeIdentity(
          std::string_view(reinterpret_cast<const char*>(raw.data()), raw.size()));
      check(std::holds_alternative<healthmd_native_prototype::DecodedNativeIdentity>(decoded));
      std::cout << "{\"phase\":\"native_existing_without_reservation\"}\n";
      bytes(raw);
      return 0;
    }
    check(std::holds_alternative<std::monostate>(existing));
    const auto candidate = IdentityPublication::normalCandidate();
    check(candidate.has_value());
    const auto prepared = IdentityPublication::serialize(*candidate);
    check(prepared.has_value());
    std::cout << "{\"phase\":\"native_candidate_ready\"}\n";
    bytes(*prepared);
    permit();

    // Each first stale/live/unsafe setup is nonempty; interrupted starts empty, and its
    // cold retry is nonempty. Always inspect without following reservation symlinks.
    bool nonempty = false;
    const auto reservations = path / ".storage-reservations";
    for (const auto& entry : std::filesystem::directory_iterator(reservations)) {
      (void)entry;
      nonempty = true;
    }
    if (nonempty) {
      auto strict = SyntheticOrdinaryQuotaLease::tryForClosedSyntheticLayout(root, prepared->size());
      check(std::holds_alternative<SyntheticQuotaResult>(strict));
      check(std::get<SyntheticQuotaResult>(strict) == SyntheticQuotaResult::unsupported_fixture_layout);
    }
    auto acquired = SyntheticOrdinaryQuotaLease::tryForClosedRecoveryLayout(root, prepared->size());
    if (mode == "unsafe-entry") {
      check(std::holds_alternative<SyntheticQuotaResult>(acquired));
      check(std::get<SyntheticQuotaResult>(acquired) == SyntheticQuotaResult::unsupported_fixture_layout);
      std::cout << "{\"phase\":\"native_unsafe_refused_before_lease\"}\n" << std::flush;
      return 0;
    }
    check(std::holds_alternative<std::unique_ptr<SyntheticOrdinaryQuotaLease>>(acquired));
    auto lease = std::move(std::get<std::unique_ptr<SyntheticOrdinaryQuotaLease>>(acquired));
    std::cout << "{\"phase\":\"native_lease_ready\"}\n" << std::flush;
    // For interrupted case, owner kills/reaps THIS child here, never sends permit.
    permit();
    auto local = IdentityPublication::leaseForSyntheticTest(root, prepared->size());
    check(std::holds_alternative<IdentityPublication::SyntheticLease>(local));
    auto result = IdentityPublication::publish(root, std::get<IdentityPublication::SyntheticLease>(local), *candidate);
    check(std::holds_alternative<PublishedIdentity>(result));
    const auto& published = std::get<PublishedIdentity>(result);
    if (published.origin == PublishedIdentity::Origin::created) check(published.exact_bytes == *prepared);
    check(lease->release());
    std::cout << (published.origin == PublishedIdentity::Origin::created
        ? "{\"phase\":\"native_finished_created\"}\n"
        : "{\"phase\":\"native_finished_existing_winner\"}\n");
    bytes(published.exact_bytes);
    return 0;
  } catch (...) {
    std::cerr << "native recovery proof failed\n";
    return 1;
  }
}
