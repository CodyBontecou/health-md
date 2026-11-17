/*
 * Adapted from serde_json 1.0.151 src/de.rs (Serde contributors), MIT license,
 * and Health.md src/encoding/numbers.ts's source-adapted default-Serde parser.
 * https://github.com/serde-rs/json/tree/v1.0.151
 * Preserves the non-float_roundtrip checked-u64/truncated-digit algorithm and
 * pre-rounded POW10 arithmetic. Does not substitute a correctly-rounded parser.
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 * The above copyright notice and this permission notice shall be included in
 * all copies or substantial portions of the Software.
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
 * THE SOFTWARE.
 */
#include "native-codec.h"
#include <array>
#include <cfloat>
#include <cmath>
#include <limits>

#if defined(__FAST_MATH__)
#error "Serde-compatible arithmetic requires ordinary binary64 evaluation."
#endif
static_assert(std::numeric_limits<double>::is_iec559 && sizeof(double) == 8);
static_assert(FLT_EVAL_METHOD == 0, "Intermediate arithmetic must use binary64.");

namespace healthmd_native_prototype {
namespace {
constexpr std::array<double, 309> powers = {
1e000, 1e001, 1e002, 1e003, 1e004, 1e005, 1e006, 1e007, 1e008, 1e009, //
    1e010, 1e011, 1e012, 1e013, 1e014, 1e015, 1e016, 1e017, 1e018, 1e019, //
    1e020, 1e021, 1e022, 1e023, 1e024, 1e025, 1e026, 1e027, 1e028, 1e029, //
    1e030, 1e031, 1e032, 1e033, 1e034, 1e035, 1e036, 1e037, 1e038, 1e039, //
    1e040, 1e041, 1e042, 1e043, 1e044, 1e045, 1e046, 1e047, 1e048, 1e049, //
    1e050, 1e051, 1e052, 1e053, 1e054, 1e055, 1e056, 1e057, 1e058, 1e059, //
    1e060, 1e061, 1e062, 1e063, 1e064, 1e065, 1e066, 1e067, 1e068, 1e069, //
    1e070, 1e071, 1e072, 1e073, 1e074, 1e075, 1e076, 1e077, 1e078, 1e079, //
    1e080, 1e081, 1e082, 1e083, 1e084, 1e085, 1e086, 1e087, 1e088, 1e089, //
    1e090, 1e091, 1e092, 1e093, 1e094, 1e095, 1e096, 1e097, 1e098, 1e099, //
    1e100, 1e101, 1e102, 1e103, 1e104, 1e105, 1e106, 1e107, 1e108, 1e109, //
    1e110, 1e111, 1e112, 1e113, 1e114, 1e115, 1e116, 1e117, 1e118, 1e119, //
    1e120, 1e121, 1e122, 1e123, 1e124, 1e125, 1e126, 1e127, 1e128, 1e129, //
    1e130, 1e131, 1e132, 1e133, 1e134, 1e135, 1e136, 1e137, 1e138, 1e139, //
    1e140, 1e141, 1e142, 1e143, 1e144, 1e145, 1e146, 1e147, 1e148, 1e149, //
    1e150, 1e151, 1e152, 1e153, 1e154, 1e155, 1e156, 1e157, 1e158, 1e159, //
    1e160, 1e161, 1e162, 1e163, 1e164, 1e165, 1e166, 1e167, 1e168, 1e169, //
    1e170, 1e171, 1e172, 1e173, 1e174, 1e175, 1e176, 1e177, 1e178, 1e179, //
    1e180, 1e181, 1e182, 1e183, 1e184, 1e185, 1e186, 1e187, 1e188, 1e189, //
    1e190, 1e191, 1e192, 1e193, 1e194, 1e195, 1e196, 1e197, 1e198, 1e199, //
    1e200, 1e201, 1e202, 1e203, 1e204, 1e205, 1e206, 1e207, 1e208, 1e209, //
    1e210, 1e211, 1e212, 1e213, 1e214, 1e215, 1e216, 1e217, 1e218, 1e219, //
    1e220, 1e221, 1e222, 1e223, 1e224, 1e225, 1e226, 1e227, 1e228, 1e229, //
    1e230, 1e231, 1e232, 1e233, 1e234, 1e235, 1e236, 1e237, 1e238, 1e239, //
    1e240, 1e241, 1e242, 1e243, 1e244, 1e245, 1e246, 1e247, 1e248, 1e249, //
    1e250, 1e251, 1e252, 1e253, 1e254, 1e255, 1e256, 1e257, 1e258, 1e259, //
    1e260, 1e261, 1e262, 1e263, 1e264, 1e265, 1e266, 1e267, 1e268, 1e269, //
    1e270, 1e271, 1e272, 1e273, 1e274, 1e275, 1e276, 1e277, 1e278, 1e279, //
    1e280, 1e281, 1e282, 1e283, 1e284, 1e285, 1e286, 1e287, 1e288, 1e289, //
    1e290, 1e291, 1e292, 1e293, 1e294, 1e295, 1e296, 1e297, 1e298, 1e299, //
    1e300, 1e301, 1e302, 1e303, 1e304, 1e305, 1e306, 1e307, 1e308,
};
constexpr bool digit(char value) noexcept { return value >= '0' && value <= '9'; }
constexpr bool whitespace(char value) noexcept {
  return value == ' ' || value == '\t' || value == '\r' || value == '\n';
}
constexpr std::int32_t saturatingExponent(std::int64_t value) noexcept {
  return value > std::numeric_limits<std::int32_t>::max() ? std::numeric_limits<std::int32_t>::max()
    : value < std::numeric_limits<std::int32_t>::min() ? std::numeric_limits<std::int32_t>::min()
    : static_cast<std::int32_t>(value);
}
std::optional<double> fromParts(bool positive, std::uint64_t significand, std::int32_t exponent) noexcept {
  double value = static_cast<double>(significand);
  while (true) {
    const auto magnitude = exponent < 0 ? -static_cast<std::int64_t>(exponent) : static_cast<std::int64_t>(exponent);
    if (magnitude < static_cast<std::int64_t>(powers.size())) {
      const double power = powers[static_cast<std::size_t>(magnitude)];
      value = exponent >= 0 ? value * power : value / power;
      if (!std::isfinite(value)) return std::nullopt;
      break;
    }
    if (value == 0.0) break;
    if (exponent >= 0) return std::nullopt;
    value /= 1e308;
    exponent += 308;
  }
  return positive ? value : -value;
}
}  // namespace

std::optional<double> rustF64(std::string_view text) noexcept {
  // deserialize_f64's outer JSON parser accepts these four ASCII spaces only.
  while (!text.empty() && whitespace(text.front())) text.remove_prefix(1);
  while (!text.empty() && whitespace(text.back())) text.remove_suffix(1);
  if (text.empty()) return std::nullopt;
  std::size_t at = 0;
  const bool positive = text.front() != '-';
  if (!positive) ++at;
  const auto current = [&]() noexcept { return at < text.size() ? text[at] : '\0'; };
  if (!digit(current())) return std::nullopt;
  if (current() == '0' && at + 1 < text.size() && digit(text[at + 1])) return std::nullopt;
  std::uint64_t significand = 0;
  std::int32_t exponent = 0;
  bool integerOverflow = false;
  while (digit(current())) {
    const auto next = static_cast<std::uint64_t>(current() - '0');
    if (!integerOverflow && significand <= (std::numeric_limits<std::uint64_t>::max() - next) / 10) {
      significand = significand * 10 + next;
    } else {
      integerOverflow = true;
      exponent = saturatingExponent(static_cast<std::int64_t>(exponent) + 1);
    }
    ++at;
  }
  bool floating = integerOverflow;
  if (current() == '.') {
    floating = true;
    const auto begin = ++at;
    bool decimalOverflow = false;
    while (digit(current())) {
      const auto next = static_cast<std::uint64_t>(current() - '0');
      if (!decimalOverflow && significand <= (std::numeric_limits<std::uint64_t>::max() - next) / 10) {
        significand = significand * 10 + next;
        exponent = saturatingExponent(static_cast<std::int64_t>(exponent) - 1);
      } else {
        // Like Serde parse_decimal_overflow: discard remaining fractional
        // digits without changing the retained significand or exponent.
        decimalOverflow = true;
      }
      ++at;
    }
    if (at == begin) return std::nullopt;
  }
  bool exponentOverflow = false;
  bool exponentPositive = true;
  if (current() == 'e' || current() == 'E') {
    floating = true;
    ++at;
    if (current() == '+' || current() == '-') exponentPositive = text[at++] != '-';
    const auto begin = at;
    std::int32_t magnitude = 0;
    while (digit(current())) {
      const auto next = static_cast<std::int32_t>(current() - '0');
      if (magnitude > (std::numeric_limits<std::int32_t>::max() - next) / 10) {
        exponentOverflow = true;
      } else if (!exponentOverflow) {
        magnitude = magnitude * 10 + next;
      }
      ++at;
    }
    if (at == begin) return std::nullopt;
    exponent = saturatingExponent(static_cast<std::int64_t>(exponent) + (exponentPositive ? static_cast<std::int64_t>(magnitude) : -static_cast<std::int64_t>(magnitude)));
  }
  if (at != text.size()) return std::nullopt;
  if (exponentOverflow) {
    if (significand != 0 && exponentPositive) return std::nullopt;
    return fromParts(positive, 0, 0);
  }
  if (!floating) {
    if (positive) return static_cast<double>(significand);  // visit_u64
    constexpr std::uint64_t minMagnitude = std::uint64_t{1} << 63;
    if (significand != 0 && significand <= minMagnitude) {
      const std::int64_t signedInteger = significand == minMagnitude ? std::numeric_limits<std::int64_t>::min() : -static_cast<std::int64_t>(significand);
      return static_cast<double>(signedInteger);  // visit_i64
    }
    // Negative zero or a negative integer outside i64 follows ParserNumber::F64.
  }
  return fromParts(positive, significand, exponent);
}
}  // namespace healthmd_native_prototype
