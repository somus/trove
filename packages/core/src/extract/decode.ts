// Reading a text file whatever it was saved as. Most are UTF-8. The rest are what older editors, Windows and
// exports from other systems write: UTF-16, the 8-bit Western and Cyrillic code pages, and the East Asian ones.
// Read as UTF-8 those came out as replacement characters, and UTF-16 looked like a binary file and was not read.
// No library: the runtime decodes all of these, and the choice between them is made on what the text looks like.

const decode = (label: string, bytes: Uint8Array): string | null => {
  try {
    return new TextDecoder(label, { fatal: true }).decode(bytes)
  } catch {
    return null
  }
}

const share = (text: string, wanted: RegExp): number => {
  const high = text.match(/[^\x00-\x7F]/g)?.length ?? 0
  return high ? (text.match(wanted)?.length ?? 0) / high : 0
}

// The commonest characters of written Chinese, simplified and traditional: what tells GB from Big5, which both
// decode most byte pairs to some character.
const SIMPLIFIED = /[的一是不了人我在有他这中大来上国个到说们为子和你地出道也时年得就那要下以生会自着去之过家学对可她里后小么心多天而能好都然没日于起还发成事只作当想看文无开手十用主行方又如前所本见经头面公同三已老从动两长知民样现分将外但身些与高意进把法此实回二理美点月明其种声全工己话儿者向情部正名定女问力机给等几很业最间新什打便位因重被走电四第门相次东政海口使教西再平真听世气信北少关并内加化由却代军产入先山五太水万市眼体别处总才场师书比住员九笑性通目华报立马命张活难神数件安表原车白应路期叫死常提感金何更反合放做系计或司利受光王果亲界及今京务制解各任至清物台象记边共风战干接它许八特觉望直服毛林题建南度统色字请交爱让认算论百吃义科怎元社术结六功指思非流每青管夫连远资队带花快条院变联言权往展该领传近留红治决周保达办运武半候七必城父强步完革深区即求品士转量空甚众技轻程告江语英基派满式李息写呢识极令黄德收脸钱党倒未持取设始版双历越史商千片容研像找友孩站广改议形委早房音火际则首单据导影失拿网香似斯专石若兵弟谁校读志飞观争究包组造落视济喜离虽坏句调费却续预算愿协议图馆购买顶厨修]/g
const TRADITIONAL = /[這來國個說們為時會著過學對後麼沒於還發當無開見經頭現將與進實點聲種話兒問機給幾業間門東電聽氣關內軍產體別處總場師書員華報馬張難數車應期覺題統請愛讓認論義術結義連遠資隊帶條變聯權該領傳紅達辦運務輕語滿識極黃收臉錢黨設雙歷陸買專讀飛觀爭組視濟離雖壞調費續預願協議圖館購頂廚劃]/g

/**
 * The text of a file's bytes, or null when it is not text. In order: a byte-order mark; UTF-16 written without
 * one (every second byte zero); UTF-8; then the code page whose reading looks most like writing, and Western
 * European when none stands out.
 */
export function decodeText(bytes: Uint8Array): string | null {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return decode('utf-16le', bytes)
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return decode('utf-16be', bytes)
  const head = bytes.subarray(0, 8192)
  if (head.includes(0)) {
    // Text in a Latin script saved as UTF-16 has a zero in every pair, always on the same side. Anything else with
    // zeros in it is a binary file.
    let [even, odd] = [0, 0]
    for (let i = 0; i < head.length; i++) if (head[i] === 0) i % 2 ? odd++ : even++
    const pairs = head.length / 2
    if (odd > 0.3 * pairs && even < 0.02 * pairs) return decode('utf-16le', bytes)
    if (even > 0.3 * pairs && odd < 0.02 * pairs) return decode('utf-16be', bytes)
    return null
  }
  const utf8 = decode('utf-8', bytes)
  if (utf8 !== null) return utf8
  // One wrong byte in a long UTF-8 file (a cut download, a bad paste) does not make it another encoding.
  const loose = new TextDecoder().decode(bytes)
  const high = bytes.reduce((n, b) => n + (b >= 0x80 ? 1 : 0), 0)
  if ((loose.match(/�/g)?.length ?? 0) < 0.02 * high) return loose

  // A sample is enough to choose by, and keeps a large file from being decoded five times.
  const sample = bytes.subarray(0, 64 * 1024)
  const read = (label: string) => new TextDecoder(label).decode(sample)
  const kana = /[぀-ヿ]/g
  const japanese = /[　-ヿ一-鿿＀-￯]/g
  const candidates: Array<[label: string, score: number]> = [
    // Japanese is never without kana; Korean is nearly all Hangul.
    ...['shift_jis', 'euc-jp'].map((l): [string, number] => {
      const t = read(l)
      return [l, t.includes('�') || share(t, kana) < 0.2 ? 0 : share(t, japanese)]
    }),
    ['euc-kr', (() => { const t = read('euc-kr'); return t.includes('�') ? 0 : share(t, /[가-힯　-〿]/g) })()],
    ['gb18030', (() => { const t = read('gb18030'); return t.includes('�') ? 0 : share(t, SIMPLIFIED) + 0.3 })()],
    ['big5', (() => { const t = read('big5'); return t.includes('�') ? 0 : share(t, SIMPLIFIED) + share(t, TRADITIONAL) + 0.3 })()],
  ]
  // Those encodings write a character in two bytes, so their high bytes come in pairs; in Western text an accented
  // letter stands between plain ones.
  let paired = 0
  for (let i = 0; i < sample.length - 1; i++) if (sample[i]! >= 0x80 && sample[i + 1]! >= 0x80) paired++
  const best = candidates.sort((a, b) => b[1] - a[1])[0]!
  if (paired > 0.3 * high * (sample.length / bytes.length) && best[1] >= 0.75) return new TextDecoder(best[0]).decode(bytes)
  if (paired > 0.5 * high * (sample.length / bytes.length)) {
    // Runs of high bytes that are not East Asian: a Cyrillic code page. Russian is mostly lower case, and the two
    // code pages put their lower case in different halves.
    const lower = (label: string) => share(read(label), /[а-яё]/g)
    const cyrillic = lower('windows-1251') >= lower('koi8-r') ? 'windows-1251' : 'koi8-r'
    if (lower(cyrillic) > 0.6) return new TextDecoder(cyrillic).decode(bytes)
  }
  // More high bytes than writing in a Latin script has: not text this can read.
  if (high > 0.4 * bytes.length) return null
  return new TextDecoder('windows-1252').decode(bytes)
}
