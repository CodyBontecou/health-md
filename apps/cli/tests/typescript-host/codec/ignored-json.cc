// Source-adapted from serde_json 1.0.151 src/de.rs:1102-1280 ignore_value,
// ignore_integer/decimal/exponent; src/read.rs:598-620,1025-1050 ignore_str/escape.
// Rust IO/error propagation becomes bounded string_view indexing + false. The
// enclosing/scratch iterative traversal is retained; only the whole-slice EOF
// requirement is added by this interface. UTF8 validity is a caller precondition.
//
// Adapted from serde_json contributors under its LICENSE-MIT.
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
// copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
// The above copyright notice and this permission notice shall be included in
// all copies or substantial portions of the Software.
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
// THE SOFTWARE.
#include "native-codec.h"
#include <optional>
#include <vector>

namespace healthmd_native_prototype {
namespace {
class IgnoredValue {
 public:
  explicit IgnoredValue(std::string_view input) : input_(input) {}
  bool whole() {
    if (!value()) return false;
    whitespace();
    return index_ == input_.size();
  }
 private:
  std::string_view input_;
  std::size_t index_ = 0;
  char peek() const { return index_ < input_.size() ? input_[index_] : '\0'; }
  char next() { return index_ < input_.size() ? input_[index_++] : '\0'; }
  void whitespace() {
    while (peek() == ' ' || peek() == '\t' || peek() == '\r' || peek() == '\n') ++index_;
  }
  static bool digit(char byte) { return byte >= '0' && byte <= '9'; }
  static bool hex(char byte) {
    return digit(byte) || (byte >= 'A' && byte <= 'F') || (byte >= 'a' && byte <= 'f');
  }
  bool ident(std::string_view suffix) {
    for (char byte : suffix) if (next() != byte) return false;
    return true;
  }
  bool string() {
    while (index_ < input_.size()) {
      const auto byte = static_cast<unsigned char>(next());
      if (byte == '"') return true;
      if (byte < 0x20) return false;
      if (byte != '\\') continue;
      switch (next()) {
        case '"': case '\\': case '/': case 'b': case 'f': case 'n': case 'r': case 't': break;
        case 'u':
          // ignore_escape consumes four hex digits without validating codepoints.
          for (int count = 0; count < 4; ++count) if (!hex(next())) return false;
          break;
        default: return false;
      }
    }
    return false;
  }
  bool exponent() {
    ++index_;
    if (peek() == '+' || peek() == '-') ++index_;
    if (!digit(next())) return false;
    while (digit(peek())) ++index_;
    return true;
  }
  bool decimal() {
    ++index_;
    bool at_least_one_digit = false;
    while (digit(peek())) { ++index_; at_least_one_digit = true; }
    if (!at_least_one_digit) return false;
    return peek() == 'e' || peek() == 'E' ? exponent() : true;
  }
  bool integer() {
    const char first = next();
    if (first == '0') { if (digit(peek())) return false; }
    else if (first >= '1' && first <= '9') { while (digit(peek())) ++index_; }
    else return false;
    if (peek() == '.') return decimal();
    if (peek() == 'e' || peek() == 'E') return exponent();
    return true;
  }
  bool value() {
    std::optional<char> enclosing;
    std::vector<char> scratch;
    const auto pop = [&scratch]() -> std::optional<char> {
      if (scratch.empty()) return std::nullopt;
      const char frame = scratch.back(); scratch.pop_back(); return frame;
    };
    for (;;) {
      whitespace();
      if (index_ == input_.size()) return false;
      std::optional<char> opened;
      switch (peek()) {
        case 'n': ++index_; if (!ident("ull")) return false; break;
        case 't': ++index_; if (!ident("rue")) return false; break;
        case 'f': ++index_; if (!ident("alse")) return false; break;
        case '-': ++index_; if (!integer()) return false; break;
        case '0': case '1': case '2': case '3': case '4':
        case '5': case '6': case '7': case '8': case '9':
          if (!integer()) return false; break;
        case '"': ++index_; if (!string()) return false; break;
        case '[': case '{':
          if (enclosing) { scratch.push_back(*enclosing); enclosing.reset(); }
          opened = next(); break;
        default: return false;
      }
      bool accept_comma = false;
      char frame;
      if (opened) frame = *opened;
      else {
        accept_comma = true;
        auto previous = enclosing;
        enclosing.reset();
        if (!previous) previous = pop();
        if (!previous) return true;
        frame = *previous;
      }
      for (;;) {
        whitespace();
        if (index_ == input_.size()) return false;
        const char byte = peek();
        if (byte == ',' && accept_comma) { ++index_; break; }
        if (!((byte == ']' && frame == '[') || (byte == '}' && frame == '{'))) {
          if (accept_comma) return false;
          break;
        }
        ++index_;
        const auto previous = pop();
        if (!previous) return true;
        frame = *previous;
        accept_comma = true;
      }
      if (frame == '{') {
        whitespace();
        if (next() != '"' || !string()) return false;
        whitespace();
        if (next() != ':') return false;
      }
      enclosing = frame;
    }
  }
};
}  // namespace
bool validIgnoredJsonValue(std::string_view input) noexcept {
  try { return IgnoredValue(input).whole(); }
  catch (...) { return false; }
}
}  // namespace healthmd_native_prototype
