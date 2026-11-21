#include "agent-data-ingest-fresh-binding.h"
#include "agent-data-ingest-fresh-config.h"
#if defined(HEALTHMD_SYNTHETIC_INGEST_FRESH_OS_PROVIDERS)
#include "agent-data-ingest-fresh-os-providers.h"
#else
#include "agent-data-ingest-fresh-providers.h"
#endif
#include "agent-data-ingest-fresh-store.h"
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>
#include <cstdio>
#include <cstring>
#include <iterator>
#include <stdexcept>
#include <string_view>
#include <utility>

namespace healthmd_conformance {
namespace {
static_assert(sizeof(healthmd_ingest_fresh_manifest) > 0 && sizeof(healthmd_ingest_fresh_manifest) <= 1048576);
constexpr bool isMalformed = healthmd_ingest_fresh_malformed;
constexpr bool isChecksumRejection = healthmd_ingest_fresh_checksum_rejection;
static_assert(!isMalformed || !isChecksumRejection);
#if defined(HEALTHMD_SYNTHETIC_INGEST_FINALIZED_PARTIAL)
static_assert(HEALTHMD_SYNTHETIC_INGEST_FINALIZED_PARTIAL == 1);
constexpr bool isFinalizedPartial = true;
#else
constexpr bool isFinalizedPartial = false;
#endif
static_assert(!isFinalizedPartial || (!isMalformed && !isChecksumRejection));
static_assert(sizeof(healthmd_ingest_fresh_upload) ==
              (isMalformed || isChecksumRejection ? 21 : (isFinalizedPartial ? 184 : 186)));
#if defined(HEALTHMD_SYNTHETIC_INGEST_FALLBACK)
static_assert(isMalformed && HEALTHMD_SYNTHETIC_INGEST_FALLBACK == 1);
#else
static_assert(!isMalformed);
#endif
#if defined(HEALTHMD_SYNTHETIC_INGEST_CHECKSUM_REJECTION)
static_assert(isChecksumRejection && HEALTHMD_SYNTHETIC_INGEST_CHECKSUM_REJECTION == 1);
#else
static_assert(!isChecksumRejection);
#endif
static_assert(sizeof(healthmd_ingest_fresh_database_path) > 1 && sizeof(healthmd_ingest_fresh_database_path) <= 4097);
constexpr std::string_view databaseName = "store.sqlite";
constexpr int maximumIndexBytes = 4096;

using Args = v8::FunctionCallbackInfo<v8::Value>;
using Context = v8::Local<v8::Context>;
using Value = v8::Local<v8::Value>;
using Object = v8::Local<v8::Object>;

void Throw(v8::Isolate* isolate) {
  isolate->ThrowException(v8::Exception::TypeError(
      v8::String::NewFromUtf8Literal(isolate, "native fresh ingest unavailable")));
}
v8::MaybeLocal<v8::String> Text(v8::Isolate* isolate, std::string_view value) {
  return v8::String::NewFromUtf8(isolate, value.data(), v8::NewStringType::kNormal,
                                static_cast<int>(value.size()));
}
std::optional<std::string> BoundedText(v8::Isolate* isolate, Value value, int maximum) {
  if (value.IsEmpty() || !value->IsString() || value.As<v8::String>()->Length() > maximum) return {};
  v8::String::Utf8Value utf8(isolate, value);
  if (!*utf8 || utf8.length() > static_cast<std::size_t>(maximum)) return {};
  return std::string(*utf8, utf8.length());
}
bool Put(Context context, Object object, const char* name, Value value) {
  v8::Local<v8::String> key;
  return Text(v8::Isolate::GetCurrent(), name).ToLocal(&key) &&
      object->CreateDataProperty(context, key, value).FromMaybe(false);
}
bool PutText(Context context, Object object, const char* name, const std::string& string) {
  v8::Local<v8::String> value;
  return Text(v8::Isolate::GetCurrent(), string).ToLocal(&value) && Put(context, object, name, value);
}
class OwnedFd {
 public:
  explicit OwnedFd(int fd) : fd_(fd) {}
  ~OwnedFd() { if (fd_ >= 0) ::close(fd_); }
  OwnedFd(const OwnedFd&) = delete;
  OwnedFd& operator=(const OwnedFd&) = delete;
  int get() const { return fd_; }

