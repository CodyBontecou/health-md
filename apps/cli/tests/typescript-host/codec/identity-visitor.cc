// Existing-identity model adapter only. No discovery, creation or serialization.
// JSON token traversal uses the existing source-adapted Serde IgnoredAny
// validator and simdjson. UUID decoding is mechanically copied from the
// qualified trust visitor's uuid helper (uuid 1.24 public-API oracle policy).
#include "native-identity.h"
#include "native-codec.h"
#include <simdjson.h>
#include <algorithm>
#include <utility>

namespace healthmd_native_prototype {
namespace {
using Value=simdjson::ondemand::value;
using Type=simdjson::ondemand::json_type;
using healthmd_conformance::Uuid;
struct Invalid {};
[[noreturn]] void invalid(){throw Invalid{};}
std::string_view trim(std::string_view value){
  const auto space=[](char c){return c==' '||c=='\t'||c=='\r'||c=='\n';};
  while(!value.empty()&&space(value.front()))value.remove_prefix(1);
  while(!value.empty()&&space(value.back()))value.remove_suffix(1);
  return value;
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
}  // namespace

NativeIdentityResult decodeNativeIdentity(std::string_view raw) noexcept {
  try {
    // Serde IgnoredAny may skip invalid UTF8 bytes only inside unknown values.
    // This same-length structural shadow preserves punctuation and escapes;
    // every interpreted key/string below is checked using ORIGINAL byte spans.
    std::string shadow(raw);
    for(char& byte:shadow)if(static_cast<unsigned char>(byte)>=128)byte='?';
    if(!validIgnoredJsonValue(shadow))invalid();
    simdjson::ondemand::parser parser;simdjson::padded_string padded(shadow);
    simdjson::ondemand::document document=parser.iterate(padded);
    const auto original=[&](std::string_view token){
      const auto offset=static_cast<std::size_t>(token.data()-padded.data());
      if(offset>raw.size()||token.size()>raw.size()-offset)invalid();
      return raw.substr(offset,token.size());
    };
    const auto originalString=[&](Value& value){
      if(value.type()!=Type::string)invalid();
      const std::string_view token=value.raw_json();
      const auto bytes=original(token);
      if(!simdjson::validate_utf8(bytes))invalid();
      simdjson::ondemand::parser stringParser;simdjson::padded_string stringBytes(bytes);
      simdjson::ondemand::document stringDocument=stringParser.iterate(stringBytes);
      const std::string_view decoded=stringDocument.get_string();
      std::string result(decoded);
      if(!stringDocument.at_end())invalid();
      return result;
    };
    DecodedNativeIdentity identity{};unsigned seen=0;
    const auto field=[&](unsigned index,Value& value){
      if(index>=3||(seen&(1u<<index)))invalid();
      seen|=1u<<index;
      switch(index){
        case 0:{
          if(value.type()!=Type::number)invalid();
          const std::string_view number=value.raw_json();
          // No other u16 value passes ClientIdentity.validate; floats/exponents
          // are not admitted as integers by Serde, even when numerically one.
          if(trim(number)!="1")invalid();identity.identity.version=1;break;
        }
        case 1:identity.identity.installation_id=uuid(originalString(value));break;
        case 2:{
          identity.created_at_input=originalString(value);
          const auto parsed=parseNativeIdentityClock(identity.created_at_input);
          if(!parsed)invalid();identity.created_at=*parsed;break;
        }
      }
    };
    const Type type=document.type();
    if(type==Type::object){
      for(auto candidate:document.get_object()){
        simdjson::ondemand::field member;if(std::move(candidate).get(member))invalid();
        const std::string_view keyToken=member.key_raw_json_token();
        if(!simdjson::validate_utf8(original(keyToken)))invalid();
        const std::string_view key=member.unescaped_key();auto& value=member.value();
        const unsigned index=key=="version"?0:key=="installationID"?1:key=="createdAt"?2:3;
        if(index<3)field(index,value);
        else{const std::string_view ignored=value.raw_json();(void)ignored;}
      }
    }else if(type==Type::array){
      unsigned index=0;
      for(auto candidate:document.get_array()){Value value;if(std::move(candidate).get(value))invalid();field(index++,value);}
    }else invalid();
    if(seen!=7||!document.at_end()||std::all_of(identity.identity.installation_id.begin(),identity.identity.installation_id.end(),[](auto byte){return byte==0;}))invalid();
    return identity;
  }catch(...){return healthmd_conformance::Failure::direct_storage_unavailable;}
}
}  // namespace healthmd_native_prototype
