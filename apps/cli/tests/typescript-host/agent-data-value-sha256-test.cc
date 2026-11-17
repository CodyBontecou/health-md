#include "agent-data-value-sha256.h"
#include <cstdio>
#include <stdexcept>
#include <vector>
#include <array>
#include <algorithm>
#include <type_traits>
using namespace healthmd_conformance;
namespace {
unsigned checks=0;
void check(bool v){++checks;if(!v)throw std::runtime_error("fixed native hash mismatch");}
void firstValue(){
 NativeValueSha256Session session;auto result=session.create();check(std::holds_alternative<ValueSha256Capability>(result));const auto handle=std::get<ValueSha256Capability>(result);
 const std::uint8_t value[]={'1','2','3','4','5'};check(session.update(handle,value));const auto digest=session.finish(handle);
 check(std::holds_alternative<std::string>(digest)&&std::get<std::string>(digest)=="5994471abb01112afcc18159f6cc74b4f511b99806da59b3caf5a9c173cacfc5");
 const auto stats=session.stats();check(stats.creates==1&&stats.updates==1&&stats.finishes==1&&stats.discards==0&&stats.live==0&&stats.updated_bytes==5);
}
constexpr const char* empty="e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
constexpr const char* abc="ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
constexpr const char* million="cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0";
ValueSha256Capability create(NativeValueSha256Session& session){auto r=session.create();check(std::holds_alternative<ValueSha256Capability>(r));return std::get<ValueSha256Capability>(r);}
void digest(NativeValueSha256Session& session,const ValueSha256Capability& handle,const char* expected){auto r=session.finish(handle);check(std::holds_alternative<std::string>(r)&&std::get<std::string>(r)==expected);}
bool unavailable(const std::variant<std::string,NativeValueSha256Error>& result){return std::holds_alternative<NativeValueSha256Error>(result);}
bool sameStats(const NativeValueSha256Stats& a,const NativeValueSha256Stats& b){return a.creates==b.creates&&a.updates==b.updates&&a.finishes==b.finishes&&a.discards==b.discards&&a.live==b.live&&a.updated_bytes==b.updated_bytes;}
void knownVectors(){
 NativeValueSha256Session session;auto zero=create(session);check(session.update(zero,{}));digest(session,zero,empty);
 auto letters=create(session);const std::uint8_t a[]={'a'},bc[]={'b','c'};check(session.update(letters,a));check(session.update(letters,bc));digest(session,letters,abc);
 auto large=create(session);const std::vector<std::uint8_t> chunk(10000,'a');for(unsigned i=0;i<100;++i)check(session.update(large,chunk));digest(session,large,million);
 auto split=create(session);std::uint64_t total=0;unsigned updates=0;
 for(std::size_t size:{0U,1U,65535U,65536U}){std::vector<std::uint8_t> bytes(size,'a');check(session.update(split,bytes));total+=size;++updates;}
 while(total<1000000){const auto size=std::min<std::uint64_t>(65536,1000000-total);std::vector<std::uint8_t> bytes(size,'a');check(session.update(split,bytes));total+=size;++updates;}
 digest(session,split,million);const auto stats=session.stats();check(stats.creates==4&&stats.finishes==4&&stats.discards==0&&stats.live==0&&stats.updated_bytes==2000003&&stats.updates==103+updates);
}
void atomicAndAliasing(){
 NativeValueSha256Session session;auto handle=create(session);const std::uint8_t prefix[]={'a'};check(session.update(handle,prefix));const auto before=session.stats();
 const std::vector<std::uint8_t> over(65537,'x');check(!session.update(handle,over));check(sameStats(before,session.stats()));
 const std::uint8_t suffix[]={'b','c'};check(session.update(handle,suffix));digest(session,handle,abc);
 auto other=create(session);std::vector<std::uint8_t> caller={'a','b','c'};check(session.update(other,caller));std::fill(caller.begin(),caller.end(),0);digest(session,other,abc);
 check(session.stats().updated_bytes==6&&session.stats().updates==3);
}
void ownershipAndClose(){
 NativeValueSha256Session first,other;auto one=create(first),two=create(other);const std::uint8_t input[]={'x'};
 const auto before=first.stats();check(!first.update(nullptr,input));check(unavailable(first.finish(nullptr)));check(!first.discard(nullptr));check(!first.update(two,input));check(unavailable(first.finish(two)));check(!first.discard(two));check(sameStats(before,first.stats()));
 digest(first,one,empty);const auto consumed=first.stats();check(unavailable(first.finish(one)));check(!first.update(one,input));check(!first.discard(one));check(sameStats(consumed,first.stats()));
 auto discarded=create(first);check(first.discard(discarded));const auto discardedStats=first.stats();check(!first.update(discarded,input));check(unavailable(first.finish(discarded)));check(!first.discard(discarded));check(sameStats(discardedStats,first.stats()));
 auto unfinished=create(first);check(first.update(unfinished,input));first.close();const auto closed=first.stats();check(closed.live==0&&closed.creates==3&&closed.finishes==1&&closed.discards==1&&closed.updated_bytes==1);
 first.close();check(sameStats(closed,first.stats()));check(std::holds_alternative<NativeValueSha256Error>(first.create()));check(!first.update(unfinished,input));check(unavailable(first.finish(unfinished)));check(!first.discard(unfinished));check(sameStats(closed,first.stats()));
 digest(other,two,empty);check(other.stats().creates==1&&other.stats().finishes==1&&other.stats().live==0);
 ValueSha256Capability retained;
 {NativeValueSha256Session ended;retained=create(ended);check(ended.update(retained,input));}
 NativeValueSha256Session later;auto current=create(later);check(!later.update(retained,input));check(unavailable(later.finish(retained)));check(!later.discard(retained));check(later.stats().updates==0&&later.stats().live==1);digest(later,current,empty);
}
static_assert(!std::is_default_constructible_v<NativeValueSha256Handle>);
static_assert(!std::is_copy_constructible_v<NativeValueSha256Session>);

}
int main(){try{firstValue();std::printf("native-value-sha256: first5B gate passed\n");knownVectors();atomicAndAliasing();ownershipAndClose();std::printf("native-value-sha256: %u streaming/vector/lifecycle checks passed\n",checks);return 0;}catch(...){std::fprintf(stderr,"native value hash conformance failure\n");return 1;}}
