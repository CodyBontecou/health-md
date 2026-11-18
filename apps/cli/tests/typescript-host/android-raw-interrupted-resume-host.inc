// Included only in the private interrupted resume launcher configuration.
constexpr std::size_t kPauseFrameBytes = 230;
constexpr char kPauseFrameSha256[] =
    "cb9d3635e992fb41c034edb5f8323697c11184f8588182d2df82ec86fae17c03";
constexpr std::string_view kResumeCommand = "resume\n";

bool MatchesDigest(const char* bytes, std::size_t size, std::string_view expected) {
  std::array<unsigned char, CC_SHA256_DIGEST_LENGTH> hash;
  return CC_SHA256(bytes, static_cast<CC_LONG>(size), hash.data()) != nullptr &&
         Hex(hash) == expected;
}

class InterruptedOracle {
 public:
  explicit InterruptedOracle(Proof& proof) : proof_(proof), child_(proof) {}
  ~InterruptedOracle() {
    try {
      if (ready_ && input_.value >= 0) proof_.abandoned = Finish(false);
    } catch (...) {
      // The child guard still kills and reaps this owned process on failure.
    }
  }

  Proof& proof() { return proof_; }

  bool ReadPause() {
    deadline_ = Clock::now() + std::chrono::seconds(20);
    if (!Start()) return false;
    std::size_t size = 0;
    std::size_t discarded = 0;
    char unused = 0;
    while (size < frame_.size() && Clock::now() < deadline_) {
      pollfd pipes[]{{output_.value, POLLIN, 0}, {error_.value, POLLIN, 0}};
      const int available = ::poll(pipes, 2, 10);
      if (available < 0 && errno == EINTR) continue;
      if (available < 0 || (pipes[0].revents & POLLNVAL) || (pipes[1].revents & POLLNVAL))
        return false;
      if (pipes[1].revents &&
          (!ReadOutput(error_, &unused, 0, discarded) || error_.value < 0))
        return false;
      if (!pipes[0].revents) continue;
      const auto count = ::read(output_.value, frame_.data() + size, frame_.size() - size);
      if (count < 0 && (errno == EINTR || errno == EAGAIN || errno == EWOULDBLOCK))
        continue;
      if (count <= 0) return false;
      size += static_cast<std::size_t>(count);
    }
    if (size != frame_.size() || frame_.back() != '\n' ||
        !MatchesDigest(frame_.data(), frame_.size(), kPauseFrameSha256))
      return false;
    // The child must still hold both streams and have emitted only the DTO.
    if (!ReadOutput(output_, &unused, 0, discarded) || output_.value < 0 ||
        !ReadOutput(error_, &unused, 0, discarded) || error_.value < 0 ||
        child_.Reap(WNOHANG))
      return false;
    proof_.pause_frame_bytes = size;
    ready_ = true;
    return true;
  }

  v8::MaybeLocal<v8::Value> ParsePause(v8::Local<v8::Context> context) const {
    auto* isolate = v8::Isolate::GetCurrent();
    v8::Local<v8::String> json;
    if (!v8::String::NewFromUtf8(isolate, frame_.data(), v8::NewStringType::kNormal,
                                 static_cast<int>(frame_.size() - 1)).ToLocal(&json))
      return {};
    return v8::JSON::Parse(context, json);
  }

