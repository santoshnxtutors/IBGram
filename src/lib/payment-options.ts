// Shared by the payment form (client) and the payment API (server-side validation).

const POPULAR_CURRENCIES = ["INR", "USD", "EUR", "GBP", "AED", "AUD", "CAD", "SGD"];

// Non-INR currencies need international payments enabled on the Razorpay account.
export const CURRENCIES = [
  ...POPULAR_CURRENCIES,
  ..."AFN ALL DZD AOA ARS AMD AWG AZN BSD BHD BDT BBD BZD BMD BTN BOB BAM BWP BRL BND BGN BIF KHR CVE KYD XAF XPF CLP COP KMF CDF CRC CZK DKK DJF DOP XCD EGP ERN SZL ETB FKP FJD GMD GEL GHS GIP GTQ GNF GYD HTG HNL HKD HUF ISK IDR IQD JMD JPY JOD KZT KES KWD KGS LAK LBP LRD LYD MOP MKD MGA MWK MYR MVR MRU MUR MXN MDL MNT MAD MZN NAD NPR ILS TWD NZD NIO NGN NOK PGK PYG PEN PHP PLN QAR CNY OMR RON RUB RWF SHP WST SAR RSD SCR SLL SBD SOS ZAR KRW LKR SRD SEK CHF TJS TZS THB TOP TTD TND TRY TMT UGX UAH UYU UZS VUV VND XOF YER ZMW"
    .split(" ")
    .sort(),
];

export const ZERO_DECIMAL_CURRENCIES = new Set("BIF XAF XPF CLP DJF GNF ISK JPY KMF KRW PYG RWF UGX VUV VND XOF".split(" "));

const THREE_DECIMAL_CURRENCIES = new Set("BHD IQD JOD KWD LYD OMR TND".split(" "));

/** Razorpay takes the amount in the currency's smallest unit: 100 paise per rupee, 1000 fils per dinar, 1 yen per yen. */
export function minorUnitFactor(currency: string) {
  if (ZERO_DECIMAL_CURRENCIES.has(currency)) return 1;
  return THREE_DECIMAL_CURRENCIES.has(currency) ? 1000 : 100;
}

// ISO country code followed by its international dialling code, e.g. "IN91".
export const DIAL_CODES: Record<string, string> = Object.fromEntries(
  "AF93 AX358 AL355 DZ213 AS1684 AD376 AO244 AI1264 AG1268 AR54 AM374 AW297 AU61 AT43 AZ994 BS1242 BH973 BD880 BB1246 BY375 BE32 BZ501 BJ229 BM1441 BT975 BO591 BQ599 BA387 BW267 BR55 IO246 VG1284 BN673 BG359 BF226 BI257 KH855 CM237 CA1 CV238 KY1345 CF236 TD235 CL56 CN86 CX61 CC61 CO57 KM269 CG242 CD243 CK682 CR506 CI225 HR385 CU53 CW599 CY357 CZ420 DK45 DJ253 DM1767 DO1809 EC593 EG20 SV503 GQ240 ER291 EE372 SZ268 ET251 FK500 FO298 FJ679 FI358 FR33 GF594 PF689 GA241 GM220 GE995 DE49 GH233 GI350 GR30 GL299 GD1473 GP590 GU1671 GT502 GG44 GN224 GW245 GY592 HT509 HN504 HK852 HU36 IS354 IN91 ID62 IR98 IQ964 IE353 IM44 IL972 IT39 JM1876 JP81 JE44 JO962 KZ7 KE254 KI686 XK383 KW965 KG996 LA856 LV371 LB961 LS266 LR231 LY218 LI423 LT370 LU352 MO853 MG261 MW265 MY60 MV960 ML223 MT356 MH692 MQ596 MR222 MU230 YT262 MX52 FM691 MD373 MC377 MN976 ME382 MS1664 MA212 MZ258 MM95 NA264 NR674 NP977 NL31 NC687 NZ64 NI505 NE227 NG234 NU683 NF672 KP850 MK389 MP1670 NO47 OM968 PK92 PW680 PS970 PA507 PG675 PY595 PE51 PH63 PL48 PT351 PR1787 QA974 RE262 RO40 RU7 RW250 BL590 SH290 KN1869 LC1758 MF590 PM508 VC1784 WS685 SM378 ST239 SA966 SN221 RS381 SC248 SL232 SG65 SX1721 SK421 SI386 SB677 SO252 ZA27 KR82 SS211 ES34 LK94 SD249 SR597 SJ47 SE46 CH41 SY963 TW886 TJ992 TZ255 TH66 TL670 TG228 TK690 TO676 TT1868 TN216 TR90 TM993 TC1649 TV688 UG256 UA380 AE971 GB44 US1 VI1340 UY598 UZ998 VU678 VA39 VE58 VN84 WF681 EH212 YE967 ZM260 ZW263"
    .split(" ")
    .map((entry) => [entry.slice(0, 2), entry.slice(2)]),
);

