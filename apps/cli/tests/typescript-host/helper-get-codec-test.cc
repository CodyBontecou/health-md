#include "helper-get-codec.h"
#include <simdjson.h>
#include <fstream>
#include <iostream>
#include <iterator>
#include <stdexcept>

namespace {
std::string string(simdjson::dom::element value) { return std::string(std::string_view(value.get_string())); }
std::string bytes(simdjson::dom::element value) {
  simdjson::dom::element field;
  if(!value.at_key("text").get(field))return string(field);
  if(!value.at_key("hex").get(field)) {
    const auto hex=string(field);std::string result;
    for(std::size_t at=0;at<hex.size();at+=2)result.push_back(static_cast<char>(std::stoul(hex.substr(at,2),nullptr,16)));
    return result;
  }
  const auto optional=[&](const char* key) {simdjson::dom::element item;return value.at_key(key).get(item)?std::string{}:string(item);};
  const auto count=std::uint64_t(value["repeat_count"]),byte=std::uint64_t(value["repeat_byte"]);
  if(count>1048577||byte>255)throw std::runtime_error("invalid synthetic descriptor");
  return optional("prefix")+std::string(static_cast<std::size_t>(count),static_cast<char>(byte))+optional("suffix");
}
void require(bool value,const std::string& id) {if(!value)throw std::runtime_error("GET codec fixture mismatch: "+id);}
void fixture(const char* path,std::size_t& total) {
  using namespace healthmd_conformance;
  simdjson::dom::parser parser;const simdjson::dom::element document=parser.load(path);
  require(string(document["canonical_request"])==kHelperGetRequest,"canonical-request");
  for(auto row:document["cases"].get_array()) {
    const auto id=string(row["case_id"]),mode=string(row["mode"]),input=bytes(row["input"]);
    const auto result=row["result"];
    if(mode=="request")require(admitHelperGetRequest(input)==bool(result["admitted"]),id);
    else if(mode=="response") {
      auto actual=decodeHelperGetReply(input);require(actual.has_value()==bool(result["decoded"]),id);
      if(actual) {
        const auto kind=string(result["kind"]);
        require((kind=="missing"&&actual->kind==HelperGetKind::missing)||(kind=="value"&&actual->kind==HelperGetKind::value)||(kind=="native_failure"&&actual->kind==HelperGetKind::native_failure),id);
        if(actual->kind==HelperGetKind::value)require(std::string(actual->bytes.begin(),actual->bytes.end())==bytes(result["value"]),id);
        else require(actual->bytes.empty(),id);
      }
    } else if(mode=="encode") {
      const auto kind=string(row["kind"]);
      const auto actual=encodeHelperGetReply({kind=="missing"?HelperGetKind::missing:kind=="native_failure"?HelperGetKind::native_failure:HelperGetKind::value,{input.begin(),input.end()}});
      require(actual.has_value()==bool(result["encoded"]),id);
      if(actual) {require(*actual==bytes(result["frame"]),id);require(actual->size()==std::uint64_t(result["byte_count"]),id);}
    } else require(false,id);
    ++total;
  }
}
}  // namespace
int main(int argc,char**argv) {
  if(argc<2)return 2;
  try {
    std::size_t count=0;
    for(int index=1;index<argc;index++)fixture(argv[index],count);
    std::cout<<"PASS: "<<count<<" actual-Rust helper GET codec cases\n";
  }catch(const std::exception& error){std::cerr<<error.what()<<'\n';return 1;}
}