  bool Finish(bool resume) {
    if (!ready_ || input_.value < 0) return false;
    if (resume) {
      if (Clock::now() >= deadline_ || ::signal(SIGPIPE, SIG_IGN) == SIG_ERR) return false;
      ssize_t sent;
      do {
        sent = ::write(input_.value, kResumeCommand.data(), kResumeCommand.size());
      } while (sent < 0 && errno == EINTR && Clock::now() < deadline_);
      if (sent != static_cast<ssize_t>(kResumeCommand.size())) {
        input_.close();
        return false;
      }
    }
    // EOF is part of the child's fixed resume command. EOF alone cancels.
    input_.close();

    std::size_t stdout_size = 0;
    std::size_t stderr_size = 0;
    char unused = 0;
    const std::size_t limit = resume ? proof_.artifact.size() : 0;
    while (output_.value >= 0 || error_.value >= 0 || !child_.Reap(WNOHANG)) {
      if (Clock::now() >= deadline_) return false;
      pollfd pipes[]{{output_.value, POLLIN, 0}, {error_.value, POLLIN, 0}};
      const int available = ::poll(pipes, 2, 10);
      if (available < 0 && errno == EINTR) continue;
      if (available < 0 || (pipes[0].revents & POLLNVAL) || (pipes[1].revents & POLLNVAL))
        return false;
      if (pipes[0].revents &&
          !ReadOutput(output_, proof_.artifact.data(), limit, stdout_size))
        return false;
      if (pipes[1].revents && !ReadOutput(error_, &unused, 0, stderr_size))
        return false;
    }
    struct stat after{};
    if (proof_.reaped != 1 || proof_.child_exit != 0 || stdout_size != limit ||
        !VerifyOracle(native_.value, &before_, after, deadline_))
      return false;
    if (resume) {
      if (!MatchesDigest(proof_.artifact.data(), stdout_size, kArtifactSha256)) return false;
      proof_.staged_bytes = stdout_size;
    }
    return true;
  }