export function formatMoney(amount: number, currency: string) {
  return new Intl.NumberFormat("en", { style: "currency", currency, currencyDisplay: "code" }).format(amount);
}

export function formatDateTime(date: Date) {
  return new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" }).format(date);
}

/**
 * UPI (GPay, PhonePe, Paytm, BHIM...), netbanking, wallets and EMI settle only in INR. An INR
 * order shows every method, whatever country the phone number is from: an NRI parent with a +971
 * number pays an INR fee with Indian UPI or netbanking, and hiding those (as keying on the phone
 * country did) left them a card or nothing. Any other currency shows cards and international
 * methods only. Shape: Razorpay Standard Checkout `config.display`.
 */
export function checkoutDisplayConfig(currency: string) {
  if (currency === "INR") return undefined;
  return {
    display: {
      hide: ["upi", "netbanking", "wallet", "paylater", "emi", "cardless_emi"].map((method) => ({ method })),
      preferences: { show_default_blocks: true },
    },
  };
}

/** "upi" -> "UPI", "wallet" -> "Wallet": Razorpay's method code as a human reads it. */
export function formatPaymentMethod(method: string | null | undefined) {
  return (
    method
      ?.replace(/_/g, " ")
      .replace(/\b\w/g, (c) => c.toUpperCase())
      .replace(/\bUpi\b/g, "UPI") ?? null
  );
}

const EUROZONE = "AT BE HR CY EE FI FR DE GR IE IT LV LT LU MT NL PT SK SI ES AD MC SM VA ME XK AX GF GP MQ YT RE BL MF PM".split(" ");

// Each country's own currency, where we can charge in it. Used only to pre-select the payment form.
const COUNTRY_CURRENCY: Record<string, string> = {
  ...Object.fromEntries(EUROZONE.map((code) => [code, "EUR"])),
  ...Object.fromEntries(
    "AF:AFN AL:ALL DZ:DZD AS:USD AO:AOA AI:XCD AG:XCD AR:ARS AM:AMD AW:AWG AU:AUD AZ:AZN BS:BSD BH:BHD BD:BDT BB:BBD BZ:BZD BJ:XOF BM:BMD BT:BTN BO:BOB BQ:USD BA:BAM BW:BWP BR:BRL IO:USD VG:USD BN:BND BG:BGN BF:XOF BI:BIF KH:KHR CM:XAF CA:CAD CV:CVE KY:KYD CF:XAF TD:XAF CL:CLP CN:CNY CX:AUD CC:AUD CO:COP KM:KMF CG:XAF CD:CDF CK:NZD CR:CRC CI:XOF CZ:CZK DK:DKK DJ:DJF DM:XCD DO:DOP EC:USD EG:EGP SV:USD GQ:XAF ER:ERN SZ:SZL ET:ETB FK:FKP FO:DKK FJ:FJD PF:XPF GA:XAF GM:GMD GE:GEL GH:GHS GI:GIP GL:DKK GD:XCD GU:USD GT:GTQ GG:GBP GN:GNF GW:XOF GY:GYD HT:HTG HN:HNL HK:HKD HU:HUF IS:ISK IN:INR ID:IDR IQ:IQD IM:GBP IL:ILS JM:JMD JP:JPY JE:GBP JO:JOD KZ:KZT KE:KES KI:AUD KW:KWD KG:KGS LA:LAK LB:LBP LR:LRD LY:LYD LI:CHF MO:MOP MG:MGA MW:MWK MY:MYR MV:MVR ML:XOF MH:USD MR:MRU MU:MUR MX:MXN FM:USD MD:MDL MN:MNT MS:XCD MA:MAD MZ:MZN NA:NAD NR:AUD NP:NPR NC:XPF NZ:NZD NI:NIO NE:XOF NG:NGN NU:NZD NF:AUD MK:MKD MP:USD NO:NOK OM:OMR PW:USD PS:ILS PA:USD PG:PGK PY:PYG PE:PEN PH:PHP PL:PLN PR:USD QA:QAR RO:RON RU:RUB RW:RWF SH:SHP KN:XCD LC:XCD VC:XCD WS:WST SA:SAR SN:XOF RS:RSD SC:SCR SL:SLL SG:SGD SB:SBD SO:SOS ZA:ZAR KR:KRW LK:LKR SR:SRD SJ:NOK SE:SEK CH:CHF TW:TWD TJ:TJS TZ:TZS TH:THB TL:USD TG:XOF TK:NZD TO:TOP TT:TTD TN:TND TR:TRY TM:TMT TC:USD TV:AUD UG:UGX UA:UAH AE:AED GB:GBP US:USD VI:USD UY:UYU UZ:UZS VU:VUV VN:VND WF:XPF EH:MAD YE:YER ZM:ZMW"
      .split(" ")
      .map((pair) => pair.split(":")),
  ),
};

/** The currency to pre-select for a country: its own when we can charge in it, otherwise USD. */
export function currencyForCountry(countryCode: string): string {
  const own = COUNTRY_CURRENCY[countryCode.toUpperCase()];
  return own && CURRENCIES.includes(own) ? own : "USD";
}
