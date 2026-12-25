// Pazaryeri satıcı araştırması: kanallar, durumlar, satış hunisi, puanlama, fırsat notu ve WhatsApp mesaj kuralları.
// Buradaki her şey saf fonksiyondur (veritabanı/arayüz yok) ve tek ilkeye dayanır:
// doğrulanmamış bilgi hiçbir yerde doğrulanmış gibi puanlanmaz, yazılmaz veya müşteriye söylenmez.

import { cleanBusinessName, companyNameKey, domainOf, fold, isOfficialWebsite } from './text'

// ---------------- Kanallar ----------------
export type ChannelKey = 'trendyol' | 'amazon' | 'hepsiburada' | 'n11' | 'pazarama' | 'ciceksepeti' | 'own_site'

export interface ChannelDef {
  key: ChannelKey
  label: string
  /** Mesaj metninde kullanılan "…'de / …'da" hâli */
  locative: string
  /** Kaynak bağlantısının ait olması gereken alan adı (kendi sitesinde yok) */
  domain: string | null
  /** Doğrulanmış boşlukta puana katkısı */
  weight: number
  search: (q: string) => string
}

const google = (q: string) => `https://www.google.com/search?q=${encodeURIComponent(q)}`

export const SELLER_CHANNELS: ChannelDef[] = [
  { key: 'trendyol', label: 'Trendyol', locative: "Trendyol'da", domain: 'trendyol.com', weight: 0, search: (q) => `https://www.trendyol.com/sr?q=${encodeURIComponent(q)}` },
  { key: 'amazon', label: 'Amazon Türkiye', locative: "Amazon Türkiye'de", domain: 'amazon.com.tr', weight: 10, search: (q) => `https://www.amazon.com.tr/s?k=${encodeURIComponent(q)}` },
  { key: 'hepsiburada', label: 'Hepsiburada', locative: "Hepsiburada'da", domain: 'hepsiburada.com', weight: 10, search: (q) => `https://www.hepsiburada.com/ara?q=${encodeURIComponent(q)}` },
  { key: 'n11', label: 'n11', locative: "n11'de", domain: 'n11.com', weight: 5, search: (q) => `https://www.n11.com/arama?q=${encodeURIComponent(q)}` },
  { key: 'pazarama', label: 'Pazarama', locative: "Pazarama'da", domain: 'pazarama.com', weight: 5, search: (q) => `https://www.pazarama.com/arama?q=${encodeURIComponent(q)}` },
  { key: 'ciceksepeti', label: 'ÇiçekSepeti', locative: "ÇiçekSepeti'nde", domain: 'ciceksepeti.com', weight: 5, search: (q) => `https://www.ciceksepeti.com/arama?query=${encodeURIComponent(q)}` },
  { key: 'own_site', label: 'Kendi sitesi', locative: 'kendi e-ticaret sitesinde', domain: null, weight: 5, search: (q) => google(`${q} resmi online mağaza`) }
]
export const CHANNEL_KEYS = SELLER_CHANNELS.map((c) => c.key) as [ChannelKey, ...ChannelKey[]]
export const channelDef = (k: string) => SELLER_CHANNELS.find((c) => c.key === k)!
/** Pazaryerinin kendi araması sonuç vermezse: yalnızca o sitede Google araması */
export const googleSiteSearch = (k: ChannelKey, q: string) => google(channelDef(k).domain ? `site:${channelDef(k).domain} "${q}"` : `"${q}" iletişim`)

const onDomain = (url: string, domain: string) => {
  const d = domainOf(url)
  return d === domain || d.endsWith(`.${domain}`)
}

