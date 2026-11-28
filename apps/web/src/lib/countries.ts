/** Common ISO-3166-1 alpha-2 countries for the location form (worldwide). */
export const COUNTRIES: { code: string; name: string }[] = [
  { code: 'AF', name: 'Afghanistan' },
  { code: 'AL', name: 'Albania' },
  { code: 'DZ', name: 'Algeria' },
  { code: 'AR', name: 'Argentina' },
  { code: 'AU', name: 'Australia' },
  { code: 'AT', name: 'Austria' },
  { code: 'BH', name: 'Bahrain' },
  { code: 'BD', name: 'Bangladesh' },
  { code: 'BE', name: 'Belgium' },
  { code: 'BR', name: 'Brazil' },
  { code: 'BG', name: 'Bulgaria' },
  { code: 'CA', name: 'Canada' },
  { code: 'CL', name: 'Chile' },
  { code: 'CN', name: 'China' },
  { code: 'CO', name: 'Colombia' },
  { code: 'HR', name: 'Croatia' },
  { code: 'CY', name: 'Cyprus' },
  { code: 'CZ', name: 'Czechia' },
  { code: 'DK', name: 'Denmark' },
  { code: 'EG', name: 'Egypt' },
  { code: 'EE', name: 'Estonia' },
  { code: 'FI', name: 'Finland' },
  { code: 'FR', name: 'France' },
  { code: 'DE', name: 'Germany' },
  { code: 'GH', name: 'Ghana' },
  { code: 'GR', name: 'Greece' },
  { code: 'HK', name: 'Hong Kong' },
  { code: 'HU', name: 'Hungary' },
  { code: 'IS', name: 'Iceland' },
  { code: 'IN', name: 'India' },
  { code: 'ID', name: 'Indonesia' },
  { code: 'IE', name: 'Ireland' },
  { code: 'IL', name: 'Israel' },
  { code: 'IT', name: 'Italy' },
  { code: 'JP', name: 'Japan' },
  { code: 'JO', name: 'Jordan' },
  { code: 'KE', name: 'Kenya' },
  { code: 'KW', name: 'Kuwait' },
  { code: 'LV', name: 'Latvia' },
  { code: 'LB', name: 'Lebanon' },
  { code: 'LT', name: 'Lithuania' },
  { code: 'LU', name: 'Luxembourg' },
  { code: 'MY', name: 'Malaysia' },
  { code: 'MT', name: 'Malta' },
  { code: 'MX', name: 'Mexico' },
  { code: 'MA', name: 'Morocco' },
  { code: 'NP', name: 'Nepal' },
  { code: 'NL', name: 'Netherlands' },
  { code: 'NZ', name: 'New Zealand' },
  { code: 'NG', name: 'Nigeria' },
  { code: 'NO', name: 'Norway' },
  { code: 'OM', name: 'Oman' },
  { code: 'PK', name: 'Pakistan' },
  { code: 'PH', name: 'Philippines' },
  { code: 'PL', name: 'Poland' },
  { code: 'PT', name: 'Portugal' },
  { code: 'QA', name: 'Qatar' },
  { code: 'RO', name: 'Romania' },
  { code: 'RU', name: 'Russia' },
  { code: 'SA', name: 'Saudi Arabia' },
  { code: 'RS', name: 'Serbia' },
  { code: 'SG', name: 'Singapore' },
  { code: 'SK', name: 'Slovakia' },
  { code: 'SI', name: 'Slovenia' },
  { code: 'ZA', name: 'South Africa' },
  { code: 'KR', name: 'South Korea' },
  { code: 'ES', name: 'Spain' },
  { code: 'LK', name: 'Sri Lanka' },
  { code: 'SE', name: 'Sweden' },
  { code: 'CH', name: 'Switzerland' },
  { code: 'TW', name: 'Taiwan' },
  { code: 'TH', name: 'Thailand' },
  { code: 'TR', name: 'Türkiye' },
  { code: 'AE', name: 'United Arab Emirates' },
  { code: 'GB', name: 'United Kingdom' },
  { code: 'US', name: 'United States' },
  { code: 'VN', name: 'Vietnam' },
];

export function countryName(code: string | null | undefined): string {
  if (!code) return '—';
  return COUNTRIES.find(c => c.code === code.toUpperCase())?.name ?? code;
}

/** International dialling codes for the countries above (no plus sign). */
export const DIAL_CODES: Record<string, string> = {
  AF: '93', AL: '355', DZ: '213', AR: '54', AU: '61', AT: '43', BH: '973', BD: '880', BE: '32', BR: '55', BG: '359',
  CA: '1', CL: '56', CN: '86', CO: '57', HR: '385', CY: '357', CZ: '420', DK: '45', EG: '20', EE: '372', FI: '358',
  FR: '33', DE: '49', GH: '233', GR: '30', HK: '852', HU: '36', IS: '354', IN: '91', ID: '62', IE: '353', IL: '972',
  IT: '39', JP: '81', JO: '962', KE: '254', KW: '965', LV: '371', LB: '961', LT: '370', LU: '352', MY: '60', MT: '356',
  MX: '52', MA: '212', NP: '977', NL: '31', NZ: '64', NG: '234', NO: '47', OM: '968', PK: '92', PH: '63', PL: '48',
  PT: '351', QA: '974', RO: '40', RU: '7', SA: '966', RS: '381', SG: '65', SK: '421', SI: '386', ZA: '27', KR: '82',
  ES: '34', LK: '94', SE: '46', CH: '41', TW: '886', TH: '66', TR: '90', AE: '971', GB: '44', US: '1', VN: '84',
};

const E164 = /^\+[1-9]\d{6,14}$/;

/** What the trader typed, as an international number (+919876543210), or null if it can't be one.
 *  A number typed with its own + is taken as is; otherwise the country's code goes in front. */
export function toE164(typed: string, country: string): string | null {
  const raw = typed.trim();
  if (!raw) return null;
  const digits = raw.replace(/\D/g, '');
  const dial = DIAL_CODES[country.toUpperCase()];
  let full: string;
  if (raw.startsWith('+')) full = `+${digits}`;
  else if (raw.startsWith('00')) full = `+${digits.replace(/^00/, '')}`;
  else if (!dial) return null;
  else {
    const national = digits.replace(/^0+/, '');
    // Indian mobiles are ten digits starting 6 to 9; the commonest typo is a missing digit.
    if (dial === '91' && !/^[6-9]\d{9}$/.test(national)) return null;
    if (national.length < 6) return null;
    full = `+${dial}${national}`;
  }
  return E164.test(full) ? full : null;
}

/** The part of a stored number after the country's code, for showing it back in the field. */
export function nationalPart(phone: string | null | undefined, country: string): string {
  if (!phone) return '';
  const dial = DIAL_CODES[country.toUpperCase()];
  return dial && phone.startsWith(`+${dial}`) ? phone.slice(dial.length + 1) : phone;
}
