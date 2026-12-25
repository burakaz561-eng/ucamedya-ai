// "Satıcı bul": Brave Search API ile Trendyol mağazası keşfi ve kayıtlı satıcı için diğer kanallarda bağlantı arama.
//
// Brave Search API şartları arama sonuçlarının saklanmasına, önbelleğe alınmasına ve veritabanına dönüştürülmesine izin
// vermez. Bu yüzden bu servis HİÇBİR sonucu veritabanına, dosyaya veya günlüğe yazmaz; sonuç yalnızca ekrana döner.
// Kayıt, kullanıcı sayfayı kendi tarayıcısında açıp gördükten sonra SellerService üzerinden tek tek yapılır.

import type { Db } from '../database/db'
import type { WebRow } from '../integrations/search/providers'
import { channelDef, matchChannelHit, trendyolStore, type ChannelKey } from '@shared/sellers'

export type WebSearch = (query: string, offset: number) => Promise<WebRow[]>
export interface StoreHit { storeId: string; name: string; url: string; existing: { id: number; name: string } | null }
export interface DiscoverResult { items: StoreHit[]; queries: number; variant: number; more: boolean }

const PAGE = 20
const MAX_OFFSET = 9
/** İlk yazım klasör düzeyinde süzer; arama servisi bunu uygulamazsa ikincisi yalnızca alan adıyla arar. */
const VARIANTS = [(q: string) => `site:trendyol.com/magaza ${q}`, (q: string) => `site:trendyol.com ${q} mağazası`]

export class SellerFinder {
  constructor(
    private db: Db,
    private provider: () => WebSearch | null
  ) {}

  ready(): boolean {
    return !!this.provider()
  }

  private search(): WebSearch {
    const s = this.provider()
    if (!s) throw new Error('Brave Search anahtarı girilmemiş. Entegrasyonlar ekranından ekleyin.')
    return s
  }

  async discover(query: string, page = 0, variant?: number): Promise<DiscoverResult> {
    const q = query.trim().replace(/\s+/g, ' ')
    if (q.length < 2) throw new Error('Aranacak kategori veya ürünü yazın.')
    if (page > MAX_OFFSET) throw new Error('Bu aramanın sonuna gelindi. Daha dar bir kategori deneyin.')
    const search = this.search()
    let queries = 0
    let out: DiscoverResult = { items: [], queries: 0, variant: variant ?? 0, more: false }
    for (const v of variant === undefined ? VARIANTS.keys() : [variant]) {
      const rows = await search(VARIANTS[v](q), page)
      queries++
      const seen = new Map<string, StoreHit>()
      for (const r of rows) {
        const s = trendyolStore(r.url, r.title)
        if (s && !seen.has(s.storeId)) seen.set(s.storeId, { ...s, existing: null })
      }
      out = { items: [...seen.values()], queries, variant: v, more: rows.length >= PAGE && page < MAX_OFFSET }
      if (out.items.length) break
    }
    return { ...out, items: this.markKnown(out.items), queries }
  }

  /** Mağaza listesinde zaten kayıtlı olanları işaretler (ağ kullanmaz). */
  markKnown(items: Omit<StoreHit, 'existing'>[]): StoreHit[] {
    const known = this.knownStores()
    return items.map((i) => ({ ...i, existing: known.get(i.storeId) ?? null }))
  }

  private knownStores() {
    const m = new Map<string, { id: number; name: string }>()
    for (const r of this.db.all<{ id: number; name: string; source_url: string }>("SELECT c.id, c.name, s.source_url FROM seller_channels s JOIN companies c ON c.id = s.company_id WHERE s.channel = 'trendyol' AND s.source_url IS NOT NULL AND c.merged_into IS NULL")) {
      const k = trendyolStore(r.source_url, '')?.storeId
      if (k) m.set(k, { id: r.id, name: r.name })
    }
    return m
  }

  /** Tek kanalda tek sorgu. Boş dönmesi satıcının o kanalda olmadığı anlamına gelmez. */
  async findChannel(companyId: number, channel: ChannelKey): Promise<{ title: string; url: string }[]> {
    const c = this.db.get<{ name: string; brand: string | null }>('SELECT c.name, p.brand FROM companies c JOIN seller_profiles p ON p.company_id = c.id WHERE c.id = ?', companyId)
    if (!c) throw new Error('Satıcı kaydı bulunamadı')
    const brand = (c.brand ?? c.name).replace(/"/g, ' ').trim()
    const { domain } = channelDef(channel)
    const rows = await this.search()(domain ? `site:${domain} "${brand}"` : `"${brand}" resmi online mağaza`, 0)
    const seen = new Set<string>()
    return rows
      .filter((r) => matchChannelHit(channel, brand, r.url, r.title))
      .filter((r) => !seen.has(r.url) && seen.add(r.url))
      .slice(0, 3)
      .map((r) => ({ title: r.title, url: r.url }))
  }
}
