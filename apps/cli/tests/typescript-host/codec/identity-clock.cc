/*
Source-adapted from Chrono0.4.45 format/parse.rs parse_rfc3339,
format/scan.rs nanosecond/timezone_offset, naive/date/mod.rs num_days_from_ce.
Selected MIT license (Chrono offers MIT OR Apache-2.0):
The MIT License (MIT)

Copyright (c) 2014, Kang Seonghoon.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
*/
#include "native-identity-clock.h"
namespace healthmd_native_prototype {
namespace {
bool digit(char c) noexcept {return c>='0'&&c<='9';}
int pair(std::string_view s,std::size_t at) noexcept {
 if(at+2>s.size()||!digit(s[at])||!digit(s[at+1]))return -1;
 return (s[at]-'0')*10+s[at+1]-'0';
}
// Chrono's num_days_from_ce arithmetic; ordinal replaces its packed Mdf table.
std::int64_t daysFromCE(int year,int ordinal) noexcept {
 --year;int days=0;
 if(year<0){const int excess=1+(-year)/400;year+=excess*400;days-=excess*146097;}
 const int centuries=year/100;
 return days+((year*1461)>>2)-centuries+(centuries>>2)+ordinal;
}
}
std::optional<NativeIdentityClock> parseNativeIdentityClock(std::string_view s) noexcept {
 // parse_rfc3339's first19 bytes are fixed-width ASCII fields. This is not
 // Chrono's separate relaxed format parser (signed/expanded years stay invalid).
 if(s.size()<19)return std::nullopt;
 const int a=pair(s,0),b=pair(s,2),month=pair(s,5),day=pair(s,8);
 if(a<0||b<0||s[4]!='-'||s[7]!='-'||month<1||month>12||day<1)return std::nullopt;
 const int year=a*100+b;
 const bool leap=year%4==0&&(year%100!=0||year%400==0);
 constexpr int lengths[]={31,28,31,30,31,30,31,31,30,31,30,31};
 if(day>lengths[month-1]+(month==2&&leap?1:0))return std::nullopt;
 if(s[10]!='T'&&s[10]!='t'&&s[10]!=' ')return std::nullopt;
 const int hour=pair(s,11),minute=pair(s,14),second=pair(s,17);
 if(s[13]!=':'||s[16]!=':'||hour<0||hour>23||minute<0||minute>59||second<0||second>60)return std::nullopt;
 const int foldedSecond=second==60?59:second;
 std::uint32_t nanos=second==60?1000000000U:0;
 std::size_t at=19;
 if(at<s.size()&&s[at]=='.'){
  ++at;const auto first=at;std::uint32_t fraction=0;unsigned used=0;
  while(at<s.size()&&digit(s[at])){
   if(used<9){fraction=fraction*10+static_cast<unsigned>(s[at]-'0');++used;}
   ++at;
  }
  if(at==first)return std::nullopt;
  while(used<9){fraction*=10;++used;}
  nanos+=fraction;
 }
 int offset=0;
 if(at<s.size()&&(s[at]=='Z'||s[at]=='z')){++at;}
 else {
  bool negative=false;
  if(at<s.size()&&s[at]=='+'){++at;}
  else if(at<s.size()&&s[at]=='-'){negative=true;++at;}
  else if(s.substr(at,3)=="\xe2\x88\x92"){negative=true;at+=3;}
  else return std::nullopt;
  const int hours=pair(s,at);at+=2;
  if(hours<0||at>=s.size()||s[at]!=':')return std::nullopt;
  ++at;const int minutes=pair(s,at);at+=2;
  if(minutes<0||minutes>59)return std::nullopt;
  offset=hours*3600+minutes*60;
  // scan accepts two digits for hours; FixedOffset::east_opt rejects >=24h.
  if(offset>=86400)return std::nullopt;
  if(negative)offset=-offset;
 }
 if(at!=s.size())return std::nullopt;
 int ordinal=day;for(int m=1;m<month;++m)ordinal+=lengths[m-1]+(m==2&&leap?1:0);
 const auto seconds=(daysFromCE(year,ordinal)-719163)*86400+hour*3600+minute*60+foldedSecond-offset;
 return NativeIdentityClock{seconds,nanos};
}
}
