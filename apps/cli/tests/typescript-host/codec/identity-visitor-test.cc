#include "native-identity.h"
#include <simdjson.h>
#include <filesystem>
#include <iostream>
#include <stdexcept>

namespace {
void check(bool condition,std::string_view label){if(!condition)throw std::runtime_error("native identity fixture mismatch: "+std::string(label));}
std::string string(simdjson::dom::element value){return std::string(std::string_view(value.get_string()));}
std::string bytes(std::string_view hex){
  std::string result;result.reserve(hex.size()/2);
  for(std::size_t at=0;at<hex.size();at+=2)result.push_back(static_cast<char>(std::stoul(std::string(hex.substr(at,2)),nullptr,16)));
  return result;
}
}
int main(){
  using namespace healthmd_native_prototype;using healthmd_conformance::Failure;
  try{
    const auto path=std::filesystem::path(__FILE__).parent_path()/"fixtures/native-identity-rust-v1.json";
    simdjson::dom::parser parser;const simdjson::dom::element fixture=parser.load(path.string());
    std::size_t checked=0;
    for(const auto row:fixture["cases"].get_array()){
#if defined(HEALTHMD_IDENTITY_FIRST4)
      if(checked==4)break;
#endif
      const auto id=string(row["case_id"]);const auto raw=bytes(string(row["raw_input_hex"]));const auto before=raw;
      const auto result=row["result"];auto actual=decodeNativeIdentity(raw);
      check(raw==before,id);
      if(!bool(result["ok"])){
        check(std::holds_alternative<Failure>(actual)&&std::get<Failure>(actual)==Failure::direct_storage_unavailable,id);
      }else{
        check(std::holds_alternative<DecodedNativeIdentity>(actual),id);const auto& identity=std::get<DecodedNativeIdentity>(actual);
        check(identity.identity.version==std::uint64_t(result["version"]),id);
        std::size_t index=0;for(const auto value:result["installation_uuid_bytes"].get_array()){check(index<16&&identity.identity.installation_id[index++]==std::uint64_t(value),id);}check(index==16,id);
        check(identity.created_at.unix_seconds==std::int64_t(result["created_unix_seconds"])&&identity.created_at.nanos==std::uint64_t(result["created_nanos"]),id);
        // Every successful timestamp in this immutable corpus is an unescaped
        // JSON string token. Compare to its ORIGINAL input bytes, not the Rust
        // whole-second serializer (which deliberately drops fractions/offsets).
        // Do not parse the full input with DOM: skipped unknown values can carry
        // raw invalid UTF8 or lone surrogates, accepted by owning Serde.
        check(!identity.created_at_input.empty(),id);
        const auto quoted='"'+identity.created_at_input+'"';
        check(raw.find(quoted)!=std::string::npos,id);
      }
      ++checked;
    }
#if defined(HEALTHMD_IDENTITY_FIRST4)
    check(checked==4,"first four case count");
#else
    check(checked==72,"full actual Rust case count");
#endif
    std::cout<<"identity-visitor: "<<checked<<" actual Rust cases passed; original files remain caller-owned\n";
  }catch(const std::exception& error){std::cerr<<error.what()<<'\n';return 1;}
}
