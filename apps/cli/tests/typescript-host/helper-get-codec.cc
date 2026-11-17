// Private GET compatibility only. Serde JSON string escaping below is adapted
// from serde_json 1.0.151 src/ser.rs (Serde contributors), selected MIT license.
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
#include "helper-get-codec.h"
#include "codec/native-codec.h"
#include <simdjson.h>
#include <utility>

namespace healthmd_conformance {
namespace {
using Value = simdjson::ondemand::value;
using Type = simdjson::ondemand::json_type;
using healthmd_native_prototype::validIgnoredJsonValue;
using healthmd_native_prototype::rustF64;
struct Invalid {};
[[noreturn]] void invalid() { throw Invalid{}; }
std::string_view trim(std::string_view value) {
  const auto space=[](char c) { return c==' '||c=='\t'||c=='\r'||c=='\n'; };
  while(!value.empty()&&space(value.front())) value.remove_prefix(1);
  while(!value.empty()&&space(value.back())) value.remove_suffix(1);
  return value;
}
std::string_view text(Value& value) { return value.get_string(); }
bool null(Value& value) { return value.type()==Type::null && bool(value.is_null()); }
bool requestField(unsigned index,Value& value) {
  switch(index) {
    case 0: return value.type()==Type::number && trim(std::string_view(value.raw_json()))=="1";
    case 1: return text(value)=="get";
    case 2: return text(value)=="trust-state-v1";
    case 3: return null(value);
    default: return false;
  }
}
// Internal-tag enum deserialization first captures Content, unlike IgnoredAny.
// Validate every captured string/number/container, even fields later ignored.
void content(Value& value,unsigned depth) {
  const Type type=value.type();
  switch(type) {
    case Type::string: { const std::string_view string=value.get_string();(void)string;return; }
    case Type::number: { const std::string_view raw=value.raw_json();if(!rustF64(trim(raw)))invalid();return; }
    case Type::boolean: { const bool boolean=value.get_bool();(void)boolean;return; }
    case Type::null: if(!bool(value.is_null()))invalid();return;
    case Type::array:
      if(depth>=128)invalid();
      for(auto item:value.get_array()) { Value child;if(std::move(item).get(child))invalid();content(child,depth+1); }
      return;
    case Type::unknown: invalid();
    case Type::object:
      if(depth>=128)invalid();
      for(auto field:value.get_object()) {
        const std::string_view key=field.unescaped_key();(void)key;
        Value child=field.value();content(child,depth+1);
      }
      return;
  }
  invalid();
}
void capturedContent(std::string_view frame) {
  simdjson::ondemand::parser parser;simdjson::padded_string padded(frame);
  simdjson::ondemand::document document=parser.iterate(padded);
  const Type type=document.type();
  if(type==Type::object) {
    for(auto field:document.get_object()) {
      const std::string_view key=field.unescaped_key();(void)key;
      Value child=field.value();content(child,2);
    }
  } else if(type==Type::array) {
    for(auto item:document.get_array()) { Value child;if(std::move(item).get(child))invalid();content(child,2); }
  } else invalid();
  if(!document.at_end())invalid();
}
HelperGetReply reply(std::string_view status,unsigned valueCount,bool validValue,std::string_view value,bool present) {
  if(status=="failure")return {HelperGetKind::native_failure,{}};
  if(status!="success"||valueCount>1||!validValue)invalid();
  if(!present)return {HelperGetKind::missing,{}};
  return {HelperGetKind::value,{value.begin(),value.end()}};
}
}  // namespace

bool admitHelperGetRequest(std::string_view frame) noexcept {
  try {
    if(frame.size()>kHelperFrameLimit)return false;
    // Preserve Serde IgnoredAny's raw invalid-UTF8 tolerance in unknown values.
    // Replacing high bytes changes no JSON structure/escape or ASCII constant.
    // Keys are checked against their ORIGINAL byte spans before acceptance.
    std::string shadow(frame);
    for(char& byte:shadow)if(static_cast<unsigned char>(byte)>=128)byte='?';
    if(!validIgnoredJsonValue(shadow))return false;
    simdjson::ondemand::parser parser;simdjson::padded_string padded(shadow);
    simdjson::ondemand::document document=parser.iterate(padded);
    const Type type=document.type();unsigned seen=0;
    if(type==Type::object) {
      for(auto field:document.get_object()) {
        const std::string_view token=field.key_raw_json_token();
        const auto offset=static_cast<std::size_t>(token.data()-padded.data());
        if(offset>frame.size()||token.size()>frame.size()-offset||!simdjson::validate_utf8(frame.substr(offset,token.size())))return false;
        const std::string_view key=field.unescaped_key();
        const unsigned index=key=="version"?0:key=="operation"?1:key=="account"?2:key=="value"?3:4;
        Value value=field.value();
        if(index<4) { if(seen&(1u<<index))return false;seen|=1u<<index;if(!requestField(index,value))return false; }
        else { const std::string_view raw=value.raw_json();(void)raw; }
      }
    } else if(type==Type::array) {
      unsigned index=0;
      for(auto item:document.get_array()) {Value value;if(std::move(item).get(value))invalid();if(index>=4||!requestField(index,value))return false;seen|=1u<<index++;}
    } else return false;
    return (seen&7u)==7u&&document.at_end();
  } catch(...) { return false; }
}

std::optional<HelperGetReply> decodeHelperGetReply(std::string_view frame) noexcept {
  try {
    if(frame.empty()||frame.size()>kHelperFrameLimit||!simdjson::validate_utf8(frame)||!validIgnoredJsonValue(frame))return std::nullopt;
    capturedContent(frame);
    simdjson::ondemand::parser parser;simdjson::padded_string padded(frame);
    simdjson::ondemand::document document=parser.iterate(padded);
    const Type type=document.type();
    std::string_view status,value;unsigned statusCount=0,valueCount=0;bool validValue=true,present=false;
    const auto readValue=[&](Value& item) {
      ++valueCount;
      if(null(item)) {present=false;return;}
      if(item.type()==Type::string) {value=text(item);present=true;return;}
      validValue=false;const std::string_view raw=item.raw_json();(void)raw;
    };
    if(type==Type::object) {
      for(auto field:document.get_object()) {
        const std::string_view key=field.unescaped_key();Value item=field.value();
        if(key=="status") { if(++statusCount>1)return std::nullopt;status=text(item); }
        else if(key=="value")readValue(item);
        else { const std::string_view raw=item.raw_json();(void)raw; }
      }
    } else if(type==Type::array) {
      unsigned index=0;
      for(auto element:document.get_array()) {
        Value item;if(std::move(element).get(item))invalid();
        if(index++==0) {status=text(item);statusCount=1;}
        else readValue(item);
      }
      if(status=="failure"&&valueCount)return std::nullopt;
    } else return std::nullopt;
    if(statusCount!=1||!document.at_end())return std::nullopt;
    return reply(status,valueCount,validValue,value,present);
  } catch(...) { return std::nullopt; }
}

std::optional<std::string> encodeHelperGetReply(const HelperGetReply& value) noexcept {
  try {
    switch(value.kind) {
      case HelperGetKind::missing:return std::string("{\"status\":\"success\"}");
      case HelperGetKind::native_failure:return std::string("{\"status\":\"failure\"}");
      case HelperGetKind::value:break;
      default:return std::nullopt;
    }
    const char* bytes=value.bytes.empty()?"":reinterpret_cast<const char*>(value.bytes.data());
    if(!simdjson::validate_utf8(bytes,value.bytes.size()))return std::string("{\"status\":\"failure\"}");
    if(value.bytes.size()>kHelperFrameLimit)return std::nullopt;
    std::string output="{\"status\":\"success\",\"value\":\"";
    const auto append=[&](std::string_view fragment) {if(fragment.size()>kHelperFrameLimit-output.size())return false;output.append(fragment);return true;};
    constexpr char hex[]="0123456789abcdef";
    for(std::uint8_t byte:value.bytes) {
      std::string_view escape;
      switch(byte) {
        case '"':escape="\\\"";break;case '\\':escape="\\\\";break;
        case '\b':escape="\\b";break;case '\f':escape="\\f";break;case '\n':escape="\\n";break;case '\r':escape="\\r";break;case '\t':escape="\\t";break;
        default:break;
      }
      if(!escape.empty()) {if(!append(escape))return std::nullopt;}
      else if(byte<0x20) {const char escaped[]={'\\','u','0','0',hex[byte>>4],hex[byte&15]};if(!append({escaped,6}))return std::nullopt;}
      else {const char raw=static_cast<char>(byte);if(!append({&raw,1}))return std::nullopt;}
    }
    if(!append("\"}"))return std::nullopt;
    return output;
  } catch(...) { return std::nullopt; }
}
}  // namespace healthmd_conformance
