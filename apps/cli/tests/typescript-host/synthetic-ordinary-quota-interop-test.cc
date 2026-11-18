// Closed native proof endpoint only; orchestration must supervise this owned child with a deadline.
#include "synthetic-ordinary-quota-interop.h"
#include "identity-publication.h"
#include <filesystem>
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>
#include <iostream>
#include <stdexcept>
#ifndef HEALTHMD_QUOTA_INTEROP_STATE_ROOT
#error "Compile a fixed task-owned state root; never discover user storage."
#endif
using namespace healthmd_conformance;
namespace {
void check(bool value) { if (!value) throw std::runtime_error("synthetic quota interoperability failed"); }
void permit() { check(std::cin.get() == 'P'); }
}
int main(int argc, char** argv) {
  try {
    check(argc == 4);
    const std::string mode(argv[1]), group(argv[2]), slot(argv[3]);
    check(mode == "try" || mode == "publish" || mode == "fd-leak-check");
    check(group == "native-first" || group == "rust-first" || group == "fd-check");
    check(slot == "4" || slot == "5");
    const std::filesystem::path base(HEALTHMD_QUOTA_INTEROP_STATE_ROOT);
    check(base.is_absolute() && base.filename() == "state" && base.parent_path().filename() == "native-identity-quota-oracle");
    const auto path = base / (group == "native-first" ? "stale-prune" : group == "fd-check" ? "native-fd-check" : "active-holder") / slot;
    auto admitted = ExistingIdentityRoot::open(path.string());
    check(std::holds_alternative<ExistingIdentityRoot>(admitted));
    auto root = std::move(std::get<ExistingIdentityRoot>(admitted));
    if (mode == "fd-leak-check") {
      check(group == "fd-check");
      check(::mkdir((path / ".storage-reservations").c_str(), 0700) == 0);
      auto descriptors = [] {
        unsigned count = 0;
        for (int fd = 0; fd < 1024; ++fd) if (::fcntl(fd, F_GETFD) >= 0) ++count;
        return count;
      };
      const auto baseline = descriptors();
      for (unsigned repeat = 0; repeat < 16; ++repeat) {
        for (auto fault : {SyntheticDirectoryFault::first_conversion, SyntheticDirectoryFault::second_conversion}) {
          auto failed = SyntheticOrdinaryQuotaLease::tryForClosedSyntheticLayout(root, 128, fault);
          check(std::holds_alternative<SyntheticQuotaResult>(failed));
          check(descriptors() == baseline);
        }
      }
      std::cout << "{\"phase\":\"native_fd_failures_closed\",\"injected_failures\":32}\n" << std::flush;
      return 0;
    }
    auto candidate = IdentityPublication::normalCandidate();
    check(candidate.has_value());
    auto bytes = IdentityPublication::serialize(*candidate);
    check(bytes.has_value());
    auto acquired = SyntheticOrdinaryQuotaLease::tryForClosedSyntheticLayout(root, bytes->size());
    if (std::holds_alternative<SyntheticQuotaResult>(acquired)) {
      const auto reason = std::get<SyntheticQuotaResult>(acquired);
      if (mode == "try" && reason == SyntheticQuotaResult::busy) {
        std::cout << "{\"phase\":\"native_busy\"}\n" << std::flush;
        return 0;
      }
      throw std::runtime_error("synthetic quota acquisition failed");
    }
    auto lease = std::move(std::get<std::unique_ptr<SyntheticOrdinaryQuotaLease>>(acquired));
    check(mode == "publish");
    std::cout << "{\"phase\":\"native_lease_ready\"}\n" << std::flush;
    // Raw identity is existing canonical native serialization, NOT a new JSON writer.
    std::cout.write(reinterpret_cast<const char*>(bytes->data()), bytes->size());
    std::cout << '\n' << std::flush;
    permit();
    auto in_process = IdentityPublication::leaseForSyntheticTest(root, bytes->size());
    check(std::holds_alternative<IdentityPublication::SyntheticLease>(in_process));
    auto& local_lease = std::get<IdentityPublication::SyntheticLease>(in_process);
    // Real root quota + ordinary file lease remain alive around the unchanged synthetic publisher.
    auto result = IdentityPublication::publish(root, local_lease, *candidate);
    check(std::holds_alternative<PublishedIdentity>(result));
    const auto& published = std::get<PublishedIdentity>(result);
    check(lease->release());
    std::cout << (published.origin == PublishedIdentity::Origin::created
        ? "{\"phase\":\"native_finished_created\"}\n"
        : "{\"phase\":\"native_finished_existing\"}\n");
    std::cout.write(reinterpret_cast<const char*>(published.exact_bytes.data()), published.exact_bytes.size());
    std::cout << '\n' << std::flush;
    return 0;
  } catch (...) {
    std::cerr << "synthetic quota interoperability failure\n";
    return 1;
  }
}
