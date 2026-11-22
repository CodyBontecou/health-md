// Private generated C2 owner. All native expected metadata is retained outside V8.
class GeneratedOracle {
public:
  explicit GeneratedOracle(Proof &proof) : proof_(proof), child_(proof) {}
  ~GeneratedOracle() {
    try {
      if (ready_ && !finished_ && input_.value >= 0)
        proof_.abandoned = Finish(false);
    } catch (...) { /* Child guard still kills/reaps only this owned process. */
    }
  }
  Proof &proof() { return proof_; }
  bool ReadFrontier() {
    deadline_ = Clock::now() + std::chrono::seconds(20);
    if (!Start())
      return false;
    const auto frame = ReadControlLine(frame_);
#if defined(HEALTHMD_SYNTHETIC_GENERATED_POST_INSTALL_APPEND)
    if (!healthmd_generated_bridge::ParsePostInstallFrontier(frame))
      return false;
#else
    if (!healthmd_generated_bridge::ParseControl(frame, metadata_))
      return false;
#endif
    std::size_t discarded = 0;
    char unused = 0;
    // Canonical byte admission happens BEFORE any V8 string/JSON construction.
    if (!ReadOutput(output_, &unused, 0, discarded) || output_.value < 0 ||
        !ReadOutput(error_, &unused, 0, discarded) || error_.value < 0 ||
        child_.Reap(WNOHANG))
      return false;
    proof_.control_frame_bytes = frame.size();
    proof_.control_validated_before_v8 = true;
    proof_.expected_receipt_bytes = metadata_.bytes;
    proof_.expected_receipt_sha256 = metadata_.sha256;
    ready_ = true;
    return true;
  }
  v8::MaybeLocal<v8::Value>
  ParseApprovedView(v8::Local<v8::Context> context) const {
    auto *isolate = v8::Isolate::GetCurrent();
    v8::Local<v8::String> json;
    if (!ready_ || !proof_.control_validated_before_v8 ||
        !v8::String::NewFromUtf8(
             isolate, frame_.data(), v8::NewStringType::kNormal,
             static_cast<int>(proof_.control_frame_bytes - 1))
             .ToLocal(&json))
      return {};
    v8::Local<v8::Value> value;
    if (!v8::JSON::Parse(context, json).ToLocal(&value) || !value->IsObject())
      return {};
    auto object = value.As<v8::Object>();
#if !defined(HEALTHMD_SYNTHETIC_GENERATED_POST_INSTALL_APPEND)
    v8::Local<v8::Value> receipt;
    if (!object
             ->Get(context, v8::String::NewFromUtf8Literal(isolate, "receipt"))
             .ToLocal(&receipt) ||
        !receipt->IsObject() ||
        !receipt.As<v8::Object>()
             ->SetIntegrityLevel(context, v8::IntegrityLevel::kFrozen)
             .FromMaybe(false))
      return {};
#endif
    if (!object->SetIntegrityLevel(context, v8::IntegrityLevel::kFrozen)
             .FromMaybe(false))
      return {};
    return value;
  }
  bool Finish(bool resume) {
    if (!ready_ || finished_ || input_.value < 0)
      return false;
    finished_ = true;
    if (resume) {
      constexpr std::string_view command = "resume\n";
      if (Clock::now() >= deadline_ || ::signal(SIGPIPE, SIG_IGN) == SIG_ERR)
        return false;
      ssize_t sent;
      do {
        sent = ::write(input_.value, command.data(), command.size());
      } while (sent < 0 && errno == EINTR && Clock::now() < deadline_);
      if (sent != static_cast<ssize_t>(command.size())) {
        input_.close();
        return false;
      }
    }
    input_
        .close(); // EOF alone abandons; resume+EOF is the only success command.
#if defined(HEALTHMD_SYNTHETIC_GENERATED_POST_INSTALL_APPEND)
    if (resume) {
      std::array<char, healthmd_generated_bridge::kMaximumControlBytes> frame{};
      if (!healthmd_generated_bridge::ParseControl(ReadControlLine(frame), metadata_))
        return false;
      proof_.expected_receipt_bytes = metadata_.bytes;
      proof_.expected_receipt_sha256 = metadata_.sha256;
    }
#endif
    std::size_t output_size = 0, error_size = 0;
    char unused = 0;
    const std::size_t limit = resume ? metadata_.bytes : 0;
    while (output_.value >= 0 || error_.value >= 0 || !child_.Reap(WNOHANG)) {
      if (Clock::now() >= deadline_)
        return false;
      pollfd pipes[]{{output_.value, POLLIN, 0}, {error_.value, POLLIN, 0}};
      const int available = ::poll(pipes, 2, 10);
      if (available < 0 && errno == EINTR)
        continue;
      if (available < 0 || (pipes[0].revents & POLLNVAL) ||
          (pipes[1].revents & POLLNVAL))
        return false;
      if (pipes[0].revents &&
          !ReadOutput(output_, proof_.artifact.data(), limit, output_size))
        return false;
      if (pipes[1].revents && !ReadOutput(error_, &unused, 0, error_size))
        return false;
    }
    struct stat after{};
    const bool stable = VerifyOracle(native_.value, &before_, after, deadline_);
    proof_.child_descriptor_verified = stable;
    if (proof_.reaped != 1 || proof_.child_exit != 0 || !stable)
      return false;
    if (resume) {
      if (!healthmd_generated_bridge::ReceiptObservationValid(
              metadata_, proof_.artifact.data(), output_size, proof_.child_exit,
              error_size, stable))
        return false;
      proof_.staged_bytes = output_size;
    } else if (output_size != 0 || error_size != 0)
      return false;
    return true;
  }

private:
  std::string_view ReadControlLine(std::span<char> frame) {
    std::size_t size = 0, discarded = 0;
    char unused = 0;
    while (size < frame.size() && Clock::now() < deadline_) {
      pollfd pipes[]{{output_.value, POLLIN, 0}, {error_.value, POLLIN, 0}};
      const int available = ::poll(pipes, 2, 10);
      if (available < 0 && errno == EINTR)
        continue;
      if (available < 0 || (pipes[0].revents & POLLNVAL) ||
          (pipes[1].revents & POLLNVAL))
        return {};
      if (pipes[1].revents && !ReadOutput(error_, &unused, 0, discarded))
        return {};
      if (!pipes[0].revents)
        continue;
      const auto count = ::read(output_.value, frame.data() + size, 1);
      if (count < 0 &&
          (errno == EINTR || errno == EAGAIN || errno == EWOULDBLOCK))
        continue;
      if (count != 1)
        return {};
      ++size;
      if (frame[size - 1] == '\n')
        break;
    }
    if (size == 0 || frame[size - 1] != '\n')
      return {};
    return {frame.data(), size};
  }
  bool Start() {
    struct sigaction policy{};
    if (::sigaction(SIGCHLD, nullptr, &policy) != 0 ||
        policy.sa_handler != SIG_DFL || (policy.sa_flags & SA_NOCLDWAIT))
      return false;
    Fd package(::open(healthmd_android_generated_resume_package_root,
                      O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC));
    if (!PrivateDirectory(package.value))
      return false;
    native_.value = ::openat(package.value, "native",
                             O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
    if (!PrivateDirectory(native_.value) ||
        !VerifyOracle(native_.value, nullptr, before_, deadline_))
      return false;
    proof_.child_descriptor_before = before_;
    proof_.native_descriptor_ready = true;
    Fd child_input, child_output, child_error;
    Spawn spawn;
    if (!OpenPipe(child_input, input_) || !OpenPipe(output_, child_output) ||
        !OpenPipe(error_, child_error) ||
        ::fcntl(child_input.value, F_SETFL, 0) != 0 ||
        ::fcntl(input_.value, F_SETFL, O_NONBLOCK) != 0 || !spawn.Init())
      return false;
    if (::posix_spawn_file_actions_addinherit_np(&spawn.actions,
                                                 native_.value) != 0 ||
        ::posix_spawn_file_actions_addfchdir(&spawn.actions, native_.value) !=
            0 ||
        ::posix_spawn_file_actions_addclose(&spawn.actions, native_.value) !=
            0 ||
        ::posix_spawn_file_actions_adddup2(&spawn.actions, child_input.value,
                                           STDIN_FILENO) != 0 ||
        ::posix_spawn_file_actions_adddup2(&spawn.actions, child_output.value,
                                           STDOUT_FILENO) != 0 ||
        ::posix_spawn_file_actions_adddup2(&spawn.actions, child_error.value,
                                           STDERR_FILENO) != 0 ||
        ::posix_spawnattr_setflags(&spawn.attributes,
                                   POSIX_SPAWN_CLOEXEC_DEFAULT) != 0)
      return false;
    char *argv[] = {const_cast<char *>(kOracle), nullptr};
    char color[] = "NO_COLOR=1", terminal[] = "TERM=dumb";
    char *env[] = {color, terminal, nullptr};
    pid_t pid = -1;
    if (::posix_spawn(&pid, kOracle, &spawn.actions, &spawn.attributes, argv,
                      env) != 0 ||
        pid <= 0)
      return false;
    child_.pid = pid;
    proof_.child_pid = pid;
    ++proof_.spawned;
    child_input.close();
    child_output.close();
    child_error.close();
    return true;
  }
  Proof &proof_;
  Fd native_, input_, output_, error_;
  Child child_;
  struct stat before_{};
  Clock::time_point deadline_{};
  std::array<char, healthmd_generated_bridge::kMaximumControlBytes> frame_{};
  healthmd_generated_bridge::ReceiptMetadata metadata_{};
  bool ready_ = false, finished_ = false;
};

GeneratedOracle &
GeneratedOwner(const v8::FunctionCallbackInfo<v8::Value> &args) {
  return *static_cast<GeneratedOracle *>(args.Data().As<v8::External>()->Value(
      v8::kExternalPointerTypeTagDefault));
}
void DenyGenerated(const v8::FunctionCallbackInfo<v8::Value> &args,
                   Proof &proof) {
  proof.denied = true;
  auto *isolate = args.GetIsolate();
  isolate->ThrowException(v8::Exception::Error(v8::String::NewFromUtf8Literal(
      isolate, "Private Android generated resume unavailable.")));
}
#if !defined(HEALTHMD_SYNTHETIC_GENERATED_POST_INSTALL_APPEND)
void ReadGenerated(const v8::FunctionCallbackInfo<v8::Value> &args) {
  auto &owner = GeneratedOwner(args);
  auto &proof = owner.proof();
  ++proof.dispatches;
  ++proof.awaiting_reads;
  try {
    if (!proof.denied && proof.dispatches == 1 && args.Length() == 0 &&
        owner.ReadFrontier()) {
      v8::Local<v8::Value> value;
      if (owner.ParseApprovedView(args.GetIsolate()->GetCurrentContext())
              .ToLocal(&value)) {
        args.GetReturnValue().Set(value);
        return;
      }
    }
  } catch (...) {
  }
  DenyGenerated(args, proof);
}
#endif
void ResumeGenerated(const v8::FunctionCallbackInfo<v8::Value> &args) {
  auto &owner = GeneratedOwner(args);
  auto &proof = owner.proof();
  auto *isolate = args.GetIsolate();
  auto context = isolate->GetCurrentContext();
  ++proof.dispatches;
  ++proof.resume_calls;
  try {
    if (!proof.denied &&
#if defined(HEALTHMD_SYNTHETIC_GENERATED_POST_INSTALL_APPEND)
        proof.dispatches == 1 && proof.control_validated_before_v8 &&
#else
        proof.dispatches == 2 && proof.awaiting_reads == 1 &&
#endif
        proof.resume_calls == 1 && args.Length() == 0 && owner.Finish(true)) {
      auto value = v8::Object::New(isolate);
      if (value
              ->CreateDataProperty(
                  context, v8::String::NewFromUtf8Literal(isolate, "version"),
                  v8::Integer::New(isolate, 1))
              .FromMaybe(false) &&
          value
              ->CreateDataProperty(
                  context, v8::String::NewFromUtf8Literal(isolate, "outcome"),
                  v8::String::NewFromUtf8Literal(isolate, "completed"))
              .FromMaybe(false) &&
          value->SetIntegrityLevel(context, v8::IntegrityLevel::kFrozen)
              .FromMaybe(false)) {
        args.GetReturnValue().Set(value);
        return;
      }
    }
  } catch (...) {
  }
  DenyGenerated(args, proof);
}
bool InstallPort(v8::Local<v8::Context> context, GeneratedOracle &owner) {
  auto *isolate = v8::Isolate::GetCurrent();
  auto port = v8::Object::New(isolate);
  auto data =
      v8::External::New(isolate, &owner, v8::kExternalPointerTypeTagDefault);
  v8::Local<v8::Function> resume;
  if (!v8::Function::New(context, ResumeGenerated, data, 0,
                         v8::ConstructorBehavior::kThrow).ToLocal(&resume))
    return false;
#if defined(HEALTHMD_SYNTHETIC_GENERATED_POST_INSTALL_APPEND)
  v8::Local<v8::Value> frontier;
  if (!owner.ReadFrontier() || !owner.ParseApprovedView(context).ToLocal(&frontier) ||
      !port->CreateDataProperty(context,
                                v8::String::NewFromUtf8Literal(isolate, "frontier"),
                                frontier).FromMaybe(false))
    return false;
#else
  v8::Local<v8::Function> read;
  if (!v8::Function::New(context, ReadGenerated, data, 0,
                           v8::ConstructorBehavior::kThrow)
             .ToLocal(&read) ||
      !port->CreateDataProperty(context,
                                  v8::String::NewFromUtf8Literal(
                                      isolate, "readFixedAwaitingGeneratedJob"),
                                  read)
             .FromMaybe(false))
    return false;
#endif
  return port->CreateDataProperty(
                 context,
                 v8::String::NewFromUtf8Literal(
#if defined(HEALTHMD_SYNTHETIC_GENERATED_POST_INSTALL_APPEND)
                     isolate, "resumeFixedPostInstallGeneratedAppendJob"),
#else
                     isolate, "resumeFixedAwaitingGeneratedJob"),
#endif
                 resume)
             .FromMaybe(false) &&
         port->SetIntegrityLevel(context, v8::IntegrityLevel::kFrozen)
             .FromMaybe(false) &&
         context->Global()
             ->DefineOwnProperty(
                 context,
                 v8::String::NewFromUtf8Literal(
                     isolate, "__healthmdAndroidGeneratedResume"),
                 port,
                 static_cast<v8::PropertyAttribute>(v8::ReadOnly |
                                                    v8::DontDelete))
             .FromMaybe(false);
}