 private:
  int fd_;
};
struct CloseDatabase {
  void operator()(sqlite3* db) const { if (db) sqlite3_close_v2(db); }
};
using Database = std::unique_ptr<sqlite3, CloseDatabase>;

bool SameFile(const struct stat& a, const struct stat& b) {
  return a.st_dev == b.st_dev && a.st_ino == b.st_ino;
}
Database OpenOwnedAbsentDatabase() {
  const std::string path(healthmd_ingest_fresh_database_path, sizeof(healthmd_ingest_fresh_database_path) - 1);
  if (!path.starts_with('/') || path.find('\0') != std::string::npos) return {};
  const auto separator = path.rfind('/');
  if (path.substr(separator + 1) != databaseName || separator == 0) return {};

  const std::string parent = path.substr(0, separator);
  OwnedFd root(::open(parent.c_str(), O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC));
  struct stat owner{}, initial{}, live{}, currentParent{};
  if (root.get() < 0 || fstat(root.get(), &owner) != 0 || !S_ISDIR(owner.st_mode) ||
      owner.st_uid != geteuid() || (owner.st_mode & 0777) != 0700) return {};
  OwnedFd file(openat(root.get(), databaseName.data(), O_RDWR | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0600));
  if (file.get() < 0 || fstat(file.get(), &initial) != 0 || !S_ISREG(initial.st_mode) ||
      initial.st_uid != geteuid() || (initial.st_mode & 0777) != 0600 || initial.st_nlink != 1) return {};

  // The path belongs to the test process. This identity check does not qualify a
  // general SQLite VFS for untrusted parent directories or same-user concurrent mutation.
  sqlite3* raw = nullptr;
  const int status = sqlite3_open_v2(path.c_str(), &raw,
      SQLITE_OPEN_READWRITE | SQLITE_OPEN_FULLMUTEX | SQLITE_OPEN_NOFOLLOW, nullptr);
  Database db(raw);
  if (status != SQLITE_OK || !db || lstat(parent.c_str(), &currentParent) != 0 ||
      !S_ISDIR(currentParent.st_mode) || !SameFile(owner, currentParent) ||
      fstatat(root.get(), databaseName.data(), &live, AT_SYMLINK_NOFOLLOW) != 0 ||
      !S_ISREG(live.st_mode) || !SameFile(initial, live)) return {};
  return db;
}

class IndexDecoder {
 public:
  explicit IndexDecoder(Context context) : context_(context), isolate_(v8::Isolate::GetCurrent()) {}

  std::optional<FreshDerivedIndex> decode(Value input) {
    const auto encoded = BoundedText(isolate_, input, maximumIndexBytes);
    if (!encoded) return {};
    v8::Local<v8::String> source;
    Value parsed;
    if (!Text(isolate_, *encoded).ToLocal(&source) || !v8::JSON::Parse(context_, source).ToLocal(&parsed)) return {};
    try {
      const auto index = exactObject(parsed, 2);
      const auto artifact = exactObject(field(index, "artifact"), 9);
      const auto schema = exactObject(single(field(artifact, "schemas")), 2);
      FreshArtifactIndex a{
        text(artifact, "artifact_id", 64), text(artifact, "relative_path", 72),
        text(artifact, "byte_count_decimal", 20), text(artifact, "media_type", 32),
        text(artifact, "physical_format", 16), text(artifact, "capture_status", 16),
        {{text(schema, "schema", 32), optionalText(schema, "schema_version_decimal", 20)}},
        {}, text(artifact, "record_count_decimal", 20),
      };
      const auto details = field(artifact, "detail_levels");
      const auto records = field(index, "records");
      if (isMalformed) {
        requireEmptyArray(details);
        requireEmptyArray(records);
        return FreshDerivedIndex{std::move(a), {}};
      }
      a.detail_levels.push_back(text(single(details), 16));
      const auto record = exactObject(single(records), 12);
      const auto locator = exactObject(field(record, "locator"), 2);
      FreshRecordIndex r{
        text(record, "record_id", 64), text(record, "artifact_id", 64),
        text(locator, "type", 24), text(locator, "pointer", 64),
        {text(single(field(record, "metric_ids")), 96)},
        text(record, "source_id", 32), text(record, "source_schema", 32),
        optionalText(record, "source_schema_version_decimal", 20), text(record, "detail_level", 16),
        optionalText(record, "owner_date", 10), optionalText(record, "start_time", 40),
        optionalText(record, "end_time", 40), text(record, "capture_status", 16),
      };
      return FreshDerivedIndex{std::move(a), {std::move(r)}};
    } catch (const InvalidIndex&) {
      return {};
    }
  }

