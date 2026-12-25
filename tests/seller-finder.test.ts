// "Satıcı bul": bağlantı ayıklama (saf) + servis (sahte arama; ağ yok) + Brave istek/hata davranışı
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Db } from '../src/main/database/db'
import { CompanyService } from '../src/main/services/companies'
import { OfferService } from '../src/main/services/offers'
import { SellerService } from '../src/main/services/sellers'
import { SettingsService } from '../src/main/services/settings'
import { FileStore } from '../src/main/files/folders'
import { SellerFinder } from '../src/main/services/seller-finder'
import { braveWeb, type WebRow } from '../src/main/integrations/search/providers'
import { PoliteFetcher } from '../src/main/http/fetcher'
import { matchChannelHit, trendyolStore } from '../src/shared/sellers'

const row = (url: string, title = ''): WebRow => ({ url, title })

describe('bağlantı ayıklama', () => {
  it('gerçek başlık ve adresten mağaza', () => {
    expect(trendyolStore('https://www.trendyol.com/magaza/rahatsan-ev-tekstili-urunleri-m-118607?sst=0&channelId=1', 'Rahatsan Ev Tekstili Ürünleri Ürünleri, İndirimleri ve Kampanyaları - Trendyol'))
      .toEqual({ storeId: '118607', name: 'Rahatsan Ev Tekstili Ürünleri', url: 'https://www.trendyol.com/magaza/rahatsan-ev-tekstili-urunleri-m-118607' })
  })
  it('profil ve dil ekli adres; ilgisiz başlıkta adresteki ad', () => {
    expect(trendyolStore('https://www.trendyol.com/magaza/profil/cinar-home-m-55', 'Büyük Fırsatlar!')).toMatchObject({ storeId: '55', name: 'Cinar Home', url: 'https://www.trendyol.com/magaza/cinar-home-m-55' })
    expect(trendyolStore('https://www.trendyol.com/en/magaza/cinar-home-m-55', 'Çınar Home - Trendyol')?.name).toBe('Çınar Home')
  })
  it('kategori, ürün, marka ve sahte adres mağaza değildir', () => {
    for (const u of ['https://www.trendyol.com/ev-tekstili-x-c94?pi=172', 'https://www.trendyol.com/ozdilek/havlu-p-123?merchantId=9', 'https://sahte-trendyol.com/magaza/x-m-1', 'https://trendyol.com.kotu.net/magaza/x-m-1', 'bozuk'])
      expect(trendyolStore(u, 'x')).toBeNull()
  })
  it('kanal eşleşmesi: doğru alan adı ve satıcı adı gerekir', () => {
    expect(matchChannelHit('n11', 'Çınar Home', 'https://www.n11.com/magaza/cinar-home', 'Mağaza')).toBe(true)
    expect(matchChannelHit('n11', 'Çınar Home', 'https://www.n11.com/magaza/baska', 'Başka')).toBe(false)
    expect(matchChannelHit('n11', 'Çınar Home', 'https://www.hepsiburada.com/cinar-home', 'Çınar Home')).toBe(false)
    expect(matchChannelHit('own_site', 'Çınar Home', 'https://www.cinarhome.com.tr/', 'Çınar')).toBe(true)
    expect(matchChannelHit('own_site', 'Çınar Home', 'https://haber.example/cinar-home', 'Çınar Home açıldı')).toBe(false)
    expect(matchChannelHit('own_site', 'Çınar Home', 'https://www.instagram.com/cinarhome', 'Çınar Home')).toBe(false)
    expect(matchChannelHit('n11', 'Çınar', 'https://www.n11.com/%E0%A4%A', 'Çınar')).toBe(true)
  })
})

