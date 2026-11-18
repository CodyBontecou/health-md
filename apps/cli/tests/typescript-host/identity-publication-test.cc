// Kernel-only tests: no stores, HOME discovery, V8, SQLite or shared quota
// claim.
#include "identity-publication.h"

#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>

#include <cstdio>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <stdexcept>
#include <type_traits>

#include "identity-publication-fixtures.h"
using namespace healthmd_conformance;
namespace {
unsigned checks = 0;
void check(bool okay, const char* label) {
  ++checks;
  if (!okay) throw std::runtime_error(label);
}
struct Fixture {
  std::string base, root;
  Fixture() {
    char name[] = "/private/tmp/healthmd-identity-publish-XXXXXX";
    auto p = ::mkdtemp(name);
    if (!p) throw std::runtime_error("synthetic fixture root");
    base = p;
    root = base + "/root";
    check(::mkdir(root.c_str(), 0700) == 0, "private root creation");
  }
  ~Fixture() {
    std::error_code error;
    std::filesystem::remove_all(base, error);
  }
};
ExistingIdentityRoot rootAt(const std::string& p) {
  auto r = ExistingIdentityRoot::open(p);
  check(std::holds_alternative<ExistingIdentityRoot>(r), "held root admitted");
  return std::move(std::get<ExistingIdentityRoot>(r));
}
std::string read(const std::string& p) {
  std::ifstream f(p, std::ios::binary);
  check(static_cast<bool>(f), "owned file readable");
  return {std::istreambuf_iterator<char>(f), std::istreambuf_iterator<char>()};
}
void write(const std::string& p, std::string_view text) {
  int fd = ::open(p.c_str(), O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0600);
  check(fd >= 0, "owned competitor create exclusive");
  auto count = ::write(fd, text.data(), text.size());
  ::close(fd);
  check(count == static_cast<ssize_t>(text.size()), "owned competitor bytes");
}
IdentityCandidate candidate(std::size_t i = 0) {
  auto parsed = healthmd_native_prototype::decodeNativeIdentity(
      publication_oracle_fixtures[i]);
  check(
      std::holds_alternative<healthmd_native_prototype::DecodedNativeIdentity>(
          parsed),
      "actual Rust identity decoded");
  const auto& d =
      std::get<healthmd_native_prototype::DecodedNativeIdentity>(parsed);
  return {d.identity.installation_id, d.created_at.unix_seconds};
}
IdentityPublication::SyntheticLease lease(const ExistingIdentityRoot& r,
                                          std::size_t size) {
  auto result = IdentityPublication::leaseForSyntheticTest(r, size);
  check(std::holds_alternative<IdentityPublication::SyntheticLease>(result),
        "synthetic exact-size exclusive lease");
  return std::move(std::get<IdentityPublication::SyntheticLease>(result));
}
std::size_t size(const IdentityCandidate& c) {
  auto raw = IdentityPublication::serialize(c);
  check(raw.has_value(), "serialize native candidate");
  return raw->size();
}
bool failed(const IdentityPublicationResult& r, bool published = false) {
  return std::holds_alternative<IdentityPublicationFailure>(r) &&
         std::get<IdentityPublicationFailure>(r).code ==
             Failure::direct_storage_unavailable &&
         std::get<IdentityPublicationFailure>(r).our_publication_may_exist ==
             published;
}
void noTemps(const Fixture& f, const std::string& p = "") {
  for (const auto& item :
       std::filesystem::directory_iterator(p.empty() ? f.root : p))
    check(!item.path().filename().native().starts_with(".identity."),
          "owned temporary removed");
}
void created(const IdentityPublicationResult& result, std::string_view raw) {
  check(std::holds_alternative<PublishedIdentity>(result), "created success");
  const auto& v = std::get<PublishedIdentity>(result);
  check(v.origin == PublishedIdentity::Origin::created, "created origin");
  check(std::string(v.exact_bytes.begin(), v.exact_bytes.end()) == raw,
        "exact new bytes");
}
void existing(const IdentityPublicationResult& result, std::string_view raw) {
  check(std::holds_alternative<PublishedIdentity>(result),
        "winner reload success");
  const auto& v = std::get<PublishedIdentity>(result);
  check(v.origin == PublishedIdentity::Origin::existing_winner,
        "winner origin");
  check(std::string(v.exact_bytes.begin(), v.exact_bytes.end()) == raw,
        "winner ORIGINAL bytes");
}
void sourceSerialization() {
  for (std::size_t i = 0; i < publication_oracle_fixtures.size(); ++i) {
    auto c = candidate(i);
    auto out = IdentityPublication::serialize(c);
    check(out && std::string(out->begin(), out->end()) ==
                     publication_oracle_fixtures[i],
          "actual source-native UUID/time independently serialized exact");
  }
  auto normal = IdentityPublication::normalCandidate();
  check(normal.has_value(), "native OS UUID+clock provider");
  auto bytes = IdentityPublication::serialize(*normal);
  check(bytes.has_value(), "normal native serialization");
  auto decoded = healthmd_native_prototype::decodeNativeIdentity(
      {reinterpret_cast<const char*>(bytes->data()), bytes->size()});
  check(
      std::holds_alternative<healthmd_native_prototype::DecodedNativeIdentity>(
          decoded),
      "normal candidate source codec accepted");
  auto c = candidate();
  c.installation_id = {};
  check(!IdentityPublication::serialize(c),
        "new nil/non-v4 fails before publication");
  c = candidate();
  c.utc_seconds = INT64_MAX;
  check(!IdentityPublication::serialize(c),
        "timestamp overflow fails before publication");
}
void freshAndExisting() {
  Fixture f;
  auto root = rootAt(f.root);
  auto c = candidate();
  {
    auto guard = lease(root, size(c));
    auto result = IdentityPublication::publish(root, guard, c);
    created(result, publication_oracle_fixtures[0]);
    check(failed(IdentityPublication::publish(root, guard, c)),
          "one-shot consumed lease cannot replay");
  }
  auto raw = read(f.root + "/identity.json");
  check(raw == publication_oracle_fixtures[0], "installed source bytes");
  struct stat s{};
  check(::lstat((f.root + "/identity.json").c_str(), &s) == 0 &&
            (s.st_mode & 0777) == 0600 && s.st_nlink == 1,
        "private regular single-link identity");
  noTemps(f);
  auto other = candidate(1);
  auto guard = lease(root, size(other));
  existing(IdentityPublication::publish(root, guard, other), raw);
  check(read(f.root + "/identity.json") == raw,
        "existing identity never rewritten");
}
void leaseOwnership() {
  Fixture a, b;
  auto root = rootAt(a.root), foreign = rootAt(b.root);
  auto c = candidate();
  {
    auto guard = lease(root, size(c));
    check(std::holds_alternative<IdentityPublicationFailure>(
              IdentityPublication::leaseForSyntheticTest(root, size(c))),
          "duplicate active lease rejects without blocking");
    check(failed(IdentityPublication::publish(foreign, guard, c)),
          "foreign-root lease rejected");
    check(!std::filesystem::exists(b.root + "/identity.json"),
          "foreign root untouched");
    created(IdentityPublication::publish(root, guard, c),
            publication_oracle_fixtures[0]);
  }
  Fixture bad;
  auto badRoot = rootAt(bad.root);
  auto wrong = lease(badRoot, size(c) + 1);
  check(failed(IdentityPublication::publish(badRoot, wrong, c)),
        "reservation byte mismatch fails before mutation");
  check(std::filesystem::is_empty(bad.root), "bad reservation creates nothing");
  Fixture modes;
  auto modeRoot = rootAt(modes.root);
  check(::chmod(modes.root.c_str(), 0755) == 0, "synthetic unsafe root mode");
  check(std::holds_alternative<IdentityPublicationFailure>(
            IdentityPublication::leaseForSyntheticTest(modeRoot, size(c))),
        "publication requires already-private root; no chmod");
  // Shared mutex storage survives root destruction until lease RAII release.
  std::optional<ExistingIdentityRoot> lifetime(rootAt(b.root));
  auto live = lease(*lifetime, size(c));
  lifetime.reset();
}
void winnerFrontiers() {
  auto c = candidate();
  const auto winnerRaw = publication_oracle_fixtures[1];
  for (int which = 0; which < 3; ++which) {
    Fixture f;
    auto root = rootAt(f.root);
    auto guard = lease(root, size(c));
    IdentityPublicationHooks hooks;
    hooks.before_link = [&] {
      write(f.root + "/identity.json",
            which == 1 ? std::string_view("not json") : winnerRaw);
    };
    if (which == 2)
      hooks.after_no_replace = [&] {
        check(::unlink((f.root + "/identity.json").c_str()) == 0,
              "synthetic winner removed after no-replace");
      };
    auto result = IdentityPublication::publish(root, guard, c, hooks);
    if (which == 0)
      existing(result, winnerRaw);
    else
      check(failed(result),
            "corrupt/missing winner fails closed without regeneration");
    if (which == 1)
      check(read(f.root + "/identity.json") == "not json",
            "corrupt competitor never reset");
    if (which == 2)
      check(!std::filesystem::exists(f.root + "/identity.json"),
            "missing winner never recreated");
    noTemps(f);
  }
  Fixture old;
  write(old.root + "/identity.json", "not json");
  auto root = rootAt(old.root);
  auto guard = lease(root, size(c));
  check(failed(IdentityPublication::publish(root, guard, c)),
        "pre-existing malformed identity fails closed");
  noTemps(old);
}
void faultOutcomes() {
  auto c = candidate();
  for (auto fault :
       {IdentityPublicationFault::write, IdentityPublicationFault::file_sync,
        IdentityPublicationFault::directory_sync}) {
    Fixture f;
    auto root = rootAt(f.root);
    {
      auto guard = lease(root, size(c));
      IdentityPublicationHooks hooks;
      hooks.fault = fault;
      auto result = IdentityPublication::publish(root, guard, c, hooks);
      check(failed(result, fault == IdentityPublicationFault::directory_sync),
            "injected exact frontier disposition");
    }
    noTemps(f);
    if (fault == IdentityPublicationFault::directory_sync) {
      check(read(f.root + "/identity.json") == publication_oracle_fixtures[0],
            "published-but-error retains sole installed identity");
      auto guard = lease(root, size(c));
      existing(IdentityPublication::publish(root, guard, c),
               publication_oracle_fixtures[0]);
    } else
      check(!std::filesystem::exists(f.root + "/identity.json"),
            "pre-link fault creates no identity");
  }
}
void rootBinding() {
  auto c = candidate();
  {
    Fixture f;
    auto root = rootAt(f.root);
    auto guard = lease(root, size(c));
    check(::rename(f.root.c_str(), (f.root + "-held").c_str()) == 0 &&
              ::mkdir(f.root.c_str(), 0700) == 0,
          "replace lexical root before publish");
    check(failed(IdentityPublication::publish(root, guard, c)),
          "pre-check replacement rejects");
    check(std::filesystem::is_empty(f.root) &&
              std::filesystem::is_empty(f.root + "-held"),
          "neither root mutated");
  }
  {
    Fixture f;
    auto root = rootAt(f.root);
    auto guard = lease(root, size(c));
    IdentityPublicationHooks hooks;
    hooks.after_root_verified = [&] {
      check(::rename(f.root.c_str(), (f.root + "-held").c_str()) == 0 &&
                ::mkdir(f.root.c_str(), 0700) == 0,
            "replace root AFTER verified");
    };
    created(IdentityPublication::publish(root, guard, c, hooks),
            publication_oracle_fixtures[0]);
    check(std::filesystem::is_empty(f.root), "replacement root untouched");
    check(
        read(f.root + "-held/identity.json") == publication_oracle_fixtures[0],
        "SAME held directory receives publication");
    noTemps(f, f.root + "-held");
  }
}
void unsafeEntries() {
  auto c = candidate();
  for (int which = 0; which < 3; ++which) {
    Fixture f;
    auto root = rootAt(f.root);
    if (which == 0) {
      write(f.base + "/sentinel", "sentinel");
      check(::symlink((f.base + "/sentinel").c_str(),
                      (f.root + "/identity.json").c_str()) == 0,
            "synthetic final symlink");
    } else if (which == 1)
      check(::mkdir((f.root + "/identity.json").c_str(), 0700) == 0,
            "synthetic directory");
    else
      check(::mkfifo((f.root + "/identity.json").c_str(), 0600) == 0,
            "synthetic FIFO");
    auto guard = lease(root, size(c));
    check(failed(IdentityPublication::publish(root, guard, c)),
          "unsafe identity entry rejects before temp/write");
    noTemps(f);
    if (which == 0)
      check(read(f.base + "/sentinel") == "sentinel",
            "symlink target unchanged");
  }
}
}  // namespace
static_assert(
    !std::is_copy_constructible_v<IdentityPublication::SyntheticLease>);
static_assert(
    std::is_nothrow_move_constructible_v<IdentityPublication::SyntheticLease>);
int main(int argc, char**) {
  try {
    check(argc == 1, "no path/argv controls");
    sourceSerialization();
    freshAndExisting();
    leaseOwnership();
    winnerFrontiers();
    faultOutcomes();
    rootBinding();
    unsafeEntries();
    std::printf(
        "native identity publication kernel: %u checks PASS; synthetic lease "
        "only\n",
        checks);
    return 0;
  } catch (const std::exception& error) {
    std::fprintf(stderr, "synthetic publication check failed: %s\n",
                 error.what());
    return 1;
  }
}
