#include "native-codec.h"
#include <cmath>
#include <cstring>
#include <charconv>
namespace healthmd_native_prototype {
namespace {
bool leap(std::int64_t y) noexcept { return y%4==0 && (y%100!=0 || y%400==0); }
void padded(std::string& out, std::int64_t value, unsigned width) {
  char b[32]; auto r=std::to_chars(b,b+sizeof b,value);
  const auto n=static_cast<unsigned>(r.ptr-b);
  if(n<width) out.append(width-n,'0');
  out.append(b,r.ptr);
}
}
// Gregorian 400-year cycle arithmetic, independently expressed as bounded
// year/month subtraction (at most 399+11 iterations). No locale/OS date APIs.
// Oracle: healthmd-protocol encoding::apple_reference_date, Chrono 0.4.45
// NaiveDate MIN_YEAR/MAX_YEAR and format::write_rfc3339 SecondsFormat::Secs.
std::optional<AppleDate> parseAppleDate(std::string_view number) noexcept {
 try {
  const auto parsed=rustF64(number);
  if(!parsed || !std::isfinite(*parsed)) return std::nullopt;
  const double seconds=*parsed;
  // All valid Chrono instants are strictly within these bounds. This precheck
  // also ensures C++ conversion never receives an out-of-range double.
  if(seconds < -10000000000000.0 || seconds > 10000000000000.0) return std::nullopt;
  const double whole=std::trunc(seconds);
  std::int64_t sec=static_cast<std::int64_t>(whole)+978307200;
  auto nanos=static_cast<std::int64_t>(std::round((seconds-whole)*1000000000.0));
  if(nanos<0) { --sec; nanos+=1000000000; }
  if(nanos>=1000000000) { ++sec; nanos-=1000000000; }
  std::int64_t days=sec/86400, rem=sec%86400;
  if(rem<0) { --days; rem+=86400; }
  auto z=days+719528; // Gregorian days from 0000-01-01 to Unix epoch.
  auto era=z/146097; auto doy=z%146097;
  if(doy<0) { --era; doy+=146097; }
  auto year=era*400;
  while(doy >= (leap(year)?366:365)) { doy-=leap(year)?366:365; ++year; }
  if(year < -262143 || year > 262142) return std::nullopt;
  constexpr int lengths[]={31,28,31,30,31,30,31,31,30,31,30,31};
  unsigned month=0;
  for(;month<11;++month) { const int length=lengths[month]+(month==1&&leap(year)?1:0); if(doy<length) break; doy-=length; }
  std::string text;
  if(year<0) { text+='-'; padded(text,-year,4); }
  else { if(year>9999) text+='+'; padded(text,year,4); }
  text+='-'; padded(text,month+1,2); text+='-'; padded(text,doy+1,2);
  text+='T'; padded(text,rem/3600,2); text+=':'; padded(text,(rem/60)%60,2); text+=':'; padded(text,rem%60,2); text+='Z';
  std::uint64_t bits; std::memcpy(&bits,&seconds,sizeof bits);
  return AppleDate{sec,static_cast<std::uint32_t>(nanos),bits,std::move(text)};
 } catch(...) { return std::nullopt; }
}
}