describe('satıcı bul servisi', () => {
  let dir: string, db: Db, sel: SellerService, asked: [string, number][], answer: (q: string, o: number) => WebRow[], finder: SellerFinder
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'uca-find-'))
    db = new Db(join(dir, 's.sqlite'))
    db.migrate()
    const files = new FileStore(db, () => dir)
    const cs = new CompanyService(db, files)
    const settings = new SettingsService(db)
    sel = new SellerService(db, cs, new OfferService(db, files, cs, settings, () => undefined), settings, () => undefined, async () => undefined)
    asked = []
    answer = () => []
    finder = new SellerFinder(db, () => async (q, o) => (asked.push([q, o]), answer(q, o)))
  })
  afterEach(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const dump = () => JSON.stringify(db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").map((t) => [t.name, db.all(`SELECT * FROM "${t.name}"`)]))

  it('mağazaları tekilleştirir, kayıtlıyı işaretler ve veritabanına hiçbir şey yazmaz', async () => {
    const id = sel.create({ name: 'Pamuk Ev', trendyolUrl: 'https://www.trendyol.com/magaza/pamuk-ev-m-1' })
    answer = () => [row('https://www.trendyol.com/magaza/pamuk-ev-m-1?x=2', 'Pamuk Ev'), row('https://www.trendyol.com/magaza/yeni-m-2', 'Yeni'), row('https://www.trendyol.com/magaza/profil/yeni-m-2', 'Yeni'), row('https://www.trendyol.com/x-c94')]
    const before = dump()
    const r = await finder.discover('  ev   tekstili ')
    expect(asked).toEqual([['site:trendyol.com/magaza ev tekstili', 0]])
    expect(r.items.map((i) => [i.storeId, i.existing?.id ?? null])).toEqual([['1', id], ['2', null]])
    expect(r).toMatchObject({ queries: 1, variant: 0, more: false })
    expect(dump()).toBe(before)
  })
  it('ilk yazım mağaza vermezse ikincisi denenir; sonraki sayfa aynı yazımla tek sorgudur', async () => {
    answer = (q) => (q.includes('/magaza') ? [] : Array.from({ length: 20 }, (_, i) => row(`https://www.trendyol.com/magaza/a${i}-m-${i + 1}`)))
    const r = await finder.discover('sabun')
    expect(r).toMatchObject({ queries: 2, variant: 1, more: true })
    asked = []
    expect((await finder.discover('sabun', 9, 1)).more).toBe(false)
    expect(asked).toEqual([['site:trendyol.com sabun mağazası', 9]])
  })
  it('kısa arama ve anahtarsız kullanım sorgu harcamadan reddedilir', async () => {
    await expect(finder.discover(' a ')).rejects.toThrow(/kategori veya ürünü/)
    await expect(finder.discover('sabun', 10)).rejects.toThrow(/sonuna gelindi/)
    expect(asked).toEqual([])
    const none = new SellerFinder(db, () => null)
    expect(none.ready()).toBe(false)
    await expect(none.discover('sabun')).rejects.toThrow(/anahtarı girilmemiş/)
  })
  it('kanal araması: marka adıyla tek sorgu, en çok 3 uygun sonuç, kanal durumu değişmez', async () => {
    const id = sel.create({ name: 'Örnek Ltd', brand: 'Çınar "Home"' })
    answer = () => [row('https://www.n11.com/magaza/baska', 'Başka'), ...[1, 1, 2, 3, 4].map((i) => row(`https://www.n11.com/magaza/cinar-home-${i}`, 'x'))]
    const before = dump()
    expect((await finder.findChannel(id, 'n11')).map((x) => x.url.slice(-1))).toEqual(['1', '2', '3'])
    expect(asked).toHaveLength(1)
    expect(asked[0][0]).toMatch(/^site:n11\.com "Çınar +Home"$/)
    expect(dump()).toBe(before)
  })
})

describe('Brave isteği', () => {
  const http = (status: number, body: unknown, seen: { url: string; headers: Record<string, string> }[] = []) =>
    new PoliteFetcher((async (url: string, i: RequestInit) => (seen.push({ url, headers: i.headers as Record<string, string> }), new Response(JSON.stringify(body), { status }))) as unknown as typeof fetch, 0, async () => undefined)
  it('anahtar yalnızca başlıkta gider; sonuç önbelleğe alınmaz', async () => {
    const seen: { url: string; headers: Record<string, string> }[] = []
    const h = http(200, { web: { results: [row('https://a.example', 'A')] } }, seen)
    expect(await braveWeb(h, 'GIZLI', 'ev & bahçe', 2)).toHaveLength(1)
    await braveWeb(h, 'GIZLI', 'ev & bahçe', 2)
    expect(seen).toHaveLength(2)
    expect(seen[0].url).not.toContain('GIZLI')
    expect(seen[0].url).toContain('q=ev%20%26%20bah%C3%A7e&country=TR&search_lang=tr&count=20&offset=2')
    expect(seen[0].headers['X-Subscription-Token']).toBe('GIZLI')
    expect(await braveWeb(http(200, {}), 'k', 'x')).toEqual([])
  })
  it('hatalar anlaşılır Türkçe metne döner', async () => {
    await expect(braveWeb(http(422, { error: { code: 'SUBSCRIPTION_TOKEN_INVALID' } }), 'k', 'x')).rejects.toThrow(/anahtar geçerli değil/)
    await expect(braveWeb(http(401, {}), 'k', 'x')).rejects.toThrow(/Yetkilendirme hatası/)
    await expect(braveWeb(http(402, {}), 'k', 'x')).rejects.toThrow(/kredi bitmiş/)
    await expect(braveWeb(http(429, {}), 'k', 'x')).rejects.toThrow(/kotası doldu/)
  })
})
