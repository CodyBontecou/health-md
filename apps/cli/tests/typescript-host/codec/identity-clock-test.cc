// Expectations come only from the immutable actual Rust identity corpus.
#include "native-identity-clock.h"
#include <simdjson.h>
#include <cstdio>
#include <stdexcept>
#include <string>
using namespace healthmd_native_prototype;
int main(int argc,char** argv){
 try {
  if(argc!=3||(std::string_view(argv[2])!="first"&&std::string_view(argv[2])!="strings"))throw std::runtime_error("fixed test invocation");
  const bool first=std::string_view(argv[2])=="first";
  simdjson::dom::parser parser;const simdjson::padded_string fixture=simdjson::padded_string::load(argv[1]);
  const simdjson::dom::element doc=parser.parse(fixture);unsigned checks=0;
  for(auto item:doc["cases"].get_array()){
   const std::string id(item["case_id"].get_string().value());
   const bool selected=first?(id=="canonical-valid"||id=="date-offset"||id=="date-leap-second"):
       (id=="canonical-valid"||id=="malformed-date"||id.starts_with("date-"));
   if(!selected)continue;
   const std::string_view hex=item["raw_input_hex"].get_string();std::string raw;
   auto nibble=[](char c){return c<='9'?c-'0':c-'a'+10;};
   for(std::size_t at=0;at<hex.size();at+=2)raw.push_back(static_cast<char>(nibble(hex[at])*16+nibble(hex[at+1])));
   simdjson::dom::parser identityParser;const simdjson::dom::element identity=identityParser.parse(raw);
   auto created=identity["createdAt"];
   // Numeric/null/bool cases test identity JSON field typing, not clock strings.
   if(!created.is_string())continue;
   const std::string_view input=created.get_string();
   const bool expected=item["result"]["ok"].get_bool();const auto actual=parseNativeIdentityClock(input);
   bool okay=actual.has_value()==expected;
   if(expected&&actual)okay=okay&&actual->unix_seconds==item["result"]["created_unix_seconds"].get_int64().value()&&actual->nanos==item["result"]["created_nanos"].get_uint64().value();
   if(!okay){std::fprintf(stderr,"clock oracle mismatch: %s\n",id.c_str());return 1;}
   ++checks;std::printf("clock oracle case: %s\n",id.c_str());
  }
  if(checks!=(first?3U:26U))throw std::runtime_error("fixed selected clock-string case count");
  std::printf("identity-clock: %u actual Rust cases passed\n",checks);return 0;
 }catch(...){std::fprintf(stderr,"identity clock conformance setup failed\n");return 1;}
}