/** Trendyol mağaza sayfası adresinden mağaza kimliği, sade adres ve ad. Ürün/kategori sayfaları mağaza sayılmaz (null). */
export function trendyolStore(url: string, title: string): { storeId: string; name: string; url: string } | null {
  if (!onDomain(url, 'trendyol.com')) return null
  const m = /\/magaza\/(?:profil\/)?([^/?#]+?)-m-(\d+)(?:[/?#]|$)/i.exec(url)
  if (!m) return null
  const [, slug, storeId] = m
  const t = cleanBusinessName(title.replace(/\s*[-|–]\s*Trendyol.*$/i, '').replace(/\s+(Ürünleri|Mağazası)?,?\s*(İndirimleri|Kampanyaları|Modelleri|Fiyatları)\b.*$/i, ''))
  // Başlık mağazayı anlatmıyorsa (reklam sloganı vb.) adresteki ad kullanılır
  const word = fold(slug).split('-').find((w) => w.length > 2)
  const ok = t.length >= 2 && t.length <= 80 && (!word || fold(t).replace(/[^a-z0-9]/g, '').includes(word))
  const name = ok ? t : slug.split('-').map((w) => w.charAt(0).toLocaleUpperCase('tr-TR') + w.slice(1)).join(' ')
  return { storeId, name, url: `https://www.trendyol.com/magaza/${slug}-m-${storeId}` }
}

/** Kategoriye göre Trendyol mağazaları için Google araması (kullanıcının tarayıcısında açılır, uygulama sayfayı okumaz) */
export const googleStoreSearch = (q: string) => google(`site:trendyol.com/magaza ${q}`)

/**
 * Kullanıcının kopyalayıp yapıştırdığı arama sayfasından mağazaları ayıklar. Doğrudan bağlantıları, Google yönlendirmesi
 * (…/url?q=…) içindeki kodlanmış adresleri ve düz metindeki adresleri tanır; geri kalan her şey yok sayılır.
 */
export function pastedStores(links: { href: string; title: string }[], text: string): { storeId: string; name: string; url: string }[] {
  const out = new Map<string, { storeId: string; name: string; url: string }>()
  const scan = (raw: string, title: string) => {
    for (const s of [raw, raw.replace(/%([0-7][0-9A-F])/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))])
      for (const m of s.match(/https?:\/\/(?:[a-z]+\.)?trendyol\.com\/[^\s"'<>&?#,;)\]]*/gi) ?? []) {
        const st = trendyolStore(m, title)
        // Aynı mağaza için başlıktan gelen ad, adresten türetilene tercih edilir
        if (st && (!out.has(st.storeId) || (title && out.get(st.storeId)!.name === trendyolStore(m, '')!.name))) out.set(st.storeId, st)
      }
  }
  for (const l of links) scan(l.href, l.title)
  scan(text, '')
  return [...out.values()]
}

/** Arama sonucu gerçekten bu kanala ait mi ve satıcının adını taşıyor mu? */
export function matchChannelHit(channel: ChannelKey, brand: string, url: string, title: string): boolean {
  const { domain } = channelDef(channel)
  if (!/^https?:\/\//i.test(url) || (domain ? !onDomain(url, domain) : !isOfficialWebsite(url))) return false
  let path = url
  try {
    path = decodeURIComponent(url)
  } catch { /* bozuk kodlama: ham adres kullanılır */ }
  // Kendi sitesinde ad alan adında geçmeli; haber/rehber sayfaları satıcının sitesi değildir
  const text = fold(domain ? `${title} ${path}` : domainOf(url)).replace(/[^a-z0-9]/g, '')
  const words = companyNameKey(brand).split(' ').filter((w) => w.length > 1)
  return words.length > 0 && (domain ? words.every((w) => text.includes(w)) : text.includes(words[0]))
}

export type ChannelStatus = 'var' | 'bulunamadi' | 'dogrulanmadi' | 'arastirilacak'
export const CHANNEL_STATUSES: { key: ChannelStatus; label: string; tone: string; hint: string }[] = [
  { key: 'var', label: 'Var', tone: 'success', hint: 'Satıcının bu kanalda mağazası veya satışı görüldü.' },
  { key: 'bulunamadi', label: 'Bulunamadı', tone: 'warning', hint: 'Arandı, rastlanmadı. Kesin olarak yok anlamına gelmez.' },
  { key: 'dogrulanmadi', label: 'Doğrulanmadı', tone: 'info', hint: 'Bir bilgi var ama kanıtlanmadı.' },
  { key: 'arastirilacak', label: 'Araştırılacak', tone: 'neutral', hint: 'Henüz bakılmadı.' }
]
export type Certainty = 'verified' | 'estimate'

/** Bu süreden eski kontroller "eski" sayılır (gün) */
export const STALE_DAYS = 90

export interface ChannelRecord {
  channel: ChannelKey
  status: ChannelStatus
  certainty: Certainty
  source_url: string | null
  checked_at: string | null
  evidence: string | null
}

const day = (s: string) => Date.parse(`${s.slice(0, 10)}T00:00:00Z`)
export const daysBetween = (from: string, to: string) => Math.round((day(to) - day(from)) / 86_400_000)
/** Yerel takvim günü (UTC değil; gece yarısı kayması olmaz) */
export const localDay = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
export const trDate = (s: string) => s.slice(0, 10).split('-').reverse().join('.')

export type DataState = 'verified' | 'stale' | 'estimate' | 'unknown'
export const DATA_STATES: Record<DataState, { label: string; tone: string }> = {
  verified: { label: 'Doğrulandı', tone: 'success' },
  stale: { label: 'Eski – yeniden kontrol', tone: 'warning' },
  estimate: { label: 'Tahmin / doğrulanmadı', tone: 'info' },
  unknown: { label: 'Araştırılmadı', tone: 'neutral' }
}

/** Kaydın güvenilirliği: yalnızca kontrol tarihi olan "doğrulandı" kayıtları doğrulanmış sayılır. */
export function dataState(c: ChannelRecord | undefined | null, today: string): DataState {
  if (!c || c.status === 'arastirilacak') return 'unknown'
  if (c.status === 'dogrulanmadi' || c.certainty !== 'verified' || !c.checked_at) return 'estimate'
  return daysBetween(c.checked_at, today) > STALE_DAYS ? 'stale' : 'verified'
}

const isHttp = (u: string) => {
  try {
    return /^https?:$/.test(new URL(u).protocol)
  } catch {
    return false
  }
}

/** Kanal kaydı kaydedilmeden önce doğrulanır; hata listesi boşsa kaydedilebilir. */
export function validateChannel(c: ChannelRecord, today: string): string[] {
  const e: string[] = []
  const def = channelDef(c.channel)
  if (c.source_url && !isHttp(c.source_url)) e.push('Kaynak bağlantısı http:// veya https:// ile başlayan geçerli bir adres olmalı.')
  if (c.checked_at && (!/^\d{4}-\d{2}-\d{2}/.test(c.checked_at) || isNaN(day(c.checked_at)))) e.push('Kontrol tarihi geçerli değil.')
  else if (c.checked_at && daysBetween(c.checked_at, today) < 0) e.push('Kontrol tarihi gelecekte olamaz.')
  if (c.certainty === 'verified') {
    if (c.status === 'arastirilacak' || c.status === 'dogrulanmadi') e.push(`"${CHANNEL_STATUSES.find((s) => s.key === c.status)!.label}" durumu doğrulanmış olarak işaretlenemez.`)
    if (!c.checked_at) e.push('Doğrulanmış bilgi için kontrol tarihi gerekli.')
    if (c.status === 'var') {
      if (!c.source_url) e.push('"Var" bilgisini doğrulamak için mağaza veya ürün bağlantısı gerekli.')
      else if (def.domain && isHttp(c.source_url)) {
        const d = domainOf(c.source_url)
        if (d !== def.domain && !d.endsWith(`.${def.domain}`)) e.push(`Bağlantı ${def.label} adresi değil (${def.domain} bekleniyor). Emin değilseniz "Tahmin" olarak kaydedin.`)
      }
    }
    if (c.status === 'bulunamadi' && !c.source_url && !c.evidence?.trim()) e.push('"Bulunamadı" bilgisini doğrulamak için arama bağlantısı veya nasıl arandığını anlatan kısa bir not gerekli.')
  }
  return e
}

// ---------------- Satış hunisi ----------------
export const SELLER_STAGES = [
  { key: 'to_research', label: 'Araştırılacak', color: 'neutral' },
  { key: 'ready', label: 'İletişime hazır', color: 'info' },
  { key: 'contacted', label: 'İletişim kuruldu', color: 'brand' },
  { key: 'replied', label: 'Dönüş yaptı', color: 'success' },
  { key: 'meeting', label: 'Görüşme planlandı', color: 'success' },
  { key: 'offer_sent', label: 'Teklif gönderildi', color: 'info' },
  { key: 'won', label: 'Müşteri oldu', color: 'success' },
  { key: 'unsuitable', label: 'Uygun değil', color: 'danger' }
] as const
export type SellerStage = (typeof SELLER_STAGES)[number]['key']
export const SELLER_STAGE_KEYS = SELLER_STAGES.map((s) => s.key) as [SellerStage, ...SellerStage[]]
export const stageIndex = (k: string) => SELLER_STAGES.findIndex((s) => s.key === k)
export const stageLabel = (k: string) => SELLER_STAGES.find((s) => s.key === k)?.label ?? k

export const REPLY_STATUSES = [
  { key: 'none', label: 'Henüz yazılmadı', tone: 'neutral' },
  { key: 'waiting', label: 'Yanıt bekleniyor', tone: 'warning' },
  { key: 'positive', label: 'Olumlu yanıt', tone: 'success' },
  { key: 'neutral', label: 'Yanıt verdi', tone: 'info' },
  { key: 'negative', label: 'İlgilenmiyor', tone: 'danger' }
] as const
export type ReplyStatus = (typeof REPLY_STATUSES)[number]['key']
export const REPLY_KEYS = REPLY_STATUSES.map((s) => s.key) as [ReplyStatus, ...ReplyStatus[]]

// ---------------- Puan ----------------
export interface PotentialInput {
  channels: ChannelRecord[]
  categories: string | null
  needs: string | null
  hasPhone: boolean
  hasEmail: boolean
  stage: string
  suppressed: boolean
}
export interface Potential {
  score: number
  /** Doğrulanmamış bilgiler kesinleşirse gelebilecek ek puan (puana dahil DEĞİL) */
  possible: number
  level: 'high' | 'mid' | 'low' | 'research' | 'out'
  verifiedCount: number
  reasons: { label: string; points: number; max: number; note: string }[]
}
export const LEVELS: Record<Potential['level'], { label: string; tone: string }> = {
  high: { label: 'Yüksek potansiyel', tone: 'brand' },
  mid: { label: 'Orta potansiyel', tone: 'info' },
  low: { label: 'Düşük potansiyel', tone: 'neutral' },
  research: { label: 'Önce araştırma gerekli', tone: 'warning' },
  out: { label: 'Kapsam dışı', tone: 'neutral' }
}
/** Seviye verebilmek için doğrulanmış olması gereken en az kanal sayısı (Trendyol dahil) */
export const MIN_VERIFIED = 3

/**
 * Danışmanlık potansiyeli (0–100). Yalnızca doğrulanmış bilgi puan getirir; eski doğrulama yarım sayılır;
 * tahminler ve bakılmamış kanallar 0 puandır ve "kesinleşirse" değeri ayrıca gösterilir.
 */
export function sellerPotential(i: PotentialInput, today: string): Potential {
  const by = new Map(i.channels.map((c) => [c.channel, c]))
  const reasons: Potential['reasons'] = []
  let possible = 0

  const ty = by.get('trendyol')
  const tyState = dataState(ty, today)
  let tyPts = 0
  let tyNote = 'Trendyol varlığı henüz doğrulanmadı; puan verilmedi.'
  if (ty?.status === 'var' && tyState === 'verified') (tyPts = 20), (tyNote = `Trendyol mağazası doğrulandı (${trDate(ty.checked_at!)}).`)
  else if (ty?.status === 'var' && tyState === 'stale') (tyPts = 10), (tyNote = `Trendyol kontrolü eski (${trDate(ty.checked_at!)}); yarım puan.`)
  else if (ty?.status === 'bulunamadi' && tyState !== 'estimate') tyNote = "Trendyol'da bulunamadı; bu çalışmanın hedefi dışında olabilir."
  if (!(ty?.status === 'bulunamadi' && tyState !== 'estimate')) possible += 20 - tyPts
  reasons.push({ label: "Trendyol'da satış yapıyor", points: tyPts, max: 20, note: tyNote })

  let gap = 0
  const found: string[] = []
  const open: string[] = []
  const others: string[] = []
  for (const d of SELLER_CHANNELS) {
    if (!d.weight) continue
    const c = by.get(d.key)
    const st = dataState(c, today)
    if (st === 'verified' || st === 'stale') {
      const f = st === 'verified' ? 1 : 0.5
      if (c!.status === 'bulunamadi') {
        gap += d.weight * f
        possible += d.weight * (1 - f)
        found.push(st === 'stale' ? `${d.label} (eski kontrol, yarım)` : d.label)
      } else others.push(d.label)
    } else {
      possible += d.weight
      open.push(d.label)
    }
  }
  reasons.push({
    label: 'Kullanmadığı kanallar (büyüme alanı)', points: Math.round(gap), max: 40,
    note: `${found.length ? `Kontrol edildi, bulunamadı: ${found.join(', ')}.` : 'Doğrulanmış bir kanal boşluğu yok.'}${open.length ? ` Bilinmiyor, puana katılmadı: ${open.join(', ')}.` : ''}`
  })

  reasons.push({ label: 'Çok kanallı satış deneyimi', points: others.length ? 10 : 0, max: 10, note: others.length ? `Doğrulanmış diğer kanallar: ${others.join(', ')}.` : 'Trendyol dışında doğrulanmış kanal yok.' })

  const cPts = (i.hasPhone ? 8 : 0) + (i.hasEmail ? 7 : 0)
  reasons.push({ label: 'Ulaşılabilirlik', points: cPts, max: 15, note: `${i.hasPhone ? 'telefon var' : 'telefon yok'}, ${i.hasEmail ? 'e-posta var' : 'e-posta yok'}` })

  const cat = !!i.categories?.trim()
  const need = !!i.needs?.trim()
  reasons.push({ label: 'Bilinen ihtiyaç ve kategori', points: (cat ? 5 : 0) + (need ? 10 : 0), max: 15, note: `${cat ? 'kategori girildi' : 'kategori bilinmiyor'}, ${need ? 'ihtiyaç kaydedildi' : 'ihtiyaç henüz konuşulmadı'}` })

  const score = Math.min(100, reasons.reduce((s, r) => s + r.points, 0))
  const verifiedCount = SELLER_CHANNELS.filter((d) => dataState(by.get(d.key), today) === 'verified').length
  let level: Potential['level']
  if (i.suppressed || i.stage === 'unsuitable' || i.stage === 'won' || (ty?.status === 'bulunamadi' && tyState === 'verified')) level = 'out'
  else if (tyPts === 0 || verifiedCount < MIN_VERIFIED) level = 'research'
  else level = score >= 60 ? 'high' : score >= 40 ? 'mid' : 'low'
  return { score, possible: Math.min(100 - score, Math.round(possible)), level, verifiedCount, reasons }
}

// ---------------- Fırsat ----------------
export interface Gap {
  channel: ChannelKey
  label: string
  state: DataState
  /** checked: arandı, bulunamadı · unconfirmed: bilgi var ama kanıt yok · unchecked: bakılmadı */
  kind: 'checked' | 'unconfirmed' | 'unchecked'
  note: string
}

/** Trendyol dışındaki, varlığı doğrulanamayan kanallar ve her biri için fırsat notu. */
export function channelGaps(channels: ChannelRecord[], today: string): Gap[] {
  const by = new Map(channels.map((c) => [c.channel, c]))
  const out: Gap[] = []
  for (const d of SELLER_CHANNELS) {
    if (d.key === 'trendyol') continue
    const c = by.get(d.key)
    const state = dataState(c, today)
    const work = d.key === 'own_site' ? 'e-ticaret sitesi ihtiyacı görüşülmeli' : 'ürün ve kategori araştırması gerekiyor'
    if (c?.status === 'var' && (state === 'verified' || state === 'stale')) continue
    if (c?.status === 'bulunamadi' && (state === 'verified' || state === 'stale'))
      out.push({ channel: d.key, label: d.label, state, kind: 'checked', note: `${d.label}: ${trDate(c.checked_at!)} kontrolünde bulunamadı${state === 'stale' ? ' (bilgi eski, yeniden kontrol edin)' : ''}; ${work}.` })
    else if (state === 'estimate')
      out.push({ channel: d.key, label: d.label, state, kind: 'unconfirmed', note: c?.status === 'var' ? `${d.label}: var olabilir (tahmin); önce doğrulayın.` : `${d.label} varlığı doğrulanamadı; ${work}.` })
    else out.push({ channel: d.key, label: d.label, state, kind: 'unchecked', note: `${d.label}: henüz bakılmadı.` })
  }
  return out
}

export function isOpportunity(channels: ChannelRecord[], stage: string, suppressed: boolean, today: string): boolean {
  if (suppressed || stage === 'won' || stage === 'unsuitable') return false
  if (channels.find((c) => c.channel === 'trendyol')?.status !== 'var') return false
  return channelGaps(channels, today).some((g) => g.kind !== 'unchecked')
}

export function opportunityNote(channels: ChannelRecord[], today: string): string {
  const gaps = channelGaps(channels, today)
  const known = gaps.filter((g) => g.kind !== 'unchecked').map((g) => g.note)
  const un = gaps.filter((g) => g.kind === 'unchecked').map((g) => g.label)
  if (un.length) known.push(`Henüz bakılmadı: ${un.join(', ')}.`)
  return known.join('\n') || 'Bütün kanallarda varlığı doğrulandı; yeni kanal yerine mevcut mağazaların iyileştirilmesi konuşulabilir.'
}

// ---------------- Hizmet önerisi ----------------
export const CONSULTING_SERVICES: { key: string; name: string; description: string; unit: string }[] = [
  { key: 'mp_audit', name: 'Pazaryeri varlık analizi', description: 'Satış kanallarının, rakiplerin ve ürün/kategori uygunluğunun incelenmesi; büyüme önerileri raporu.', unit: 'proje' },
  { key: 'mp_amazon', name: 'Amazon Türkiye satış danışmanlığı', description: 'Hesap açılışına hazırlık, ürün sayfaları, kategori ve lojistik modeli için danışmanlık.', unit: 'proje' },
  { key: 'mp_expansion', name: 'Yeni pazaryerine açılma danışmanlığı', description: 'Hepsiburada, n11, Pazarama ve ÇiçekSepeti gibi kanallarda mağaza kurulumu ve ürün aktarımı.', unit: 'kanal' },
  { key: 'mp_listing', name: 'Ürün sayfası iyileştirme', description: 'Başlık, açıklama, görsel ve kategori bilgilerinin pazaryeri kurallarına göre düzenlenmesi.', unit: 'proje' },
  { key: 'mp_management', name: 'Pazaryeri mağaza yönetimi', description: 'Aylık ürün, kampanya, fiyat ve performans takibi.', unit: 'ay' }
]

/** Kanal boşluklarına göre hizmet önerisi; her önerinin dayanağı yazılır. */
export function suggestServices(channels: ChannelRecord[], today: string): { key: string; reason: string }[] {
  const gaps = channelGaps(channels, today)
  const checked = gaps.filter((g) => g.kind === 'checked')
  const open = gaps.filter((g) => g.kind !== 'checked')
  const out: { key: string; reason: string }[] = []
  if (open.length) out.push({ key: 'mp_audit', reason: `Netleşmemiş kanallar: ${open.map((g) => g.label).join(', ')}` })
  if (checked.some((g) => g.channel === 'amazon')) out.push({ key: 'mp_amazon', reason: 'Amazon Türkiye kontrolünde bulunamadı' })
  const mp = checked.filter((g) => !['amazon', 'own_site'].includes(g.channel))
  if (mp.length) out.push({ key: 'mp_expansion', reason: `Kontrolde bulunamadı: ${mp.map((g) => g.label).join(', ')}` })
  if (checked.some((g) => g.channel === 'own_site')) out.push({ key: 'ecommerce', reason: 'Kendi e-ticaret sitesi bulunamadı' })
  if (!checked.length && !open.length) out.push({ key: 'mp_listing', reason: 'Bütün kanallarda var; mevcut ürün sayfaları iyileştirilebilir' }, { key: 'mp_management', reason: 'Çok kanallı satış yapıyor' })
  return out
}

// ---------------- WhatsApp mesajı ----------------
export type MessagePurpose = 'first' | 'followup'
export const PURPOSES: { key: MessagePurpose; label: string }[] = [
  { key: 'first', label: 'İlk temas' },
  { key: 'followup', label: 'Takip' }
]
/** Yanıt gelmeyen satıcıya en fazla bu kadar takip mesajı ve aralarında en az bu kadar gün */
export const MAX_FOLLOWUPS = 2
export const FOLLOWUP_GAP_DAYS = 7
export const OPT_OUT_LINE = 'İstemezseniz yazmanız yeterli, bir daha mesaj göndermeyiz.'

const joinTr = (a: string[]) => (a.length < 2 ? (a[0] ?? '') : `${a.slice(0, -1).join(', ')} ve ${a[a.length - 1]}`)

/** Mesajda kullanılabilecek, güncel ve doğrulanmış bilgiler. Tahmin ve eski kayıtlar buraya girmez. */
export function verifiedFacts(channels: ChannelRecord[], today: string) {
  const ok = channels.filter((c) => dataState(c, today) === 'verified')
  return {
    trendyol: ok.some((c) => c.channel === 'trendyol' && c.status === 'var'),
    missing: SELLER_CHANNELS.filter((d) => d.key !== 'trendyol' && ok.some((c) => c.channel === d.key && c.status === 'bulunamadi'))
  }
}

export function sellerMessage(p: { purpose: MessagePurpose; company: string; brand: string; channels: ChannelRecord[]; today: string }): string {
  const f = verifiedFacts(p.channels, p.today)
  if (p.purpose === 'followup')
    return `Merhaba, ${p.brand} ekibinden tekrar yazıyorum. ${p.company} için satış kanalları konusunda kısa bir görüşme önermiştim. Uygunsanız size en rahat gün ve saati paylaşabilir misiniz?\n\n${OPT_OUT_LINE}`
  const intro = f.trendyol ? `${p.company} mağazanızı Trendyol'da inceledik.` : `${p.company} markasını inceliyoruz.`
  const miss = f.missing.filter((d) => d.key !== 'own_site').slice(0, 2)
  const gap = miss.length ? ` ${joinTr(miss.map((d) => d.locative))} mağazanıza rastlamadık; gözümüzden kaçmış olabilir.` : ''
  return `Merhaba, ben ${p.brand} ekibinden yazıyorum. ${intro}${gap}\n\nPazaryerlerinde satış yapan markalara yeni satış kanalları konusunda danışmanlık veriyoruz. İlginizi çekerse 10 dakikalık kısa bir görüşme yapabiliriz.\n\n${OPT_OUT_LINE}`
}

/** Metinde adı geçen ama güncel doğrulaması olmayan kanallar (kullanıcı metni değiştirdiğinde uyarmak için). */
export function unverifiedMentions(body: string, channels: ChannelRecord[], today: string): string[] {
  const by = new Map(channels.map((c) => [c.channel, c]))
  const text = body.toLocaleLowerCase('tr-TR')
  const names: Partial<Record<ChannelKey, RegExp>> = { trendyol: /trendyol/, amazon: /amazon/, hepsiburada: /hepsiburada/, n11: /\bn11/, pazarama: /pazarama/, ciceksepeti: /çiçek\s?sepeti/ }
  return SELLER_CHANNELS.filter((d) => names[d.key]?.test(text) && dataState(by.get(d.key), today) !== 'verified').map((d) => d.label)
}

export interface GateInput {
  purpose: MessagePurpose
  suppressed: boolean
  permission: string | null // unknown | b2b_legitimate_interest | opt_in | opted_out
  contactKind: 'corporate' | 'personal' | string
  hasRecipient: boolean
  isMobile: boolean
  stage: string
  replyStatus: string
  /** Gönderilmiş WhatsApp mesajı sayısı (ilk + takip) */
  sentCount: number
  lastContactAt: string | null
  today: string
}

/** Bu satıcıya şimdi yazılabilir mi? reasons doluysa WhatsApp açılmaz. */
export function contactGate(i: GateInput): { ok: boolean; reasons: string[]; warnings: string[]; nextDate: string | null } {
  const reasons: string[] = []
  const warnings: string[] = []
  let nextDate: string | null = null
  if (i.suppressed || i.permission === 'opted_out') reasons.push('Bu satıcı "bir daha iletişim kurma" listesinde.')
  if (!i.hasRecipient) reasons.push('Kayıtlı bir telefon numarası yok.')
  else if (!i.isMobile) warnings.push('Numara sabit hat gibi görünüyor; WhatsApp hesabı olmayabilir.')
  if (!i.permission || i.permission === 'unknown') reasons.push('Önce "İzin ve kişisel veri" bölümünde iletişim izninin durumunu ve dayanağını kaydedin.')
  if (i.contactKind === 'personal' && i.permission !== 'opt_in' && i.permission !== 'opted_out') reasons.push('Numara kişisel olarak işaretli; açık izin kaydı olmadan yazılamaz.')
  if (i.stage === 'unsuitable') reasons.push('Kayıt "Uygun değil" aşamasında.')
  if (i.replyStatus === 'negative') reasons.push('Satıcı ilgilenmediğini belirtti.')
  if (i.purpose === 'first' && i.sentCount > 0) reasons.push('Bu satıcıya daha önce yazıldı; ilk temas mesajı tekrar gönderilmez.')
  if (i.purpose === 'followup') {
    if (i.sentCount === 0) reasons.push('Henüz ilk temas mesajı gönderilmedi.')
    else if (i.replyStatus === 'waiting' || i.replyStatus === 'none') {
      if (i.sentCount - 1 >= MAX_FOLLOWUPS) reasons.push(`Yanıt gelmedi ve ${MAX_FOLLOWUPS} takip mesajı gönderildi. Yanıt gelmeden yeni mesaj yazılmaz.`)
      else if (i.lastContactAt) {
        const passed = daysBetween(localDay(new Date(i.lastContactAt)), i.today)
        if (passed < FOLLOWUP_GAP_DAYS) {
          nextDate = localDay(new Date(new Date(i.lastContactAt).getTime() + FOLLOWUP_GAP_DAYS * 86_400_000))
          reasons.push(`Son mesajın üzerinden ${passed} gün geçti. Takip için en az ${FOLLOWUP_GAP_DAYS} gün beklenir (en erken ${trDate(nextDate)}).`)
        }
      }
    }
  }
  return { ok: !reasons.length, reasons, warnings, nextDate }
}
