// Private installed conformance only: no argv/environment paths, SDK health data or credentials.
#include "agent-data-ingest-v1-upgrade-binding.h"
#include "agent-data-ingest-v1-upgrade.h"
#include "agent-data-ingest-v1-upgrade-installed-config.h"
#include <CommonCrypto/CommonDigest.h>
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>
#include <array>
#include <cerrno>
#include <cstring>
#include <iterator>
#include <limits>
#include <optional>
#include <stdexcept>
#include <string>
#include <string_view>
#include <utility>

namespace healthmd_conformance {
namespace {
namespace fixture = healthmd_upgrade_installed;
static_assert(sizeof(fixture::stored_artifact) == 186);
static_assert(sizeof(fixture::normative_manifest) > 0 && sizeof(fixture::normative_manifest) <= 1048576);
static_assert(fixture::normative_manifest[sizeof(fixture::normative_manifest) - 1] != 0);
static_assert(fixture::seed == 1 || fixture::seed == 2);
static_assert(sizeof(fixture::database_root) <= 4097 && fixture::database_root[sizeof(fixture::database_root) - 1] == 0);
static_assert(sizeof(fixture::intake_root) <= 4097 && fixture::intake_root[sizeof(fixture::intake_root) - 1] == 0);
constexpr std::size_t kIncomingSize = fixture::bad_mode ? 21 : 186;
constexpr char kBadDeclaredDigest[] = "b80045610cc0ee65895580163f0e8d67fef9777e2f05cb171158fac3ba1dcba1";
constexpr char kArtifact[] = "5769a86804f5c3b6ade1f3f66025333a0f15bd03f8e4b3095625c3c3b2018bd5";
void require(bool value) { if (!value) throw std::runtime_error("native upgrade unavailable"); }
void Throw(v8::Isolate* isolate) {
  isolate->ThrowException(v8::Exception::TypeError(v8::String::NewFromUtf8Literal(isolate, "native ingest v1 upgrade unavailable")));
}
bool Field(v8::Local<v8::Context> context, v8::Local<v8::Object> object,
           const char* key, v8::Local<v8::Value> value) {
  v8::Local<v8::String> name;
  return v8::String::NewFromUtf8(v8::Isolate::GetCurrent(), key).ToLocal(&name) &&
      object->CreateDataProperty(context, name, value).FromMaybe(false);
}
v8::Local<v8::String> Text(v8::Isolate* isolate, const std::string& value) {
  require(value.size() <= static_cast<std::size_t>(std::numeric_limits<int>::max()));
  v8::Local<v8::String> out;
  require(v8::String::NewFromUtf8(isolate, value.data(), v8::NewStringType::kNormal,
                               static_cast<int>(value.size())).ToLocal(&out));
  return out;
}
std::string Argument(v8::Isolate* isolate, v8::Local<v8::Value> value, int limit) {
  require(value->IsString() && value.As<v8::String>()->Length() <= limit);
  v8::String::Utf8Value encoded(isolate, value);
  require(*encoded && encoded.length() <= static_cast<std::size_t>(limit));
  return { *encoded, static_cast<std::size_t>(encoded.length()) };
}
std::string Hash(const std::vector<std::uint8_t>& bytes) {
  require(bytes.size() == kIncomingSize);
  std::array<unsigned char, CC_SHA256_DIGEST_LENGTH> digest{};
  require(CC_SHA256(bytes.data(), static_cast<CC_LONG>(bytes.size()), digest.data()) != nullptr);
  constexpr char hex[] = "0123456789abcdef";
  std::string out;
  out.reserve(64);
  for (const auto byte : digest) { out += hex[byte >> 4]; out += hex[byte & 15]; }
  return out;
}
struct Fd {
  int value = -1;
  Fd() = default;
  ~Fd() { reset(); }
  Fd(const Fd&) = delete;
  void reset(int next = -1) noexcept { if (value >= 0) ::close(value); value = next; }
};
int Open(const char* path, int flags) {
  int fd;
  do { fd = ::open(path, flags); } while (fd < 0 && errno == EINTR);
  return fd;
}
int OpenAt(int root, const char* entry, int flags) {
  int fd;
  do { fd = ::openat(root, entry, flags); } while (fd < 0 && errno == EINTR);
  return fd;
}
struct Root {
  std::string path;
  Fd directory;
  struct stat identity{};
  explicit Root(const char* fixed) : path(fixed) {
    require(!path.empty() && path[0] == '/' && path.size() < 4096 && path.back() != '/');
    require(path.find("/.pi/rn-migration/C2-agent-data-retained-sqlite-next/private-write-installed-stage/") != std::string::npos);
    directory.reset(Open(path.c_str(), O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC));
    require(directory.value >= 0 && fstat(directory.value, &identity) == 0 && S_ISDIR(identity.st_mode));
    require(identity.st_uid == geteuid() && (identity.st_mode & 0777) == 0700);
    verify();
  }
  void verify() const {
    struct stat current{};
    require(lstat(path.c_str(), &current) == 0 && S_ISDIR(current.st_mode));
    require(current.st_dev == identity.st_dev && current.st_ino == identity.st_ino &&
            current.st_uid == geteuid() && (current.st_mode & 0777) == 0700);
  }
};
struct File {
  Root& root;
  const char* entry;
  Fd fd;
  struct stat identity{};
  File(Root& parent, const char* name, bool writable) : root(parent), entry(name) {
    root.verify();
    fd.reset(OpenAt(root.directory.value, entry,
                    (writable ? O_RDWR : O_RDONLY) | O_NONBLOCK | O_NOFOLLOW | O_CLOEXEC));
    require(fd.value >= 0 && fstat(fd.value, &identity) == 0);
    verify();
  }
  void verify() const {
    root.verify();
    struct stat held{}, current{};
    require(fstat(fd.value, &held) == 0 && fstatat(root.directory.value, entry, &current, AT_SYMLINK_NOFOLLOW) == 0);
    for (const auto* value : {&held, &current}) {
      require(S_ISREG(value->st_mode) && value->st_nlink == 1 && value->st_uid == geteuid() &&
              (value->st_mode & 0777) == 0600 && value->st_dev == identity.st_dev && value->st_ino == identity.st_ino);
    }
  }
  std::vector<std::uint8_t> read(std::size_t maximum) const {
    verify();
    struct stat state{};
    require(fstat(fd.value, &state) == 0 && state.st_size >= 0 &&
            static_cast<std::uint64_t>(state.st_size) <= maximum);
    std::vector<std::uint8_t> bytes(static_cast<std::size_t>(state.st_size));
    std::size_t offset = 0;
    while (offset < bytes.size()) {
      ssize_t count;
      do { count = pread(fd.value, bytes.data() + offset, bytes.size() - offset, static_cast<off_t>(offset)); }
      while (count < 0 && errno == EINTR);
      require(count > 0);
      offset += static_cast<std::size_t>(count);
    }
    std::uint8_t extra;
    ssize_t tail;
    do { tail = pread(fd.value, &extra, 1, static_cast<off_t>(offset)); } while (tail < 0 && errno == EINTR);
    require(tail == 0);
    verify();
    require(fstat(fd.value, &state) == 0 && state.st_size == static_cast<off_t>(bytes.size()));
    return bytes;
  }
};
struct CloseDatabase { void operator()(sqlite3* db) const noexcept { if (db) sqlite3_close_v2(db); } };
using Database = std::unique_ptr<sqlite3, CloseDatabase>;
template<class T> T Take(std::variant<T, V1UpgradeFailure> result) {
  require(std::holds_alternative<T>(result));
  return std::get<T>(std::move(result));
}
} // namespace

struct NativeIngestV1UpgradeBinding::Impl {
  enum class Phase { installed, migrated, manifest, counted, hashed, promoted, closed };
  v8::Isolate* isolate;
  v8::Global<v8::Object> receiver;
  Phase phase = Phase::installed;
  V1UpgradeBindingAudit proof;
  std::unique_ptr<Root> database_root, intake_root;
  std::unique_ptr<File> database_file, manifest_file, upload_file;
  std::unique_ptr<NativeIngestV1Upgrade> session;
  V1UpgradeSnapshot snapshot;
  std::vector<std::uint8_t> incoming;
  std::string digest;
  explicit Impl(v8::Isolate* owner) : isolate(owner) { proof.events.reserve(12); }
  void close() noexcept {
    if (phase == Phase::closed) return;
    phase = Phase::closed;
    snapshot.reset();
    if (session) { session->close(); session.reset(); }
    incoming.clear();
    upload_file.reset();
    manifest_file.reset();
    intake_root.reset();
    database_file.reset();
    database_root.reset();
    receiver.Reset();
    proof.events.push_back(V1UpgradeBindingEvent::closed); // reserve12 precedes any callback.
  }
  static Impl* Get(const v8::FunctionCallbackInfo<v8::Value>& args, int count, Phase expected) {
    if (!args.Data()->IsExternal()) return nullptr;
    auto* self = static_cast<Impl*>(args.Data().As<v8::External>()->Value());
    if (!self || self->isolate != args.GetIsolate() || self->phase == Phase::closed) return nullptr;
    if (args.Length() != count || self->phase != expected || self->receiver.IsEmpty() ||
        !args.This()->StrictEquals(self->receiver.Get(args.GetIsolate()))) {
      self->close();
      return nullptr;
    }
    return self;
  }
  static void Open(const v8::FunctionCallbackInfo<v8::Value>& args) {
    auto* isolate = args.GetIsolate();
    auto* self = Get(args, 0, Phase::installed);
    if (!self) { Throw(isolate); return; }
    try {
      require(std::strlen(fixture::database_root) == sizeof(fixture::database_root) - 1);
      require(std::strlen(fixture::intake_root) == sizeof(fixture::intake_root) - 1);
      self->database_root = std::make_unique<Root>(fixture::database_root);
      self->database_file = std::make_unique<File>(*self->database_root, "store.sqlite", true);
      const auto path = self->database_root->path + "/store.sqlite";
      sqlite3* raw = nullptr;
      const int status = sqlite3_open_v2(path.c_str(), &raw,
          SQLITE_OPEN_READWRITE | SQLITE_OPEN_FULLMUTEX | SQLITE_OPEN_NOFOLLOW, nullptr);
      Database db(raw);
      require(status == SQLITE_OK && db);
      self->database_file->verify();
      self->proof.events.push_back(V1UpgradeBindingEvent::database_admitted);
      NativeV1UpgradeProviders providers;
      providers.partition_accepted_at = [] { return std::string(fixture::accepted_at); };
      // OLD stored preimage only. No incoming root/file has been opened or inspected yet.
      self->session = Take(NativeIngestV1Upgrade::adopt(db.release(),
          {std::begin(fixture::stored_artifact), std::end(fixture::stored_artifact)},
          fixture::seed == 1 ? V1UpgradeSeed::first : V1UpgradeSeed::second, std::move(providers)));
      // This closed gate has two explicit roles: bad intake starts from exact v1;
      // good retry must reopen the exact migration-only v2 state on the same owned inode.
      // adopt already binds all typed old cells/sequence and ZERO partitions for that seed.
      require(Take(self->session->status()).schema_version == (fixture::bad_mode ? 1 : 2));
      const auto migrated = Take(self->session->migrateExisting());
      require(migrated.schema_version == 2 && !migrated.promoted);
      self->phase = Phase::migrated;
      if (fixture::bad_mode) {
        ++self->proof.migration_commits;
        self->proof.events.push_back(V1UpgradeBindingEvent::migration_committed);
      }
      // Good retry's migrateExisting is an idempotent status check, not another T1 commit.
      self->database_file->verify();
      self->snapshot = Take(self->session->snapshot());
      // Intake admission follows a new bad-role T1 or verified exact already-committed retry state.
      self->intake_root = std::make_unique<Root>(fixture::intake_root);
      require(self->database_root->identity.st_dev != self->intake_root->identity.st_dev ||
              self->database_root->identity.st_ino != self->intake_root->identity.st_ino);
      self->manifest_file = std::make_unique<File>(*self->intake_root, "manifest.json", false);
      self->upload_file = std::make_unique<File>(*self->intake_root, "upload.json", false);
      require(self->manifest_file->identity.st_dev != self->upload_file->identity.st_dev ||
              self->manifest_file->identity.st_ino != self->upload_file->identity.st_ino);
      self->proof.events.push_back(V1UpgradeBindingEvent::intake_admitted);
    } catch (...) { self->close(); Throw(isolate); }
  }
  static void Manifest(const v8::FunctionCallbackInfo<v8::Value>& args) {
    auto* isolate = args.GetIsolate();
    auto* self = Get(args, 0, Phase::migrated);
    if (!self) { Throw(isolate); return; }
    try {
      const auto bytes = self->manifest_file->read(1048576);
      require(bytes.size() == sizeof(fixture::normative_manifest) &&
              std::memcmp(bytes.data(), fixture::normative_manifest, bytes.size()) == 0);
      auto buffer = v8::ArrayBuffer::New(isolate, bytes.size());
      require(buffer->GetBackingStore() != nullptr);
      std::memcpy(buffer->GetBackingStore()->Data(), bytes.data(), bytes.size());
      self->phase = Phase::manifest;
      ++self->proof.manifest_reads;
      self->proof.events.push_back(V1UpgradeBindingEvent::manifest_read);
      args.GetReturnValue().Set(v8::Uint8Array::New(buffer, 0, bytes.size()));
    } catch (...) { self->close(); Throw(isolate); }
  }
  static void Count(const v8::FunctionCallbackInfo<v8::Value>& args) {
    auto* isolate = args.GetIsolate();
    auto* self = Get(args, 0, Phase::manifest);
    if (!self) { Throw(isolate); return; }
    try {
      self->incoming = self->upload_file->read(kIncomingSize);
      require(self->incoming.size() == kIncomingSize);
      const auto text = Text(isolate, std::to_string(self->incoming.size()));
      self->phase = Phase::counted;
      ++self->proof.incoming_reads;
      self->proof.events.push_back(V1UpgradeBindingEvent::incoming_read);
      args.GetReturnValue().Set(text);
    } catch (...) { self->close(); Throw(isolate); }
  }
  static void HashArtifact(const v8::FunctionCallbackInfo<v8::Value>& args) {
    auto* isolate = args.GetIsolate();
    auto* self = Get(args, 0, Phase::counted);
    if (!self) { Throw(isolate); return; }
    try {
      // NEVER session->readUpload: actual incoming owned bytes, read exactly once above.
      self->digest = Hash(self->incoming);
      require(self->digest == fixture::expected_incoming_sha256);
      require(fixture::bad_mode ? self->digest != kBadDeclaredDigest : self->digest == kArtifact);
      const auto text = Text(isolate, self->digest);
      self->phase = Phase::hashed;
      ++self->proof.incoming_hashes;
      self->proof.events.push_back(V1UpgradeBindingEvent::incoming_hashed);
      args.GetReturnValue().Set(text); // Actual21B bad bytes match their manifest length but reach TS checksum_invalid.
    } catch (...) { self->close(); Throw(isolate); }
  }
  static void Promote(const v8::FunctionCallbackInfo<v8::Value>& args) {
    auto* isolate = args.GetIsolate();
    auto* self = Get(args, 3, Phase::hashed);
    if (!self) { Throw(isolate); return; }
    try {
      require(!fixture::bad_mode && self->incoming.size() == 186 && self->digest == kArtifact);
      const auto date = Argument(isolate, args[0], 10);
      const auto count = Argument(isolate, args[1], 20);
      const auto digest = Argument(isolate, args[2], 64);
      require(date == "2026-03-15" && count == std::to_string(self->incoming.size()) && digest == self->digest);
      self->database_file->verify();
      // Own/freeze every V8 return field before mutation; no reentry/async callback during commit.
      const auto context = isolate->GetCurrentContext();
      const auto result = v8::Object::New(isolate);
      require(Field(context, result, "ownerDate", Text(isolate, date)) &&
              Field(context, result, "revisionId", Text(isolate, digest)) &&
              Field(context, result, "byteCountDecimal", Text(isolate, count)) &&
              Field(context, result, "completeRevisionPresent", v8::True(isolate)) &&
              Field(context, result, "partialRevisionPresent", v8::False(isolate)) &&
              result->SetIntegrityLevel(context, v8::IntegrityLevel::kFrozen).FromMaybe(false));
      const auto partition = Take(self->session->promote(self->snapshot, date, count, digest));
      require(partition.owner_date == date && partition.revision_id == digest &&
              partition.byte_count_decimal == count && partition.complete_revision_present && !partition.partial_revision_present);
      self->phase = Phase::promoted;
      self->snapshot.reset();
      ++self->proof.promotion_commits;
      self->proof.events.push_back(V1UpgradeBindingEvent::promotion_committed);
      args.GetReturnValue().Set(result);
    } catch (...) { self->close(); Throw(isolate); }
  }
};

NativeIngestV1UpgradeBinding::NativeIngestV1UpgradeBinding(std::unique_ptr<Impl> impl) : impl_(std::move(impl)) {}
NativeIngestV1UpgradeBinding::~NativeIngestV1UpgradeBinding() { close(); }
void NativeIngestV1UpgradeBinding::close() noexcept { impl_->close(); }
V1UpgradeBindingAudit NativeIngestV1UpgradeBinding::audit() const { return impl_->proof; }
std::unique_ptr<NativeIngestV1UpgradeBinding>
NativeIngestV1UpgradeBinding::install(v8::Local<v8::Context> context) {
  auto* isolate = v8::Isolate::GetCurrent();
  auto binding = std::unique_ptr<NativeIngestV1UpgradeBinding>(
      new NativeIngestV1UpgradeBinding(std::make_unique<Impl>(isolate)));
  auto* self = binding->impl_.get();
  const auto object = v8::Object::New(isolate);
  const char* names[] = {"open", "readManifest", "readArtifactByteCount", "hashArtifact", "promoteCompleteReplay"};
  const v8::FunctionCallback callbacks[] = {Impl::Open, Impl::Manifest, Impl::Count, Impl::HashArtifact, Impl::Promote};
  for (unsigned index = 0; index < 5; ++index) {
    v8::Local<v8::Function> function;
    if (!v8::Function::New(context, callbacks[index], v8::External::New(isolate, self)).ToLocal(&function) ||
        !Field(context, object, names[index], function)) return {};
  }
  if (!object->SetIntegrityLevel(context, v8::IntegrityLevel::kFrozen).FromMaybe(false) ||
      !context->Global()->DefineOwnProperty(context,
          v8::String::NewFromUtf8Literal(isolate, "__healthmdIngestV1Upgrade"), object,
          static_cast<v8::PropertyAttribute>(v8::ReadOnly | v8::DontDelete)).FromMaybe(false)) return {};
  self->receiver.Reset(isolate, object);
  return binding;
}
} // namespace healthmd_conformance
