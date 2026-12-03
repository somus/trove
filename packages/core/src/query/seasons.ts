// What a season's name means where the device is: "last summer" is June to August in Berlin, December to February
// in Sydney and March to May in Pune. The place is read from the time zone.

/** A season as its first month and how many months it runs. */
type Months = readonly [first: number, count: number]

// The meteorological seasons, in whole months. North and south: the three-month seasons the UK Met Office and others
// count by (winter is 1 December to the end of February), half a year apart. South Asia: the four seasons of the
// India Meteorological Department. South-east Asia: the hot dry, rainy and cool seasons of the Thai and Philippine
// services, whose edges differ by a month or two between the countries.
const NORTH: Record<string, Months> = { spring: [3, 3], summer: [6, 3], autumn: [9, 3], winter: [12, 3] }
const SOUTH: Record<string, Months> = { autumn: [3, 3], winter: [6, 3], spring: [9, 3], summer: [12, 3] }
const SOUTH_ASIA: Record<string, Months> = { summer: [3, 3], monsoon: [6, 4], autumn: [10, 2], winter: [12, 3] }
const SOUTH_EAST_ASIA: Record<string, Months> = { summer: [3, 3], monsoon: [6, 5], winter: [11, 4] }

const ZONES_SOUTH_ASIA = ['Asia/Kolkata', 'Asia/Calcutta', 'Asia/Karachi', 'Asia/Dhaka', 'Asia/Dacca', 'Asia/Kathmandu', 'Asia/Katmandu', 'Asia/Colombo', 'Asia/Thimphu', 'Asia/Thimbu', 'Indian/Maldives']
const ZONES_SOUTH_EAST_ASIA = ['Asia/Bangkok', 'Asia/Ho_Chi_Minh', 'Asia/Saigon', 'Asia/Phnom_Penh', 'Asia/Vientiane', 'Asia/Yangon', 'Asia/Rangoon', 'Asia/Manila']
/** Zones south of the tropics, where the year's seasons are the other way round. Those nearer the equator count as north. */
const ZONES_SOUTH = [
  /^Australia\//, /^Antarctica\//, /^Pacific\/(Auckland|Chatham)$/, /^America\/Argentina\//,
  /^America\/(Buenos_Aires|Santiago|Punta_Arenas|Montevideo|Asuncion|Sao_Paulo)$/,
  /^Africa\/(Johannesburg|Maseru|Mbabane|Gaborone|Windhoek|Maputo|Harare)$/,
]

/** "fall" is autumn, and the rains are the monsoon. */
const NAMES: Record<string, string> = { fall: 'autumn', 'rainy season': 'monsoon', rains: 'monsoon' }
export const SEASON_WORDS = ['spring', 'summer', 'autumn', 'fall', 'winter', 'monsoon', 'rainy season', 'rains']

/**
 * The months of a season in a time zone, with the name it goes by; null where there is no such season (a monsoon in
 * Europe, a spring in Bangkok), which leaves the word a word.
 */
export function seasonIn(word: string, timeZone: string): { name: string; first: number; count: number } | null {
  const lower = word.toLowerCase().replace(/\s+/g, ' ')
  const name = NAMES[lower] ?? lower
  const seasons = ZONES_SOUTH_ASIA.includes(timeZone) ? SOUTH_ASIA : ZONES_SOUTH_EAST_ASIA.includes(timeZone) ? SOUTH_EAST_ASIA : ZONES_SOUTH.some((z) => z.test(timeZone)) ? SOUTH : NORTH
  const months = seasons[name]
  return months ? { name, first: months[0], count: months[1] } : null
}
