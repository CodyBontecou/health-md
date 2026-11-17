#include "agent-data-cursor-mac.h"
#include <cstdio>
#include <stdexcept>
#include <string>
#include <vector>
#include <algorithm>
#include <type_traits>
using namespace healthmd_conformance;
namespace {
unsigned checks=0;
void check(bool v){++checks;if(!v)throw std::runtime_error("fixed native MAC mismatch");}
CursorMacCapability create(NativeCursorMacSession& s){auto r=s.create();check(std::holds_alternative<CursorMacCapability>(r));return std::get<CursorMacCapability>(r);}
[[maybe_unused]] std::string hex(const std::array<std::uint8_t,32>& bytes){std::string r;const char* digits="0123456789abcdef";for(auto b:bytes){r+=digits[b>>4];r+=digits[b&15];}return r;}
void firstFixed(){
 NativeCursorMacSession session;const auto handle=create(session);const std::uint8_t abc[]={'a','b','c'};const auto signedValue=session.sign(handle,abc);check(std::holds_alternative<std::array<std::uint8_t,32>>(signedValue));const auto mac=std::get<std::array<std::uint8_t,32>>(signedValue);
#if defined(HEALTHMD_SYNTHETIC_CURSOR_FIXED_KEY) && HEALTHMD_SYNTHETIC_CURSOR_FIXED_KEY == 1
 check(hex(mac)=="127da4ced6a839b8f6118bc244684d2663e70cb5ff0adeefca89d7e74d5a0525");check(session.stats().random_fills==0);
#else
 check(session.stats().random_fills==1);
#endif
 const auto verified=session.verify(handle,abc,mac);check(std::holds_alternative<bool>(verified)&&std::get<bool>(verified));check(session.close(handle));const auto stats=session.stats();check(stats.creates==1&&stats.signs==1&&stats.verifies==1&&stats.closes==1&&stats.live==0&&stats.signed_bytes==3&&stats.verified_bytes==3);
}
bool unavailable(const std::variant<std::array<std::uint8_t,32>,NativeCursorMacError>& r){return std::holds_alternative<NativeCursorMacError>(r);}
bool unavailable(const std::variant<bool,NativeCursorMacError>& r){return std::holds_alternative<NativeCursorMacError>(r);}
bool same(const NativeCursorMacStats& a,const NativeCursorMacStats& b){return a.creates==b.creates&&a.signs==b.signs&&a.verifies==b.verifies&&a.closes==b.closes&&a.live==b.live&&a.random_fills==b.random_fills&&a.signed_bytes==b.signed_bytes&&a.verified_bytes==b.verified_bytes;}
void vectorsAndInputs(){
 NativeCursorMacSession s;auto handle=create(s);const auto empty=s.sign(handle,{});check(!unavailable(empty));
#if defined(HEALTHMD_SYNTHETIC_CURSOR_FIXED_KEY) && HEALTHMD_SYNTHETIC_CURSOR_FIXED_KEY == 1
 check(hex(std::get<std::array<std::uint8_t,32>>(empty))=="9dac6a74401b46ed9b489d0e19d68d1b13cc6b5090352fdcfa5bd74df4e69d87");
#endif
 std::vector<std::uint8_t> large(65537,'a');const auto value=s.sign(handle,large);check(!unavailable(value));const auto mac=std::get<std::array<std::uint8_t,32>>(value);
#if defined(HEALTHMD_SYNTHETIC_CURSOR_FIXED_KEY) && HEALTHMD_SYNTHETIC_CURSOR_FIXED_KEY == 1
 check(hex(mac)=="a856797b9f2e461369917a9f0486935a53c1219886885eaf2cecc03e84244bfc");
#endif
 auto verified=s.verify(handle,large,mac);check(std::holds_alternative<bool>(verified)&&std::get<bool>(verified));
 // No message quota is inherited from the separate64KiB-update SHA interface.
 const auto before=s.stats();const std::array<std::uint8_t,31> shortMac{};const std::array<std::uint8_t,33> longMac{};
 auto shortResult=s.verify(handle,large,shortMac);auto longResult=s.verify(handle,large,longMac);check(std::holds_alternative<bool>(shortResult)&&!std::get<bool>(shortResult));check(std::holds_alternative<bool>(longResult)&&!std::get<bool>(longResult));check(same(before,s.stats()));
 auto bad=mac;bad[0]^=1;auto badResult=s.verify(handle,large,bad);check(std::holds_alternative<bool>(badResult)&&!std::get<bool>(badResult));
 std::vector<std::uint8_t> caller={'a','b','c'};auto owned=s.sign(handle,caller);check(!unavailable(owned));std::fill(caller.begin(),caller.end(),0);const std::uint8_t original[]={'a','b','c'};auto after=s.verify(handle,original,std::get<std::array<std::uint8_t,32>>(owned));check(std::holds_alternative<bool>(after)&&std::get<bool>(after));
 const auto stats=s.stats();check(stats.signs==3&&stats.verifies==3&&stats.signed_bytes==65540&&stats.verified_bytes==131077);check(s.close(handle));
}
void ownershipAndRotation(){
 NativeCursorMacSession first,other;auto one=create(first),two=create(first),foreign=create(other);const std::uint8_t input[]={'a','b','c'};
 const auto before=first.stats();check(unavailable(first.sign(nullptr,input)));check(unavailable(first.verify(nullptr,input,{})));check(!first.close(nullptr));check(unavailable(first.sign(foreign,input)));check(unavailable(first.verify(foreign,input,{})));check(!first.close(foreign));check(same(before,first.stats()));
 const auto a=first.sign(one,input),b=first.sign(two,input);check(!unavailable(a)&&!unavailable(b));
#if defined(HEALTHMD_SYNTHETIC_CURSOR_FIXED_KEY) && HEALTHMD_SYNTHETIC_CURSOR_FIXED_KEY == 1
 check(std::get<std::array<std::uint8_t,32>>(a)==std::get<std::array<std::uint8_t,32>>(b));check(first.stats().random_fills==0);
#else
 check(std::get<std::array<std::uint8_t,32>>(a)!=std::get<std::array<std::uint8_t,32>>(b));check(first.stats().random_fills==2);
 auto wrong=first.verify(two,input,std::get<std::array<std::uint8_t,32>>(a));check(std::holds_alternative<bool>(wrong)&&!std::get<bool>(wrong));
#endif
 check(first.close(one));const auto closed=first.stats();check(!first.close(one));check(unavailable(first.sign(one,input)));check(unavailable(first.verify(one,input,{})));check(same(closed,first.stats()));
 first.closeAll();const auto all=first.stats();check(all.creates==2&&all.closes==2&&all.live==0);first.closeAll();check(same(all,first.stats()));check(std::holds_alternative<NativeCursorMacError>(first.create()));check(!first.close(two));check(unavailable(first.sign(two,input)));check(unavailable(first.verify(two,input,{})));check(same(all,first.stats()));
 check(!unavailable(other.sign(foreign,input)));check(other.stats().live==1&&other.stats().closes==0);
 CursorMacCapability retained;{NativeCursorMacSession ended;retained=create(ended);check(!unavailable(ended.sign(retained,input)));}
 NativeCursorMacSession later;auto current=create(later);check(unavailable(later.sign(retained,input)));check(unavailable(later.verify(retained,input,{})));check(!later.close(retained));check(later.stats().signs==0&&later.stats().verifies==0&&later.stats().live==1);check(!unavailable(later.sign(current,input)));later.closeAll();check(later.stats().closes==1&&later.stats().live==0);
}
void actualRustCursor(){
#if defined(HEALTHMD_SYNTHETIC_CURSOR_FIXED_KEY) && HEALTHMD_SYNTHETIC_CURSOR_FIXED_KEY == 1
 // Rawpayload/signature decoded from actual source-copiedRust first cursor;
 // not reserialized/canonicalized or generated by this implementation.
 constexpr char payload[]=R"PAYLOAD({"version":1,"index_revision":"dd0cc6adb5e11e042c993a703b1f1384e5658794373fa22ca7272a5e23811a0f","query_fingerprint":"2172dd9c5e66774df6bb667acd091c96e4bd32763955429f820cbfa46d74fa84","offset":4})PAYLOAD";
 const std::array<std::uint8_t,32> expected={0x83,0x00,0x9a,0xc8,0xc5,0x83,0x83,0xe0,0x20,0xeb,0x8c,0x85,0x5e,0x7d,0x14,0x56,0xf2,0x92,0x34,0xe8,0xf5,0x34,0x1e,0x03,0xac,0x32,0x6c,0x25,0x16,0x33,0xd9,0x54};
 NativeCursorMacSession session;auto handle=create(session);const auto message=std::span<const std::uint8_t>(reinterpret_cast<const std::uint8_t*>(payload),sizeof(payload)-1);const auto signedValue=session.sign(handle,message);check(!unavailable(signedValue)&&std::get<std::array<std::uint8_t,32>>(signedValue)==expected);
 const auto verified=session.verify(handle,message,expected);check(std::holds_alternative<bool>(verified)&&std::get<bool>(verified));check(session.close(handle));
#endif
}
static_assert(!std::is_default_constructible_v<NativeCursorMacHandle>);
static_assert(!std::is_copy_constructible_v<NativeCursorMacSession>);

}
int main(){try{firstFixed();std::printf("native-cursor-mac: firstMAC gate passed\n");vectorsAndInputs();ownershipAndRotation();actualRustCursor();std::printf("native-cursor-mac: %u vector/ownership/rotation/cursor checks passed\n",checks);return 0;}catch(...){std::fprintf(stderr,"native cursor MAC conformance failure\n");return 1;}}