 private:
  bool Start() {
    struct sigaction signal_policy{};
    if (::sigaction(SIGCHLD, nullptr, &signal_policy) != 0 ||
        signal_policy.sa_handler != SIG_DFL ||
        (signal_policy.sa_flags & SA_NOCLDWAIT))
      return false;
    Fd package(::open(healthmd_android_raw_resume_package_root,
                      O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC));
    if (!PrivateDirectory(package.value)) return false;
    native_.value = ::openat(package.value, "native",
                             O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
    if (!PrivateDirectory(native_.value) ||
        !VerifyOracle(native_.value, nullptr, before_, deadline_) ||
        Clock::now() >= deadline_)
      return false;

    Fd child_input, child_output, child_error;
    Spawn spawn;
    if (!OpenPipe(child_input, input_) || !OpenPipe(output_, child_output) ||
        !OpenPipe(error_, child_error) ||
        ::fcntl(child_input.value, F_SETFL, 0) != 0 ||
        ::fcntl(input_.value, F_SETFL, O_NONBLOCK) != 0 || !spawn.Init())
      return false;

    if (::posix_spawn_file_actions_addinherit_np(&spawn.actions, native_.value) != 0 ||
        ::posix_spawn_file_actions_addfchdir(&spawn.actions, native_.value) != 0 ||
        ::posix_spawn_file_actions_addclose(&spawn.actions, native_.value) != 0 ||
        ::posix_spawn_file_actions_adddup2(&spawn.actions, child_input.value, STDIN_FILENO) != 0 ||
        ::posix_spawn_file_actions_adddup2(&spawn.actions, child_output.value, STDOUT_FILENO) != 0 ||
        ::posix_spawn_file_actions_adddup2(&spawn.actions, child_error.value, STDERR_FILENO) != 0 ||
        ::posix_spawnattr_setflags(&spawn.attributes, POSIX_SPAWN_CLOEXEC_DEFAULT) != 0)
      return false;

    char* argv[] = {const_cast<char*>(kOracle), nullptr};
    char color[] = "NO_COLOR=1";
    char terminal[] = "TERM=dumb";
    char* env[] = {color, terminal, nullptr};
    pid_t pid = -1;
    if (::posix_spawn(&pid, kOracle, &spawn.actions, &spawn.attributes, argv, env) != 0)
      return false;
    child_.pid = pid;
    proof_.child_pid = pid;
    ++proof_.spawned;
    return true;
  }

  Proof& proof_;
  Fd native_, input_, output_, error_;
  Child child_;
  struct stat before_{};
  Clock::time_point deadline_{};
  std::array<char, kPauseFrameBytes> frame_{};
  bool ready_ = false;
};

void DenyInterrupted(const v8::FunctionCallbackInfo<v8::Value>& arguments,
                     Proof& proof) {
  proof.denied = true;
  auto* isolate = arguments.GetIsolate();
  isolate->ThrowException(v8::Exception::Error(
      v8::String::NewFromUtf8Literal(isolate, "Private Android raw resume unavailable.")));
}

InterruptedOracle& Interrupted(const v8::FunctionCallbackInfo<v8::Value>& arguments) {
  return *static_cast<InterruptedOracle*>(
      arguments.Data().As<v8::External>()->Value(v8::kExternalPointerTypeTagDefault));
}

void ReadInterrupted(const v8::FunctionCallbackInfo<v8::Value>& arguments) {
  auto& owner = Interrupted(arguments);
  auto& proof = owner.proof();
  auto context = arguments.GetIsolate()->GetCurrentContext();
  ++proof.dispatches;
  ++proof.pause_reads;
  try {
    if (!proof.denied && proof.dispatches == 1 && arguments.Length() == 0 && owner.ReadPause()) {
      v8::Local<v8::Value> value;
      if (owner.ParsePause(context).ToLocal(&value) && value->IsObject() &&
          value.As<v8::Object>()->SetIntegrityLevel(context, v8::IntegrityLevel::kFrozen).FromMaybe(false)) {
        arguments.GetReturnValue().Set(value);
        return;
      }
    }
  } catch (...) {
    // All scope failures are reported through the fixed denial.
  }
  DenyInterrupted(arguments, proof);
}

void ResumeInterrupted(const v8::FunctionCallbackInfo<v8::Value>& arguments) {
  auto& owner = Interrupted(arguments);
  auto& proof = owner.proof();
  auto* isolate = arguments.GetIsolate();
  auto context = isolate->GetCurrentContext();
  ++proof.dispatches;
  ++proof.resume_calls;
  try {
    if (!proof.denied && proof.dispatches == 2 && proof.pause_reads == 1 &&
        proof.resume_calls == 1 && arguments.Length() == 0 && owner.Finish(true)) {
      auto completion = v8::Object::New(isolate);
      if (completion->CreateDataProperty(context, v8::String::NewFromUtf8Literal(isolate, "version"),
                                         v8::Integer::New(isolate, 1)).FromMaybe(false) &&
          completion->CreateDataProperty(context, v8::String::NewFromUtf8Literal(isolate, "outcome"),
                                         v8::String::NewFromUtf8Literal(isolate, "completed")).FromMaybe(false) &&
          completion->SetIntegrityLevel(context, v8::IntegrityLevel::kFrozen).FromMaybe(false)) {
        arguments.GetReturnValue().Set(completion);
        return;
      }
    }
  } catch (...) {
    // All scope failures are reported through the fixed denial.
  }
  DenyInterrupted(arguments, proof);
}

bool InstallPort(v8::Local<v8::Context> context, InterruptedOracle& owner) {
  auto* isolate = v8::Isolate::GetCurrent();
  auto port = v8::Object::New(isolate);
  auto data = v8::External::New(isolate, &owner, v8::kExternalPointerTypeTagDefault);
  v8::Local<v8::Function> read, resume;
  return v8::Function::New(context, ReadInterrupted, data, 0, v8::ConstructorBehavior::kThrow).ToLocal(&read) &&
         v8::Function::New(context, ResumeInterrupted, data, 0, v8::ConstructorBehavior::kThrow).ToLocal(&resume) &&
         port->CreateDataProperty(context, v8::String::NewFromUtf8Literal(isolate, "readFixedInterruptedAndroidRawJob"),
                                  read).FromMaybe(false) &&
         port->CreateDataProperty(context, v8::String::NewFromUtf8Literal(isolate, "resumeFixedInterruptedAndroidRawJob"),
                                  resume).FromMaybe(false) &&
         port->SetIntegrityLevel(context, v8::IntegrityLevel::kFrozen).FromMaybe(false) &&
         context->Global()->DefineOwnProperty(
             context, v8::String::NewFromUtf8Literal(isolate, "__healthmdAndroidRawResume"),
             port, static_cast<v8::PropertyAttribute>(v8::ReadOnly | v8::DontDelete)).FromMaybe(false);
}
