// Synthetic compatibility prototype: ordered simdjson OnDemand traversal with
// independently source-adapted serde ignored-value and numerical/date helpers.
#include "native-trust.h"
#include <simdjson.h>
#import <Foundation/Foundation.h>
#include <algorithm>
#include <array>
#include <limits>
#include <stdexcept>

static_assert(simdjson::SIMDJSON_VERSION_MAJOR == 5 && simdjson::SIMDJSON_VERSION_MINOR == 0 &&
              simdjson::SIMDJSON_VERSION_REVISION == 6, "Prototype requires audited simdjson 5.0.6");
namespace healthmd_native_prototype {
namespace {
using namespace healthmd_conformance;
using Value = simdjson::ondemand::value;
using Object = simdjson::ondemand::object;
struct Invalid {};
[[noreturn]] void invalid() { throw Invalid{}; }
std::string_view trim(std::string_view raw) {
  while (!raw.empty() && (raw.back()==' ' || raw.back()=='\r' || raw.back()=='\n' || raw.back()=='\t')) raw.remove_suffix(1);
  return raw;
}
std::string text(Value& value) {
  std::string_view string;
  if (value.get_string().get(string)) invalid();
  return std::string(string);
}
bool null(Value& value) {
  simdjson::ondemand::json_type type;
  if (value.type().get(type)) invalid();
  if (type != simdjson::ondemand::json_type::null) return false;
  bool result = false;
  if (value.is_null().get(result) || !result) invalid();
  return true;
}
void ignored(Value& value) {
  std::string_view raw;
  if (value.raw_json().get(raw) || !validIgnoredJsonValue(raw)) invalid();
}
std::string_view number(Value& value) {
  simdjson::ondemand::json_type type;
  std::string_view raw;
  if (value.type().get(type) || type != simdjson::ondemand::json_type::number || value.raw_json().get(raw)) invalid();
  return trim(raw);
}
AppleDate date(Value& value) {
  auto result = parseAppleDate(number(value));
  if (!result) invalid();
  return std::move(*result);
}
Uuid uuid(std::string_view input) {
  if (input.size()==38 && input.front()=='{' && input.back()=='}') input=input.substr(1,36);
  else if (input.size()==45 && input.substr(0,9)=="urn:uuid:") input.remove_prefix(9);
  if (input.size()!=32 && input.size()!=36) invalid();
  Uuid result{}; std::size_t offset=0;
  auto nibble=[](char byte)->unsigned {
    if(byte>='0'&&byte<='9')return byte-'0';
    if(byte>='a'&&byte<='f')return byte-'a'+10;
    if(byte>='A'&&byte<='F')return byte-'A'+10;
    invalid();
  };
  for (std::size_t index=0;index<16;++index) {
    if(input.size()==36&&(index==4||index==6||index==8||index==10)) {
      if(input[offset++]!='-')invalid();
    }
    result[index]=static_cast<std::uint8_t>((nibble(input[offset])<<4)|nibble(input[offset+1])); offset+=2;
  }
  return result;
}
std::vector<std::uint8_t> base64(Value& value) {
  const auto string=text(value);
  NSData* encoded=[NSData dataWithBytes:string.data() length:string.size()];
  NSData* decoded=[[NSData alloc] initWithBase64EncodedData:encoded options:0];
  struct ReleaseData {
    NSData* value;
    ~ReleaseData() {
#if !__has_feature(objc_arc)
      [value release];
#endif
    }
  } release{decoded};
  if(decoded==nil || ![[decoded base64EncodedDataWithOptions:0] isEqualToData:encoded]) invalid();
  std::vector<std::uint8_t> result;
  if(decoded.length) {
    const auto* bytes=static_cast<const std::uint8_t*>(decoded.bytes);
    result.assign(bytes,bytes+decoded.length);
  }
  return result;
}
std::uint16_t port(Value& value) {
  const auto raw=number(value);
  if(raw.empty()) invalid();
  unsigned result=0;
  for(char byte:raw) {
    if(byte<'0'||byte>'9') invalid();
    result=result*10+static_cast<unsigned>(byte-'0');
    if(result>65535)invalid();
  }
  return static_cast<std::uint16_t>(result);
}
template<std::size_t N,typename Callback>
void fields(Object object, const std::array<std::string_view,N>& keys, unsigned required, Callback callback) {
  unsigned seen=0;
  for(auto candidate:object) {
    simdjson::ondemand::field field;
    if(std::move(candidate).get(field))invalid();
    std::string_view key;
    if(field.unescaped_key().get(key))invalid();
    const auto found=std::find(keys.begin(),keys.end(),key);
    auto& value=field.value();
    if(found==keys.end()) { ignored(value); continue; }
    const auto index=static_cast<unsigned>(found-keys.begin());
    if(seen&(1u<<index))invalid();
    seen|=1u<<index;
    callback(index,value);
  }
  if((seen&required)!=required)invalid();
}
Object object(Value& value) {
  Object result;
  if(value.get_object().get(result))invalid();
  return result;
}
DecodedWakeClock wake(Value& value) {
  DecodedWakeClock result{};
  fields(object(value),std::array<std::string_view,3>{"wakeID","wakeKey","enrolledAt"},7,
    [&](unsigned index,Value& member) {
      switch(index) {
        case 0: (void)text(member);break; // empty wake ID is accepted by incumbent
        case 1: result.key_byte_count=base64(member).size();break;
        case 2: result.enrolled=date(member);break;
      }
    });
  return result;
}
void legacyMac(Value& value) {
  fields(object(value),std::array<std::string_view,6>{"installationID","displayName","host","port","reconnectSecret","pairedAt"},63,
    [](unsigned index,Value& member) {
      switch(index) {
        case 0: (void)uuid(text(member));break;
        case 1: case 2: (void)text(member);break;
        case 3: (void)port(member);break;
        case 4: (void)base64(member);break;
        case 5: (void)date(member);break;
      }
    }); // nil IDs, empty names/hosts and arbitrary decoded secret length remain accepted
}
std::pair<Client,DecodedClientClocks> client(Value& value) {
  Client result;DecodedClientClocks clocks{};
  fields(object(value),std::array<std::string_view,7>{"installationID","displayName","platform","reconnectSecret","pairedAt","lastConnectedAt","wake"},0b0111011,
    [&](unsigned index,Value& member) {
      switch(index) {
        case 0: result.installation_id=uuid(text(member));break;
        case 1: result.display_name=text(member);break;
        case 2: {
          if(null(member))break;
          const auto platform=text(member);
          if(platform=="ios")result.platform=Platform::ios;
          else if(platform=="android")result.platform=Platform::android;
          else if(platform=="macos_cli")result.platform=Platform::cli;
          else invalid();
          break;
        }
        case 3: result.reconnect_secret=base64(member);break;
        case 4: clocks.paired=date(member);result.paired_at=clocks.paired.utc_seconds;break;
        case 5: clocks.last_connected=date(member);result.last_connected_at=clocks.last_connected.utc_seconds;break;
        case 6: if(!null(member))clocks.wake=wake(member);break;
      }
    });
  return {std::move(result),std::move(clocks)};
}
}
NativeTrustResult decodeNativeTrust(std::string_view raw,const healthmd_conformance::Uuid& retained_owner) noexcept {
  if(!simdjson::validate_utf8(raw))return healthmd_conformance::Failure::direct_storage_unavailable;
  try {
    @autoreleasepool {
      if(!validIgnoredJsonValue(raw))invalid(); // no lazy skip can hide invalid JSON grammar
      simdjson::ondemand::parser parser;
      if(parser.allocate(raw.size(),raw.size()+1))invalid();
      simdjson::padded_string input(raw);
      simdjson::ondemand::document document;
      if(parser.iterate(input).get(document))invalid();
      Object root;
      if(document.get_object().get(root))invalid();
      DecodedTrust result;
      fields(root,std::array<std::string_view,3>{"ownerInstallationID","trustedMac","trustedClients"},5,
        [&](unsigned index,Value& value) {
          if(index==0)result.trust.owner_installation_id=uuid(text(value));
          if(index==1 && !null(value)) { legacyMac(value);result.legacy_mac_present=true; }
          if(index==2) {
            simdjson::ondemand::array array;
            if(value.get_array().get(array))invalid();
            for(auto candidate:array) {
              Value entry;
              if(std::move(candidate).get(entry))invalid();
              auto parsed=client(entry);result.trust.clients.push_back(std::move(parsed.first));result.clocks.push_back(std::move(parsed.second));
            }
          }
        });
      // Match TrustStore.load: decode the COMPLETE model before owner/client validation.
      if(result.trust.owner_installation_id!=retained_owner)invalid();
      for(const auto& source:result.trust.clients) {
        const bool is_nil=std::all_of(source.installation_id.begin(),source.installation_id.end(),[](auto byte){return byte==0;});
        if(is_nil || source.display_name.empty() || source.platform==healthmd_conformance::Platform::cli || source.reconnect_secret.size()!=32)invalid();
      }
      return result;
    }
  } catch(...) { return healthmd_conformance::Failure::direct_trust_invalid; }
}
} // namespace healthmd_native_prototype