 private:
  struct InvalidIndex {};
  Context context_;
  v8::Isolate* isolate_;

  Object exactObject(Value value, uint32_t size) {
    if (!value->IsObject() || value->IsArray()) throw InvalidIndex{};
    auto object = value.As<v8::Object>();
    v8::Local<v8::Array> properties;
    if (!object->GetOwnPropertyNames(context_).ToLocal(&properties) || properties->Length() != size) throw InvalidIndex{};
    return object;
  }
  Value field(Object object, const char* name) {
    v8::Local<v8::String> key;
    Value value;
    if (!Text(isolate_, name).ToLocal(&key) || !object->HasOwnProperty(context_, key).FromMaybe(false) ||
        !object->Get(context_, key).ToLocal(&value)) throw InvalidIndex{};
    return value;
  }
  void requireEmptyArray(Value value) {
    if (!value->IsArray() || value.As<v8::Array>()->Length() != 0) throw InvalidIndex{};
  }
  Value single(Value value) {
    Value entry;
    if (!value->IsArray() || value.As<v8::Array>()->Length() != 1 ||
        !value.As<v8::Array>()->Get(context_, 0).ToLocal(&entry)) throw InvalidIndex{};
    return entry;
  }
  std::string text(Value value, int maximum) {
    auto decoded = BoundedText(isolate_, value, maximum);
    if (!decoded) throw InvalidIndex{};
    return *decoded;
  }
  std::string text(Object object, const char* name, int maximum) {
    return text(field(object, name), maximum);
  }
  std::optional<std::string> optionalText(Object object, const char* name, int maximum) {
    Value value = field(object, name);
    if (value->IsNull()) return {};
    return text(value, maximum);
  }
};
}

struct NativeIngestFreshBinding::Impl {
  enum class Stage { unopened, opened, manifest, count, verified, upload, uploadHash, recordHash, consumed, closed };
  v8::Isolate* isolate;
  Stage stage = Stage::unopened;
  std::unique_ptr<NativeIngestFreshStore> session;
  FreshUpload upload;
  std::string ownerDate;

