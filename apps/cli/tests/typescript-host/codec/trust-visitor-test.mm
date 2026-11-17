#include "native-trust.h"
#import <Foundation/Foundation.h>
#include <cstdio>
#include <cstdlib>
#include <string_view>
using namespace healthmd_native_prototype;
using namespace healthmd_conformance;
namespace {
unsigned case_index=0, checks=0;
void check(bool okay, const char* stage) {
  ++checks;
  if(!okay) { std::fprintf(stderr,"native trust visitor mismatch synthetic case %u (%s)\n",case_index,stage);std::exit(1); }
}
NSString* nativeString(const std::string& text) {
  return [[NSString alloc] initWithBytes:text.data() length:text.size() encoding:NSUTF8StringEncoding];
}
void stringEqual(const std::string& actual,id expected) {
  NSString* text=nativeString(actual);
  check(text!=nil && [text isEqualToString:expected],"exact string bytes");
#if !__has_feature(objc_arc)
  [text release];
#endif
}
void dateEqual(const AppleDate& actual,NSDictionary* expected,NSString* seconds,NSString* nanos) {
  check(actual.unix_seconds==[expected[seconds] longLongValue] && actual.nanos==[expected[nanos] unsignedIntValue],"native clock seconds/nanoseconds");
}
void publicEqual(const Metadata& metadata,NSDictionary* document) {
  stringEqual(metadata.installation_id,document[@"installation_id"]);
  NSArray* devices=document[@"devices"];
  check(metadata.sources.size()==devices.count,"source count");
  for(std::size_t i=0;i<metadata.sources.size();++i) {
    const auto& source=metadata.sources[i];NSDictionary* expected=devices[i];
    stringEqual(source.installation_id,expected[@"installation_id"]);stringEqual(source.display_name,expected[@"name"]);
    stringEqual(source.paired_at,expected[@"paired_at"]);stringEqual(source.last_connected_at,expected[@"last_connected_at"]);
    id platform=expected[@"platform"];
    check((source.platform==Platform::absent && platform==[NSNull null]) ||
          (source.platform==Platform::ios && [platform isEqual:@"ios"]) ||
          (source.platform==Platform::android && [platform isEqual:@"android"]),"platform");
  }
}
unsigned run(NSString* path) {
  NSData* bytes=[NSData dataWithContentsOfFile:path];check(bytes!=nil,"immutable fixture readable");
  NSDictionary* fixture=[NSJSONSerialization JSONObjectWithData:bytes options:0 error:nullptr];
  check([fixture isKindOfClass:[NSDictionary class]],"fixture object");
  unsigned count=0;Uuid owner{};owner.fill(0x11);owner[6]=0x41;owner[8]=0x81;
  for(NSDictionary* item in fixture[@"cases"]) {
    @autoreleasepool {
      ++case_index;++count;
      NSDictionary* expected=item[@"result"];
      if(item[@"raw_input_utf8"]==[NSNull null]) {
        auto provider=std::make_shared<MemoryProvider>(Identity{1,owner},std::monostate{});
        auto opened=RetainedContext::open(provider);
        auto context=std::move(std::get<std::unique_ptr<RetainedContext>>(opened));
        auto projected=context->snapshot();check([expected[@"ok"] boolValue],"missing credential expected");
        publicEqual(std::get<Metadata>(projected),expected[@"public_document"]);
        check(provider->identityReads()==1 && provider->trustReads()==1,"missing native context reads");
        continue;
      }
      NSData* raw=[item[@"raw_input_utf8"] dataUsingEncoding:NSUTF8StringEncoding];
      check(raw!=nil,"actual UTF8 input");
      auto parsed=decodeNativeTrust(std::string_view(static_cast<const char*>(raw.bytes),raw.length),owner);
      const bool success=std::holds_alternative<DecodedTrust>(parsed);
      check(success==[expected[@"ok"] boolValue],"oracle acceptance");
      if(!success) {
        NSString* code=[NSString stringWithUTF8String:failureCode(std::get<Failure>(parsed))];
        check([code isEqualToString:expected[@"error_code"]],"fixed failure");continue;
      }
      auto& decoded=std::get<DecodedTrust>(parsed);
      check(decoded.legacy_mac_present==[expected[@"legacy_mac_present"] boolValue],"legacy Mac presence");
      NSArray* clocks=expected[@"parsed_clients"];
      check(decoded.clocks.size()==clocks.count && decoded.trust.clients.size()==clocks.count,"parsed input order count");
      for(std::size_t i=0;i<decoded.clocks.size();++i) {
        NSDictionary* clock=clocks[i];const auto& actual=decoded.clocks[i];
        dateEqual(actual.paired,clock,@"paired_at_seconds",@"paired_at_nanos");
        dateEqual(actual.last_connected,clock,@"last_connected_at_seconds",@"last_connected_at_nanos");
        check(decoded.trust.clients[i].reconnect_secret.size()==[clock[@"reconnect_byte_count"] unsignedLongLongValue],"native reconnect count");
        if(clock[@"wake"]==[NSNull null])check(!actual.wake,"missing wake");
        else {
          check(actual.wake.has_value(),"wake present");NSDictionary* wake=clock[@"wake"];
          dateEqual(actual.wake->enrolled,wake,@"enrolled_seconds",@"enrolled_nanos");
          check(actual.wake->key_byte_count==[wake[@"key_byte_count"] unsignedLongLongValue],"native wake key count");
        }
      }
      // The immutable77+extras have at most one source: no invented Unicode sort.
      check(decoded.trust.clients.size()<=1,"multi-source ordering qualification required");
      auto provider=std::make_shared<MemoryProvider>(Identity{1,owner},std::move(decoded.trust));
      auto opened=RetainedContext::open(provider);
      auto context=std::move(std::get<std::unique_ptr<RetainedContext>>(opened));auto projected=context->snapshot();
      check(std::holds_alternative<Metadata>(projected),"native retained context validation");
      publicEqual(std::get<Metadata>(projected),expected[@"public_document"]);
    }
  }
  return count;
}
}
int main(int argc,char** argv) {
  @autoreleasepool {
    if(argc!=3) {std::fputs("two immutable synthetic fixture paths required\n",stderr);return 2;}
    const unsigned incumbent=run([NSString stringWithUTF8String:argv[1]]);
    const unsigned extras=run([NSString stringWithUTF8String:argv[2]]);
    check(incumbent==77 && extras==47,"fixture case counts");
    Uuid owner{};owner.fill(0x11);owner[6]=0x41;owner[8]=0x81;
    const std::string bad="\xff";
    check(std::get<Failure>(decodeNativeTrust(bad,owner))==Failure::direct_storage_unavailable,"UTF8 decode before model errors");
    std::printf("trust-visitor: %u incumbent + %u extra Rust cases, %u checks matched; UTF8 source-boundary check passed\n",incumbent,extras,checks);
  }
}
