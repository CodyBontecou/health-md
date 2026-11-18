#include "legacy-failed-job-binding.h"

#include <limits>
#include <utility>
namespace healthmd_conformance {
namespace {
void fail(v8::Isolate* i) {
  i->ThrowException(v8::Exception::TypeError(v8::String::NewFromUtf8Literal(
      i, "Private failed job status unavailable.")));
}
bool field(v8::Local<v8::Context> c, v8::Local<v8::Object> o, const char* key,
           v8::Local<v8::Value> v) {
  v8::Local<v8::String> name;
  return v8::String::NewFromUtf8(v8::Isolate::GetCurrent(), key)
             .ToLocal(&name) &&
         o->CreateDataProperty(c, name, v).FromMaybe(false);
}
bool stringField(v8::Local<v8::Context> c, v8::Local<v8::Object> o,
                 const char* key, const std::string& v) {
  if (v.size() > static_cast<std::size_t>(std::numeric_limits<int>::max()))
    return false;
  v8::Local<v8::String> text;
  return v8::String::NewFromUtf8(v8::Isolate::GetCurrent(), v.data(),
                                 v8::NewStringType::kNormal,
                                 static_cast<int>(v.size()))
             .ToLocal(&text) &&
         field(c, o, key, text);
}
}  // namespace
struct LegacyFailedJobBinding::Impl {
  v8::Isolate* isolate;
  std::unique_ptr<LegacyFailedJobOwner> owner;
  Impl(v8::Isolate* i, std::unique_ptr<LegacyFailedJobOwner> o)
      : isolate(i), owner(std::move(o)) {}
#if defined(HEALTHMD_SYNTHETIC_LEGACY_FAILED_RESUME_ROUTER)
  static void RefuseResume(const v8::FunctionCallbackInfo<v8::Value>& a) {
    auto* i = a.GetIsolate();
    if (a.Length() != 0 || !a.Data()->IsExternal()) {
      fail(i);
      return;
    }
    auto* self = static_cast<Impl*>(a.Data().As<v8::External>()->Value());
    if (!self || self->isolate != i || !self->owner) {
      fail(i);
      return;
    }
    try {
      auto view = self->owner->refuseResume();
      if (!view) {
        fail(i);
        return;
      }
      auto c = i->GetCurrentContext();
      auto result = v8::Object::New(i);
      if (!field(c, result, "version", v8::Integer::New(i, 1)) ||
          !stringField(c, result, "outcome", "job_not_resumable") ||
          !stringField(c, result, "jobId", view->job_id) ||
          !stringField(c, result, "state", "failed") ||
          !result->SetIntegrityLevel(c, v8::IntegrityLevel::kFrozen)
               .FromMaybe(false)) {
        fail(i);
        return;
      }
      a.GetReturnValue().Set(result);
    } catch (...) {
      fail(i);
    }
  }
#endif
#if defined(HEALTHMD_SYNTHETIC_LEGACY_EXPIRED_JOB_ROUTER)
  template <bool Resume>
  static void Expiry(const v8::FunctionCallbackInfo<v8::Value>& a) {
    auto* i = a.GetIsolate();
    if (a.Length() != 0 || !a.Data()->IsExternal()) {
      fail(i);
      return;
    }
    auto* self = static_cast<Impl*>(a.Data().As<v8::External>()->Value());
    if (!self || self->isolate != i || !self->owner) {
      fail(i);
      return;
    }
    try {
      auto view = self->owner->expiryOutcome(Resume);
      if (!view) {
        fail(i);
        return;
      }
      auto c = i->GetCurrentContext();
      auto result = v8::Object::New(i);
      if (!field(c, result, "version", v8::Integer::New(i, 1)) ||
          !stringField(c, result, "outcome",
                       Resume ? "job_expired" : "job_not_found") ||
          !stringField(c, result, "jobId", view->job_id) ||
          !result->SetIntegrityLevel(c, v8::IntegrityLevel::kFrozen)
               .FromMaybe(false)) {
        fail(i);
        return;
      }
      a.GetReturnValue().Set(result);
    } catch (...) {
      fail(i);
    }
  }
#else
  static void Load(const v8::FunctionCallbackInfo<v8::Value>& a) {
    auto* i = a.GetIsolate();
    if (a.Length() != 0 || !a.Data()->IsExternal()) {
      fail(i);
      return;
    }
    auto* self = static_cast<Impl*>(a.Data().As<v8::External>()->Value());
    if (!self || self->isolate != i || !self->owner) {
      fail(i);
      return;
    }
    try {
      auto view = self->owner->load();
      if (!view) {
        fail(i);
        return;
      }
      auto c = i->GetCurrentContext();
      auto result = v8::Object::New(i);
      if (!field(c, result, "version", v8::Integer::New(i, 1)) ||
          !stringField(c, result, "state", "failed") ||
          !stringField(c, result, "jobId", view->job_id) ||
          !stringField(c, result, "sessionId", view->session_id) ||
          !stringField(c, result, "createdAt", view->created_at) ||
          !stringField(c, result, "updatedAt", view->updated_at) ||
          !stringField(c, result, "expiresAt", view->expires_at) ||
          !stringField(c, result, "committedBytes", view->committed_bytes) ||
          !stringField(c, result, "committedPartitions",
                       view->committed_partitions) ||
          !stringField(c, result, "processedDays", view->processed_days) ||
          !(view->total_days
                ? stringField(c, result, "totalDays", *view->total_days)
                : field(c, result, "totalDays", v8::Null(i))) ||
          !result->SetIntegrityLevel(c, v8::IntegrityLevel::kFrozen)
               .FromMaybe(false)) {
        fail(i);
        return;
      }
      a.GetReturnValue().Set(result);
    } catch (...) {
      fail(i);
    }
  }
#endif
};
LegacyFailedJobBinding::LegacyFailedJobBinding(std::unique_ptr<Impl> p)
    : impl_(std::move(p)) {}
LegacyFailedJobBinding::~LegacyFailedJobBinding() = default;
LegacyFailedJobStats LegacyFailedJobBinding::stats() const noexcept {
  return impl_ && impl_->owner ? impl_->owner->stats() : LegacyFailedJobStats{};
}
std::unique_ptr<LegacyFailedJobBinding> LegacyFailedJobBinding::install(
    v8::Local<v8::Context> c) {
  auto* i = v8::Isolate::GetCurrent();
  if (!i) return {};
  auto owner = LegacyFailedJobOwner::open();
  if (!owner) return {};
  auto binding = std::unique_ptr<LegacyFailedJobBinding>(
      new LegacyFailedJobBinding(std::make_unique<Impl>(i, std::move(owner))));
  auto object = v8::Object::New(i);
  v8::Local<v8::Function> callback;
  if (
#if defined(HEALTHMD_SYNTHETIC_LEGACY_EXPIRED_JOB_ROUTER)
      !v8::Function::New(c, Impl::Expiry<false>,
                         v8::External::New(i, binding->impl_.get()))
           .ToLocal(&callback) ||
      !field(c, object, "loadMissingV1JobStatus", callback) ||
      !v8::Function::New(c, Impl::Expiry<true>,
                         v8::External::New(i, binding->impl_.get()))
           .ToLocal(&callback) ||
      !field(c, object, "refuseExpiredV1JobResume", callback) ||
#else
      !v8::Function::New(c, Impl::Load,
                         v8::External::New(i, binding->impl_.get()))
           .ToLocal(&callback) ||
      !field(c, object, "loadFailedV1JobStatus", callback) ||
#if defined(HEALTHMD_SYNTHETIC_LEGACY_FAILED_RESUME_ROUTER)
      !v8::Function::New(c, Impl::RefuseResume,
                         v8::External::New(i, binding->impl_.get()))
           .ToLocal(&callback) ||
      !field(c, object, "refuseFailedV1JobResume", callback) ||
#endif
#endif
      !object->SetIntegrityLevel(c, v8::IntegrityLevel::kFrozen)
           .FromMaybe(false) ||
      !field(c, c->Global(), "__healthmdLegacyFailedJobStatus", object))
    return {};
  return binding;
}
}  // namespace healthmd_conformance