  explicit Impl(v8::Isolate* isolate) : isolate(isolate) {}
  void close() noexcept {
    stage = Stage::closed;
    upload.reset();
    if (session) session->close();
    session.reset();
  }
  static Impl* Get(const Args& args, int count, Stage required) {
    if (args.Length() != count || !args.Data()->IsExternal()) return nullptr;
    auto* binding = static_cast<Impl*>(args.Data().As<v8::External>()->Value());
    if (!binding || binding->isolate != args.GetIsolate() || binding->stage != required) return nullptr;
    return binding;
  }
  void setText(const Args& args, const std::string& value, Stage next) {
    v8::Local<v8::String> text;
    if (!Text(isolate, value).ToLocal(&text)) return Throw(isolate);
    stage = next;
    args.GetReturnValue().Set(text);
  }
  void setBytes(const Args& args, const std::uint8_t* bytes, std::size_t size, Stage next) {
    auto buffer = v8::ArrayBuffer::New(isolate, size);
    std::memcpy(buffer->GetBackingStore()->Data(), bytes, size);
    stage = next;
    args.GetReturnValue().Set(v8::Uint8Array::New(buffer, 0, size));
  }
  static void Open(const Args& args) {
    auto* binding = Get(args, 0, Stage::unopened);
    if (!binding) return Throw(args.GetIsolate());
    try {
#if defined(HEALTHMD_SYNTHETIC_INGEST_FRESH_OS_PROVIDERS)
      auto providers = nativeFreshOsProviders();
#else
      NativeFreshProviders providers{
        [] { return std::string(healthmd_fresh_test_store_id); },
        [] {
          if constexpr (isChecksumRejection) throw std::logic_error("unavailable");
          return std::string(healthmd_fresh_test_first_imported_at);
        },
        [] {
          if constexpr (isChecksumRejection) throw std::logic_error("unavailable");
          return std::string(healthmd_fresh_test_partition_accepted_at);
        },
        [](FreshWritePhase phase) {
          if (phase == FreshWritePhase::initialization && healthmd_fresh_abort_initialization) {
            std::fputs("healthmd: synthetic fresh initialization commit hook\n", stderr);
            return true;
          }
          if (phase == FreshWritePhase::promotion && healthmd_fresh_abort_promotion) {
            std::fputs("healthmd: synthetic fresh promotion commit hook\n", stderr);
            return true;
          }
          return false;
        },
      };
#endif
      std::vector<std::uint8_t> bytes(std::begin(healthmd_ingest_fresh_upload), std::end(healthmd_ingest_fresh_upload));
      auto db = OpenOwnedAbsentDatabase();
      if (!db) { binding->close(); return Throw(binding->isolate); }
      constexpr FreshPayloadScope scope = isChecksumRejection ? FreshPayloadScope::apple_v8_checksum_mismatch_fixture
          : isMalformed ? FreshPayloadScope::apple_v8_malformed_json
          : isFinalizedPartial ? FreshPayloadScope::apple_v8_finalized_partial_steps
                               : FreshPayloadScope::apple_v8_single_steps;
      auto opened = NativeIngestFreshStore::initialize(db.release(), std::move(bytes), std::move(providers), scope);
      auto* owner = std::get_if<std::unique_ptr<NativeIngestFreshStore>>(&opened);
      if (!owner || !*owner) { binding->close(); return Throw(binding->isolate); }
      binding->session = std::move(*owner);
      binding->stage = Stage::opened;
    } catch (...) { binding->close(); Throw(binding->isolate); }
  }
  static void Manifest(const Args& args) {
    auto* binding = Get(args, 0, Stage::opened);
    if (!binding) return Throw(args.GetIsolate());
    binding->setBytes(args, healthmd_ingest_fresh_manifest, sizeof(healthmd_ingest_fresh_manifest), Stage::manifest);
  }
  static void Count(const Args& args) {
    auto* binding = Get(args, 0, Stage::manifest);
    if (!binding) return Throw(args.GetIsolate());
    auto count = binding->session->byteCount();
    const auto* value = std::get_if<std::string>(&count);
    if (!value) return Throw(binding->isolate);
    binding->setText(args, *value, Stage::count);
  }
  static void ArtifactDigest(const Args& args) {
    auto* binding = Get(args, 0, Stage::count);
    if (!binding) return Throw(args.GetIsolate());
    auto digest = binding->session->sha256();
    const auto* value = std::get_if<std::string>(&digest);
    if (!value) return Throw(binding->isolate);
    binding->setText(args, *value, Stage::verified);
  }
  static void ReadUpload(const Args& args) {
    auto* binding = Get(args, 3, Stage::verified);
    if (!binding) return Throw(args.GetIsolate());
    try {
      const auto date = BoundedText(binding->isolate, args[0], 10);
      const auto count = BoundedText(binding->isolate, args[1], 20);
      const auto digest = BoundedText(binding->isolate, args[2], 64);
      if (!date || !count || !digest) return Throw(binding->isolate);
      auto prepared = binding->session->prepare(*date, *count, *digest);
      auto* token = std::get_if<FreshUpload>(&prepared);
      if (!token || !*token) return Throw(binding->isolate);
      binding->upload = *token;
      auto read = binding->session->readUpload(binding->upload);
      const auto* bytes = std::get_if<std::vector<std::uint8_t>>(&read);
      if (!bytes || bytes->size() != sizeof(healthmd_ingest_fresh_upload)) return Throw(binding->isolate);
      binding->ownerDate = *date;
      binding->setBytes(args, bytes->data(), bytes->size(), Stage::upload);
    } catch (...) { binding->close(); Throw(binding->isolate); }
  }
  static void HashInput(const Args& args) {
    auto* binding = Get(args, 1, Stage::upload);
    if (!binding && !isMalformed) binding = Get(args, 1, Stage::uploadHash);
    if (!binding || !args[0]->IsUint8Array()) return Throw(args.GetIsolate());
    try {
      const bool hashingUpload = binding->stage == Stage::upload;
      const std::size_t size = hashingUpload ? sizeof(healthmd_ingest_fresh_upload) : 185;
      auto view = args[0].As<v8::Uint8Array>();
      auto buffer = view->Buffer();
      if (buffer->IsSharedArrayBuffer() || buffer->WasDetached() || view->ByteLength() != size) return Throw(binding->isolate);
      std::vector<std::uint8_t> bytes(size);
      if (view->CopyContents(bytes.data(), bytes.size()) != size) return Throw(binding->isolate);
      auto result = binding->session->hashIndex(binding->upload,
          hashingUpload ? FreshIndexTranscript::upload : FreshIndexTranscript::record_identity, bytes);
      const auto* digest = std::get_if<std::string>(&result);
      if (!digest) return Throw(binding->isolate);
      binding->setText(args, *digest, hashingUpload ? Stage::uploadHash : Stage::recordHash);
    } catch (...) { binding->close(); Throw(binding->isolate); }
  }
  static void Promote(const Args& args) {
    auto* binding = Get(args, 4, isMalformed ? Stage::uploadHash : Stage::recordHash);
    if (!binding) return Throw(args.GetIsolate());
    auto* isolate = binding->isolate;
    try {
      const auto date = BoundedText(isolate, args[0], 10);
      const auto count = BoundedText(isolate, args[1], 20);
      const auto digest = BoundedText(isolate, args[2], 64);
      const auto context = isolate->GetCurrentContext();
      auto index = IndexDecoder(context).decode(args[3]);
      if (!date || *date != binding->ownerDate || !count || !digest || !index ||
          (!isMalformed && index->records.front().owner_date != date) ||
          index->artifact.byte_count_decimal != *count || index->artifact.artifact_id != *digest) return Throw(isolate);

      // Prepare the entire return value ahead of invoking the single durable mutation.
      auto reply = v8::Object::New(isolate);
      if (!PutText(context, reply, "ownerDate", *date) || !PutText(context, reply, "revisionId", *digest) ||
          !PutText(context, reply, "byteCountDecimal", *count) ||
          !Put(context, reply, "completeRevisionPresent", v8::Boolean::New(isolate, !isFinalizedPartial)) ||
          !Put(context, reply, "partialRevisionPresent", v8::Boolean::New(isolate, isFinalizedPartial)) ||
          (isFinalizedPartial && !PutText(context, reply, "coveredOwnerDate", *date)) ||
          !reply->SetIntegrityLevel(context, v8::IntegrityLevel::kFrozen).FromMaybe(false)) return Throw(isolate);
      const auto persisted = binding->session->commit(binding->upload, *index);
      const auto* state = std::get_if<IngestFreshPartition>(&persisted);
      if (!state || state->owner_date != *date || state->byte_count_decimal != *count || state->revision_id != *digest ||
          state->complete_revision_present == isFinalizedPartial ||
          state->partial_revision_present != isFinalizedPartial ||
          state->covered_owner_date != (isFinalizedPartial ? date : std::nullopt)) {
        binding->close();
        return Throw(isolate);
      }
      binding->stage = Stage::consumed;
      binding->upload.reset();
      args.GetReturnValue().Set(reply);
    } catch (...) { binding->close(); Throw(isolate); }
  }
};

NativeIngestFreshBinding::NativeIngestFreshBinding(std::unique_ptr<Impl> impl) : impl_(std::move(impl)) {}
NativeIngestFreshBinding::~NativeIngestFreshBinding() { close(); }
void NativeIngestFreshBinding::close() noexcept { impl_->close(); }
std::unique_ptr<NativeIngestFreshBinding> NativeIngestFreshBinding::install(Context context) {
  auto* isolate = v8::Isolate::GetCurrent();
  auto binding = std::unique_ptr<NativeIngestFreshBinding>(new NativeIngestFreshBinding(std::make_unique<Impl>(isolate)));
  auto object = v8::Object::New(isolate);
  const char* names[] = {"open", "readManifest", "readArtifactByteCount", "hashArtifact", "readVerifiedArtifact",
                         "hashIndexInput", "promoteCompleteFresh"};
  const v8::FunctionCallback callbacks[] = {Impl::Open, Impl::Manifest, Impl::Count, Impl::ArtifactDigest,
                                             Impl::ReadUpload, Impl::HashInput, Impl::Promote};
  const auto count = isChecksumRejection ? std::size_t{4} : std::size(names);
  for (std::size_t n = 0; n < count; ++n) {
    v8::Local<v8::Function> fn;
    if (!v8::Function::New(context, callbacks[n], v8::External::New(isolate, binding->impl_.get())).ToLocal(&fn) ||
        !Put(context, object, names[n], fn)) return {};
  }
  if (!object->SetIntegrityLevel(context, v8::IntegrityLevel::kFrozen).FromMaybe(false) ||
      !context->Global()->DefineOwnProperty(context, v8::String::NewFromUtf8Literal(isolate, "__healthmdIngestFresh"),
          object, static_cast<v8::PropertyAttribute>(v8::ReadOnly | v8::DontDelete)).FromMaybe(false)) return {};
  return binding;
}
}
