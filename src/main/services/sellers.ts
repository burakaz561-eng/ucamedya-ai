// Pazaryeri satıcıları: araştırma kaydı, kanal durumları, fırsat, huni, görüşme kayıtları ve tek tek onaylanan WhatsApp mesajları.
//
// Satıcı ayrı bir müşteri listesi değildir: her satıcı bir şirket kaydına (companies) bağlıdır; iletişim bilgisi, izin,
// ret listesi, teklif, görev ve geçmiş oradan gelir. Bu servis hiçbir mesajı kendisi GÖNDERMEZ: onaylanan metni
// WhatsApp'ta açar, göndermek ve sonucu işaretlemek kullanıcıya aittir. Mesajlar outreach kuyruğuna hiç girmez.

import type { Db, Row } from '../database/db'
import { j, nowIso } from '../database/db'
import type { CompanyService } from './companies'
import type { OfferService } from './offers'
import type { SettingsService } from './settings'
import type { Column } from './exports'
import { clickToChatUrl, whatsappDesktopUrl } from '../outreach/channels'
import { rankContacts, type ContactRow } from '../outreach/contact-rank'
import { companyNameKey, domainOf, formatPhone, isOfficialWebsite, isTrMobile, normalizeWebsite, phoneKey } from '@shared/text'
import {
  CHANNEL_KEYS, CHANNEL_STATUSES, DATA_STATES, LEVELS, REPLY_STATUSES, SELLER_CHANNELS, SELLER_STAGES,
  channelDef, channelGaps, contactGate, dataState, isOpportunity, localDay, opportunityNote, sellerMessage, sellerPotential,
  stageIndex, stageLabel, suggestServices, trDate, unverifiedMentions, validateChannel,
  type ChannelKey, type ChannelRecord, type MessagePurpose, type Potential, type SellerStage
} from '@shared/sellers'

export interface SellerInput {
  /** Var olan müşteri kaydına satıcı profili eklemek için */
  companyId?: number
  name: string
  brand?: string | null
  website?: string | null
  sector?: string | null
  city?: string | null
  categories?: string | null
  phone?: string | null
  email?: string | null
  trendyolUrl?: string | null
  /** Mağazaya bakılmadan eklendiyse Trendyol "Doğrulanmadı" başlar */
  trendyolUnseen?: boolean
  sourceLinks?: string[]
  researchNotes?: string | null
  dataOrigin?: string | null
}

export interface SellerFilters {
  q?: string
  category?: string
  stage?: string
  level?: string
  /** kanal + durum birlikte süzer */
  channel?: string
  channelStatus?: string
  /** araştırma tarihi: fresh (güncel) | stale (90 günden eski) | never (hiç kontrol yok) */
  researched?: string
  onlyOpportunities?: boolean
}

export interface SellerRow {
  id: number
  name: string
  brand: string | null
  website: string | null
  sector: string | null
  city: string | null
  categories: string | null
  phone: string | null
  email: string | null
  stage: SellerStage
  reply_status: string
  followup_at: string | null
  last_contact_at: string | null
  needs: string | null
  outcome: string | null
  offered_service: string | null
  research_notes: string | null
  suppressed: boolean
  channels: ChannelRecord[]
  potential: Potential
  opportunity: boolean
  note: string
  last_checked: string | null
  updated_at: string
}

const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ','now')"
const clean = (s: string | null | undefined) => s?.trim() || null
/** Huni aşaması → müşteri havuzundaki karşılığı (yalnızca ileri taşınır) */
const COMPANY_STAGE: Partial<Record<SellerStage, string>> = { contacted: 'contacted', replied: 'replied', meeting: 'meeting', offer_sent: 'offer_sent', won: 'won' }
const SENT_STATUSES = "('sent','delivered','read','manual_opened','unverified')"

export class SellerService {
  constructor(
    private db: Db,
    private companies: CompanyService,
    private offers: OfferService,
    private settings: SettingsService,
    private emitChange: (scope: string) => void,
    private open: (url: string) => Promise<void>,
    private today: () => string = () => localDay()
  ) {}

  private actor() {
    return this.companies.actorName() ?? 'Kullanıcı'
  }

  private changed() {
    this.emitChange('sellers')
    this.emitChange('companies')
  }

  private profile(companyId: number): Row {
    const p = this.db.get('SELECT * FROM seller_profiles WHERE company_id = ?', companyId)
    if (!p) throw new Error('Satıcı kaydı bulunamadı')
    return p
  }

  // ---------------- Kayıt ve tekrar kontrolü ----------------
  /** Kaydetmeden önce benzer kayıtları gösterir (şirket adı, marka adı, site, telefon, e-posta, Trendyol mağaza bağlantısı). */
  findSimilar(i: { name: string; brand?: string | null; website?: string | null; phone?: string | null; email?: string | null; city?: string | null; trendyolUrl?: string | null }) {
    const hits = new Map<number, { reason: string; certain: boolean }>()
    const add = (id: number, reason: string, certain: boolean) => {
      const cur = hits.get(id)
      if (!cur || (certain && !cur.certain)) hits.set(id, { reason, certain })
    }
    for (const n of [i.name, i.brand]) {
      if (!n?.trim()) continue
      const d = this.companies.findDuplicate({ name: n, website: i.website, phone: i.phone, email: i.email, city: i.city })
      if (d) add(d.id, d.reason, d.certain)
      const k = companyNameKey(n)
      if (k.length < 3) continue
      for (const r of this.db.all<{ id: number }>('SELECT c.id FROM companies c LEFT JOIN seller_profiles p ON p.company_id = c.id WHERE c.merged_into IS NULL AND (c.name_key = ? OR p.brand_key = ?) LIMIT 10', k, k)) add(r.id, 'aynı şirket/marka adı', false)
    }
    const store = this.storeKey(i.trendyolUrl)
    if (store) {
      for (const r of this.db.all<{ company_id: number; source_url: string }>("SELECT s.company_id, s.source_url FROM seller_channels s JOIN companies c ON c.id = s.company_id WHERE s.channel = 'trendyol' AND s.source_url IS NOT NULL AND c.merged_into IS NULL"))
        if (this.storeKey(r.source_url) === store) add(r.company_id, 'aynı Trendyol mağazası', true)
    }
    return [...hits].map(([id, h]) => ({
      ...h,
      ...this.db.get<{ id: number; name: string; city: string | null; domain: string | null; brand: string | null; seller: number }>('SELECT c.id, c.name, c.city, c.domain, p.brand, p.id IS NOT NULL AS seller FROM companies c LEFT JOIN seller_profiles p ON p.company_id = c.id WHERE c.id = ?', id)!
    }))
  }

  /** Trendyol mağaza bağlantısından mağaza kimliği (…-m-12345); ürün bağlantıları mağazayı tanımlamaz. */
  private storeKey(url: string | null | undefined): string | null {
    return (url && /trendyol\.com\/.*?-m-(\d+)/i.exec(url)?.[1]) || null
  }

  create(i: SellerInput): number {
    const name = i.name.trim()
    if (name.length < 2) throw new Error('Şirket veya marka adı gerekli')
    const site = clean(i.website) ? normalizeWebsite(i.website) : null
    if (clean(i.website) && !site) throw new Error('Web sitesi adresi geçerli değil')
    if (site && !isOfficialWebsite(site)) throw new Error('Web sitesi alanına pazaryeri veya sosyal medya adresi değil, satıcının kendi sitesini yazın. Mağaza bağlantısını Trendyol alanına ekleyin.')
    if (clean(i.phone) && !phoneKey(i.phone!)) throw new Error('Telefon numarası geçerli değil (ör. 0532 111 22 33)')
    if (clean(i.email) && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(i.email!.trim())) throw new Error('E-posta adresi geçerli değil')
    const links = this.cleanLinks(i.sourceLinks ?? [])
    const today = this.today()
    const trendyol: ChannelRecord | null = clean(i.trendyolUrl)
      ? i.trendyolUnseen
        ? { channel: 'trendyol', status: 'dogrulanmadi', certainty: 'estimate', source_url: i.trendyolUrl!.trim(), checked_at: null, evidence: 'Arama listesinden eklendi; mağazaya henüz bakılmadı.' }
        : { channel: 'trendyol', status: 'var', certainty: 'verified', source_url: i.trendyolUrl!.trim(), checked_at: today, evidence: 'Mağaza/ürün bağlantısı kayıt sırasında girildi.' }
      : null
    if (trendyol) {
      const e = validateChannel(trendyol, today)
      if (e.length) throw new Error(e[0])
    }
    return this.db.tx(() => {
      let cid = i.companyId
      if (cid) {
        if (!this.db.get('SELECT 1 FROM companies WHERE id = ? AND merged_into IS NULL', cid)) throw new Error('Şirket kaydı bulunamadı')
        if (this.db.get('SELECT 1 FROM seller_profiles WHERE company_id = ?', cid)) throw new Error('Bu şirketin satıcı kaydı zaten var')
        const cur = this.db.get<{ website: string | null; sector: string | null; city: string | null }>('SELECT website, sector, city FROM companies WHERE id = ?', cid)!
        // Yalnızca boş alanlar doldurulur; müşteri havuzundaki bilgi ezilmez
        if (!cur.website && site) this.db.run("UPDATE companies SET website = ?, domain = ?, website_status = 'unknown' WHERE id = ?", site, domainOf(site), cid)
        if (!cur.sector && clean(i.sector)) this.db.run('UPDATE companies SET sector = ? WHERE id = ?', clean(i.sector), cid)
        if (!cur.city && clean(i.city)) this.db.run('UPDATE companies SET city = ? WHERE id = ?', clean(i.city), cid)
        if (clean(i.phone)) this.companies.addContact(cid, { type: 'phone', value: i.phone!, sourceType: 'manual' })
        if (clean(i.email)) this.companies.addContact(cid, { type: 'email', value: i.email!, sourceType: 'manual' })
      } else {
        const similar = this.findSimilar({ ...i, name, website: site })
        const same = similar.find((s) => s.certain)
        if (same) throw new Error(`Bu satıcı zaten kayıtlı görünüyor: ${same.name} (${same.reason}). Var olan kaydı kullanın.`)
        cid = this.companies.create({ name, sector: clean(i.sector), city: clean(i.city) ?? undefined, website: site ?? undefined, phone: clean(i.phone) ?? undefined, email: clean(i.email) ?? undefined, source: 'manual' })
        for (const s of similar) this.companies.addMatchCandidate(cid, s.id, s.reason)
      }
      const brand = clean(i.brand)
      this.db.run('INSERT INTO seller_profiles(company_id, brand, brand_key, categories, source_links, research_notes, data_origin, created_by) VALUES (?,?,?,?,?,?,?,?)', cid, brand, brand ? companyNameKey(brand) : null, clean(i.categories), JSON.stringify(links), clean(i.researchNotes), clean(i.dataOrigin), this.actor())
      if (trendyol) this.writeChannel(cid, trendyol)
      const web = this.db.get<{ website: string | null }>('SELECT website FROM companies WHERE id = ?', cid)!.website
      // Sitenin e-ticaret sitesi olup olmadığı bilinmez; bu yüzden "Doğrulanmadı" başlar
      if (web) this.writeChannel(cid, { channel: 'own_site', status: 'dogrulanmadi', certainty: 'estimate', source_url: web, checked_at: null, evidence: 'Web sitesi kayıtlı; satış yapıp yapmadığına bakılmadı.' })
      this.companies.log(cid, 'Pazaryeri satıcısı olarak eklendi', brand ?? name)
      this.changed()
      return cid
    })
  }

  /** Kullanıcının yapıştırdığı listeden seçtikleri. Kayıtlı görünenler atlanır, hiçbiri doğrulanmış sayılmaz. */
  addStores(stores: { name: string; url: string }[], category?: string | null): { added: number[]; skipped: { name: string; reason: string }[] } {
    const added: number[] = []
    const skipped: { name: string; reason: string }[] = []
    for (const s of stores) {
      try {
        added.push(this.create({ name: s.name, trendyolUrl: s.url, trendyolUnseen: true, categories: category }))
      } catch (e) {
        skipped.push({ name: s.name, reason: (e as Error).message })
      }
    }
    return { added, skipped }
  }

  private cleanLinks(links: string[]): string[] {
    const out = [...new Set(links.map((l) => l.trim()).filter(Boolean))]
    const bad = out.find((l) => !/^https?:\/\/[^\s]+\.[^\s]+$/i.test(l))
    if (bad) throw new Error(`Kaynak bağlantısı geçerli değil: ${bad.slice(0, 80)} (https:// ile başlamalı)`)
    return out.slice(0, 50)
  }

  update(companyId: number, patch: { name?: string; website?: string | null; sector?: string | null; city?: string | null; brand?: string | null; categories?: string | null; source_links?: string[]; research_notes?: string | null; needs?: string | null; offered_service?: string | null; followup_at?: string | null; outcome?: string | null; reply_status?: string; data_origin?: string | null; informed_at?: string | null }) {
    const before = this.profile(companyId)
    this.db.tx(() => {
      const comp: Record<string, unknown> = {}
      if (patch.name !== undefined) {
        if (patch.name.trim().length < 2) throw new Error('Şirket veya marka adı gerekli')
        comp.name = patch.name.trim()
      }
      if (patch.website !== undefined) {
        const w = clean(patch.website) ? normalizeWebsite(patch.website) : null
        if (clean(patch.website) && (!w || !isOfficialWebsite(w))) throw new Error('Web sitesi adresi geçerli değil (pazaryeri adresi yazılamaz)')
        comp.website = w
      }
      if (patch.sector !== undefined) comp.sector = clean(patch.sector)
      if (patch.city !== undefined) comp.city = clean(patch.city)
      const c = this.db.get<Row>('SELECT * FROM companies WHERE id = ?', companyId)!
      for (const k of Object.keys(comp)) if ((c[k] ?? null) === comp[k]) delete comp[k]
      if (Object.keys(comp).length) this.companies.update(companyId, comp)

      const LABEL: Record<string, string> = { brand: 'marka', categories: 'kategoriler', source_links: 'kaynak bağlantıları', research_notes: 'araştırma notu', needs: 'ihtiyaçlar', offered_service: 'sunulan hizmet', followup_at: 'takip tarihi', outcome: 'sonuç', reply_status: 'yanıt durumu', data_origin: 'veri kaynağı', informed_at: 'aydınlatma tarihi' }
      const done: string[] = []
      for (const k of Object.keys(LABEL)) {
        const raw = (patch as Record<string, unknown>)[k]
        if (raw === undefined) continue
        const v = k === 'source_links' ? JSON.stringify(this.cleanLinks(raw as string[])) : clean(raw as string | null)
        if ((before[k] ?? null) === v) continue
        this.db.run(`UPDATE seller_profiles SET ${k} = ?, updated_at = ${NOW} WHERE company_id = ?`, v, companyId)
        if (k === 'brand') this.db.run('UPDATE seller_profiles SET brand_key = ? WHERE company_id = ?', v ? companyNameKey(v) : null, companyId)
        if (k === 'followup_at') this.syncFollowupTask(companyId, v)
        const short = k === 'followup_at' || k === 'informed_at' ? (v ? trDate(v) : 'kaldırıldı') : k === 'reply_status' ? (REPLY_STATUSES.find((r) => r.key === v)?.label ?? v) : null
        done.push(short ? `${LABEL[k]}: ${short}` : LABEL[k])
      }
      if (done.length) this.companies.log(companyId, 'Satıcı bilgileri güncellendi', done.join(', '))
    })
    this.changed()
  }

  /** Takip tarihi tek bir açık hatırlatma görevine karşılık gelir (tarih değişince görev de değişir). */
  private syncFollowupTask(companyId: number, date: string | null) {
    const open = this.db.get<{ id: number }>("SELECT id FROM tasks WHERE company_id = ? AND kind = 'seller_followup' AND status IN ('open','in_progress') ORDER BY id LIMIT 1", companyId)
    if (!date) {
      if (open) this.db.run("UPDATE tasks SET status = 'cancelled' WHERE id = ?", open.id)
      return
    }
    const at = `${date.slice(0, 10)}T09:00`
    if (open) this.db.run('UPDATE tasks SET due_at = ?, remind_at = ?, reminded = 0 WHERE id = ?', date.slice(0, 10), at, open.id)
    else this.offers.saveTask({ title: 'Satıcı takibi', companyId, dueAt: date.slice(0, 10), remindAt: at, kind: 'seller_followup' })
  }

  // ---------------- Kanallar ----------------
  private channelsOf(companyId: number): ChannelRecord[] {
    return this.fill(this.db.all<ChannelRecord>('SELECT channel, status, certainty, source_url, checked_at, evidence FROM seller_channels WHERE company_id = ?', companyId))
  }

  /** Kaydı olmayan kanal "Araştırılacak" sayılır. */
  private fill(rows: ChannelRecord[]): ChannelRecord[] {
    return CHANNEL_KEYS.map((k) => rows.find((r) => r.channel === k) ?? { channel: k, status: 'arastirilacak', certainty: 'estimate', source_url: null, checked_at: null, evidence: null })
  }

  private writeChannel(companyId: number, c: ChannelRecord) {
    this.db.run(
      `INSERT INTO seller_channels(company_id, channel, status, certainty, source_url, checked_at, evidence, updated_by) VALUES (?,?,?,?,?,?,?,?)
       ON CONFLICT(company_id, channel) DO UPDATE SET status = excluded.status, certainty = excluded.certainty, source_url = excluded.source_url, checked_at = excluded.checked_at, evidence = excluded.evidence, updated_by = excluded.updated_by, updated_at = ${NOW}`,
      companyId, c.channel, c.status, c.certainty, c.source_url, c.checked_at, c.evidence, this.actor()
    )
  }

  saveChannel(companyId: number, input: ChannelRecord) {
    this.profile(companyId)
    const c: ChannelRecord = { ...input, source_url: clean(input.source_url), checked_at: clean(input.checked_at)?.slice(0, 10) ?? null, evidence: clean(input.evidence) }
    // Bakılmamış kanalın kesinliği olamaz
    if (c.status === 'arastirilacak' || c.status === 'dogrulanmadi') c.certainty = 'estimate'
    const errors = validateChannel(c, this.today())
    if (errors.length) throw new Error(errors.join(' '))
    const prev = this.channelsOf(companyId).find((x) => x.channel === c.channel)!
    const text = (x: ChannelRecord) => `${CHANNEL_STATUSES.find((s) => s.key === x.status)!.label}${x.status === 'var' || x.status === 'bulunamadi' ? (x.certainty === 'verified' ? ' (doğrulandı)' : ' (tahmin)') : ''}`
    this.db.tx(() => {
      this.writeChannel(companyId, c)
      if (c.channel === 'own_site' && c.status === 'var' && c.certainty === 'verified' && isOfficialWebsite(c.source_url)) {
        const w = this.db.get<{ website: string | null }>('SELECT website FROM companies WHERE id = ?', companyId)
        if (!w?.website) this.companies.update(companyId, { website: c.source_url })
      }
      this.db.run(`UPDATE seller_profiles SET updated_at = ${NOW} WHERE company_id = ?`, companyId)
      this.companies.log(companyId, `${channelDef(c.channel).label} durumu`, text(prev) === text(c) ? `${text(c)} — kayıt güncellendi` : `${text(prev)} → ${text(c)}`)
    })
    this.changed()
  }

  // ---------------- Liste ----------------
  private rows(companyId?: number): SellerRow[] {
    const today = this.today()
    const base = this.db.all<Row>(
      `SELECT c.id, c.name, c.website, c.sector, c.city, p.brand, p.categories, p.stage, p.reply_status, p.followup_at, p.last_contact_at, p.needs, p.outcome, p.offered_service, p.research_notes, p.updated_at,
        (SELECT value FROM company_contacts x WHERE x.company_id = c.id AND x.type = 'email' ORDER BY x.kind = 'corporate' DESC, x.id LIMIT 1) AS email,
        (SELECT value FROM company_contacts x WHERE x.company_id = c.id AND x.type IN ('phone','whatsapp') ORDER BY x.type = 'whatsapp' DESC, x.id LIMIT 1) AS phone
       FROM seller_profiles p JOIN companies c ON c.id = p.company_id
       WHERE c.merged_into IS NULL ${companyId ? 'AND c.id = ?' : 'AND c.archived_at IS NULL'} ORDER BY p.id DESC`,
      ...(companyId ? [companyId] : [])
    )
    const ch = new Map<number, ChannelRecord[]>()
    for (const r of this.db.all<ChannelRecord & { company_id: number }>(`SELECT company_id, channel, status, certainty, source_url, checked_at, evidence FROM seller_channels ${companyId ? 'WHERE company_id = ?' : ''}`, ...(companyId ? [companyId] : []))) {
      const { company_id, ...rest } = r
      ch.set(company_id, [...(ch.get(company_id) ?? []), rest])
    }
    return base.map((r) => {
      const id = r.id as number
      const channels = this.fill(ch.get(id) ?? [])
      const suppressed = this.companies.isSuppressed(id)
      const stage = r.stage as SellerStage
      const checked = channels.map((c) => c.checked_at).filter((x): x is string => !!x).sort()
      return {
        ...(r as unknown as SellerRow), id, stage, channels, suppressed,
        potential: sellerPotential({ channels, categories: r.categories as string | null, needs: r.needs as string | null, hasPhone: !!r.phone, hasEmail: !!r.email, stage, suppressed }, today),
        opportunity: isOpportunity(channels, stage, suppressed, today),
        note: opportunityNote(channels, today),
        last_checked: checked[checked.length - 1] ?? null
      }
    })
  }

  list(f: SellerFilters = {}): SellerRow[] {
    const today = this.today()
    const low = (s: string | null | undefined) => (s ?? '').toLocaleLowerCase('tr-TR')
    const q = low(f.q?.trim())
    const cat = low(f.category?.trim())
    return this.rows()
      .filter((r) => {
        if (q && ![r.name, r.brand, r.website, r.city, r.phone, r.email].some((x) => low(x).includes(q))) return false
        if (cat && !low(r.categories).includes(cat) && !low(r.sector).includes(cat)) return false
        if (f.stage && r.stage !== f.stage) return false
        if (f.level && r.potential.level !== f.level) return false
        if (f.channelStatus) {
          const set = f.channel ? r.channels.filter((c) => c.channel === f.channel) : r.channels
          if (!set.some((c) => c.status === f.channelStatus)) return false
        } else if (f.channel && !channelGaps(r.channels, today).some((g) => g.channel === f.channel)) return false
        if (f.researched) {
          const st = r.channels.map((c) => dataState(c, today))
          if (f.researched === 'never' && r.last_checked) return false
          if (f.researched === 'stale' && !st.includes('stale')) return false
          if (f.researched === 'fresh' && !st.includes('verified')) return false
        }
        return !f.onlyOpportunities || r.opportunity
      })
      .sort((a, b) => (f.onlyOpportunities ? b.potential.score - a.potential.score : 0))
  }

  // ---------------- Ayrıntı ----------------
  detail(companyId: number) {
    const p = this.profile(companyId)
    const row = this.rows(companyId)[0]
    if (!row) throw new Error('Bu kayıt başka bir kayıtla birleştirilmiş')
    const today = this.today()
    const suggestions = suggestServices(row.channels, today).flatMap((s) => {
      const svc = this.db.get<{ id: number; name: string; description: string | null }>('SELECT id, name, description FROM services WHERE key = ? AND active = 1', s.key)
      return svc ? [{ ...s, serviceId: svc.id, name: svc.name, description: svc.description }] : []
    })
    return {
      ...row,
      source_links: j<string[]>(p.source_links, []),
      data_origin: p.data_origin as string | null,
      informed_at: p.informed_at as string | null,
      created_by: p.created_by as string | null,
      created_at: p.created_at as string,
      gaps: channelGaps(row.channels, today),
      suggestions,
      contacts: this.db.all('SELECT * FROM company_contacts WHERE company_id = ? ORDER BY type, id', companyId),
      permission: this.db.get("SELECT status, legal_basis, evidence, recorded_at, recorded_by FROM outreach_permissions WHERE company_id = ? AND channel = 'whatsapp'", companyId) ?? null,
      messages: this.db.all('SELECT * FROM seller_messages WHERE company_id = ? ORDER BY id DESC LIMIT 100', companyId),
      events: this.db.all('SELECT * FROM communication_events WHERE company_id = ? ORDER BY occurred_at DESC, id DESC LIMIT 200', companyId),
      offers: this.db.all('SELECT id, number, title, status, total, currency, created_at FROM offers WHERE company_id = ? ORDER BY id DESC', companyId),
      tasks: this.db.all("SELECT * FROM tasks WHERE company_id = ? ORDER BY status IN ('done','cancelled'), due_at IS NULL, due_at", companyId),
      activity: this.db.all('SELECT * FROM activity_logs WHERE company_id = ? ORDER BY id DESC LIMIT 200', companyId),
      gates: { first: this.gate(companyId, 'first'), followup: this.gate(companyId, 'followup') },
      recipient: this.recipient(companyId)
    }
  }

  // ---------------- Huni ----------------
  setStage(companyId: number, stage: SellerStage, why?: string) {
    const p = this.profile(companyId)
    if (p.stage === stage) return
    this.db.tx(() => {
      this.db.run(`UPDATE seller_profiles SET stage = ?, updated_at = ${NOW} WHERE company_id = ?`, stage, companyId)
      this.companies.log(companyId, 'Satıcı aşaması değişti', `${stageLabel(p.stage as string)} → ${stageLabel(stage)}${why ? ` (${why})` : ''}`)
      const target = COMPANY_STAGE[stage]
      // Müşteri havuzundaki aşama yalnızca ileri gider; kapanmış veya ret edilmiş kayda dokunulmaz
      if (target) this.db.run(
        `UPDATE companies SET stage_key = ?1, updated_at = ${NOW} WHERE id = ?2 AND EXISTS (SELECT 1 FROM stages WHERE key = ?1)
           AND NOT EXISTS (SELECT 1 FROM stages s WHERE s.key = companies.stage_key AND (s.terminal = 1 OR s.position >= (SELECT position FROM stages WHERE key = ?1)))`,
        target, companyId
      )
    })
    this.changed()
  }

  /** Olaylardan gelen aşama değişikliği yalnızca ileri taşır (kullanıcının geri aldığı aşamayı bozmaz). */
  private advance(companyId: number, stage: SellerStage, why: string) {
    const cur = this.db.get<{ stage: string }>('SELECT stage FROM seller_profiles WHERE company_id = ?', companyId)?.stage
    if (!cur || cur === 'unsuitable' || stageIndex(cur) >= stageIndex(stage)) return
    this.setStage(companyId, stage, why)
  }

  /** Teklif durumu değişince huni de ilerler. */
  onOfferSaved(companyId: number, status: string | null | undefined) {
    if (!this.db.get('SELECT 1 FROM seller_profiles WHERE company_id = ?', companyId)) return
    if (status === 'sent' || status === 'negotiation') this.advance(companyId, 'offer_sent', 'teklif gönderildi')
    if (status === 'won') this.advance(companyId, 'won', 'teklif kazanıldı')
    this.emitChange('sellers')
  }

  // ---------------- Görüşme kaydı ----------------
  logContact(companyId: number, v: { channel: 'phone' | 'whatsapp' | 'email' | 'meeting'; direction: 'in' | 'out' | 'note'; summary: string; body?: string | null; occurredAt?: string | null; replyStatus?: string | null; optOut?: boolean }) {
    this.profile(companyId)
    if (!v.summary.trim()) throw new Error('Görüşme özetini yazın')
    const at = v.occurredAt ? new Date(v.occurredAt) : new Date()
    if (isNaN(at.getTime())) throw new Error('Görüşme tarihi geçerli değil')
    if (at.getTime() > Date.now() + 60_000) throw new Error('Görüşme tarihi gelecekte olamaz; ileri tarih için takip tarihi veya görev ekleyin')
    this.db.tx(() => {
      const kind = v.optOut ? 'opt_out' : v.channel === 'meeting' ? 'meeting' : v.direction === 'in' ? 'reply' : v.channel === 'phone' ? 'call' : 'note'
      this.db.run('INSERT INTO communication_events(company_id, channel, direction, kind, summary, body, occurred_at) VALUES (?,?,?,?,?,?,?)', companyId, v.channel, v.direction, kind, v.summary.trim().slice(0, 300), clean(v.body), at.toISOString())
      const reply = v.optOut ? 'negative' : (v.replyStatus ?? (v.direction === 'in' ? 'neutral' : null))
      if (reply) this.db.run('UPDATE seller_profiles SET reply_status = ? WHERE company_id = ?', reply, companyId)
      if (v.direction !== 'note') this.db.run(`UPDATE seller_profiles SET last_contact_at = MAX(COALESCE(last_contact_at, ''), ?), updated_at = ${NOW} WHERE company_id = ?`, at.toISOString(), companyId)
      this.companies.log(companyId, 'Görüşme kaydedildi', v.summary.trim().slice(0, 200))
      if (v.optOut) this.companies.suppressCompany(companyId, 'Satıcı bir daha iletişim istemediğini belirtti', 'reply')
      else if (v.direction === 'in' && reply !== 'negative') this.advance(companyId, 'replied', 'yanıt geldi')
      else if (v.direction === 'out') this.advance(companyId, 'contacted', 'görüşme kaydı')
    })
    this.changed()
  }

  // ---------------- Hizmet önerisi / teklif ----------------
  /** Seçilen hizmetlerden TASLAK teklif: fiyat uydurulmaz, katalogda yoksa 0 gelir ve fiyat girilmeden gönderildi yapılamaz. */
  createOffer(companyId: number, serviceIds: number[]): number {
    const d = this.detail(companyId)
    const today = this.today()
    const svc = serviceIds.map((id) => this.db.get<{ id: number; name: string; description: string | null; unit: string | null; price: number | null; vat_rate: number }>('SELECT * FROM services WHERE id = ? AND active = 1', id)).filter((x) => !!x)
    if (!svc.length) throw new Error('Teklif için en az bir hizmet seçin')
    const o = this.settings.get().offers
    // Müşteriye gidecek metin: yalnızca güncel ve doğrulanmış bilgi
    const facts = d.channels.filter((c) => dataState(c, today) === 'verified').map((c) => `${channelDef(c.channel).label}: ${c.status === 'var' ? 'mağaza/satış görüldü' : 'yaptığımız aramada rastlanmadı'} (${trDate(c.checked_at!)})`)
    const id = this.offers.save({
      companyId,
      title: `${d.brand ?? d.name} — pazaryeri danışmanlığı teklifi`,
      status: 'draft',
      analysisSummary: [facts.length ? `Satış kanalı incelememiz:\n${facts.join('\n')}` : null, d.needs ? `Görüşülen ihtiyaçlar: ${d.needs}` : null].filter(Boolean).join('\n\n') || null,
      paymentTerms: o?.defaultPaymentTerms ?? null,
      validUntil: o?.validityDays ? localDay(new Date(Date.now() + o.validityDays * 86_400_000)) : null,
      items: svc.map((s) => ({ serviceId: s.id, name: s.name, description: s.description, quantity: 1, unit: s.unit, unitPrice: s.price ?? 0, vatRate: s.vat_rate }))
    })
    if (!d.offered_service) this.update(companyId, { offered_service: svc.map((s) => s.name).join(', ') })
    return id
  }

  // ---------------- WhatsApp: taslak → onay → aç → sonuç ----------------
  recipient(companyId: number): { key: string; display: string; kind: string; mobile: boolean } | null {
    const dom = this.db.get<{ domain: string | null }>('SELECT domain FROM companies WHERE id = ?', companyId)?.domain ?? null
    const best = rankContacts(this.db.all<ContactRow>("SELECT type, value, value_key, kind, source_type, source_url, label FROM company_contacts WHERE company_id = ? AND type IN ('phone','whatsapp')", companyId), 'whatsapp', dom)[0]
    return best ? { key: best.value_key, display: formatPhone(best.value_key), kind: best.kind, mobile: isTrMobile(best.value_key) || !best.value_key.startsWith('90') } : null
  }

  gate(companyId: number, purpose: MessagePurpose) {
    const p = this.profile(companyId)
    const rec = this.recipient(companyId)
    // Ana WhatsApp ekranından daha önce gönderilmiş mesajlar da sayılır: aynı kişiye ikinci "ilk temas" yazılmaz
    const main = this.db.get<{ n: number; last: string | null }>(`SELECT COUNT(*) AS n, MAX(sent_at) AS last FROM outreach_messages WHERE company_id = ? AND channel = 'whatsapp' AND test_mode = 0 AND status IN ${SENT_STATUSES}`, companyId)!
    // 'opened' de sayılır: WhatsApp'ta açılmış ama sonucu işaretlenmemiş mesaj gitmiş olabilir
    const own = this.db.get<{ n: number; last: string | null }>("SELECT COUNT(*) AS n, MAX(COALESCE(sent_at, opened_at)) AS last FROM seller_messages WHERE company_id = ? AND status IN ('opened','sent')", companyId)!
    const last = [main.last, own.last, p.last_contact_at as string | null].filter((x): x is string => !!x).sort().pop() ?? null
    return contactGate({
      purpose,
      suppressed: this.companies.isSuppressed(companyId) || (!!rec && this.companies.isRecipientSuppressed('phone', rec.key)),
      permission: this.db.get<{ status: string }>("SELECT status FROM outreach_permissions WHERE company_id = ? AND channel = 'whatsapp'", companyId)?.status ?? null,
      contactKind: rec?.kind ?? 'corporate', hasRecipient: !!rec, isMobile: !!rec?.mobile,
      stage: p.stage as string, replyStatus: p.reply_status as string,
      sentCount: main.n + own.n, lastContactAt: last, today: this.today()
    })
  }

  /** Yeni taslak (aynı amaçla açık taslak varsa metni yenilenir; taslaklar birikmez). */
  draftMessage(companyId: number, purpose: MessagePurpose): number {
    const g = this.gate(companyId, purpose)
    if (!g.ok) throw new Error(g.reasons.join(' '))
    const r = this.rows(companyId)[0]
    const body = sellerMessage({ purpose, company: r.brand ?? r.name, brand: this.settings.get().brand.name || 'UCA Medya', channels: r.channels, today: this.today() })
    const cur = this.db.get<{ id: number }>("SELECT id FROM seller_messages WHERE company_id = ? AND purpose = ? AND status = 'draft' ORDER BY id DESC LIMIT 1", companyId, purpose)
    let id = cur?.id
    if (id) this.db.run('UPDATE seller_messages SET body = ? WHERE id = ?', body, id)
    else id = this.db.run('INSERT INTO seller_messages(company_id, purpose, body, created_by) VALUES (?,?,?,?)', companyId, purpose, body, this.actor()).lastInsertRowid
    this.emitChange('sellers')
    return id
  }

  private message(id: number) {
    const m = this.db.get<{ id: number; company_id: number; purpose: MessagePurpose; body: string; status: string; recipient_key: string | null }>('SELECT * FROM seller_messages WHERE id = ?', id)
    if (!m) throw new Error('Mesaj taslağı bulunamadı')
    return m
  }

  /** Onay ekranının göstereceği her şey: alıcı, amaç, engeller ve doğrulanmamış ifadeler. */
  previewMessage(id: number, body?: string) {
    const m = this.message(id)
    const text = body ?? m.body
    const s = this.settings.get().outreach
    return { ...m, body: text, recipient: this.recipient(m.company_id), gate: this.gate(m.company_id, m.purpose), unverified: unverifiedMentions(text, this.channelsOf(m.company_id), this.today()), testMode: s.testMode, testRecipient: s.testMode ? formatPhone(phoneKey(s.testRecipientPhone)) : null }
  }

  saveMessage(id: number, body: string) {
    if (this.message(id).status !== 'draft') throw new Error('Yalnızca taslak düzenlenebilir')
    if (body.trim().length < 10) throw new Error('Mesaj metni çok kısa')
    this.db.run('UPDATE seller_messages SET body = ? WHERE id = ?', body.trim(), id)
    this.emitChange('sellers')
  }

  /**
   * Kullanıcı alıcıyı, metni ve amacı tek tek onayladıktan sonra WhatsApp'ta sohbeti açar. Göndermez.
   * Onaylanan alıcı ve metin burada yeniden doğrulanır (onay ekranı açıkken kayıt değişmiş olabilir).
   */
  async openMessage(id: number, c: { recipientKey: string; body: string; recipientOk: boolean; textOk: boolean; purposeOk: boolean }): Promise<{ test: boolean }> {
    const m = this.message(id)
    if (m.status !== 'draft') throw new Error('Bu mesaj zaten WhatsApp’ta açıldı')
    if (!c.recipientOk || !c.textOk || !c.purposeOk) throw new Error('Açmadan önce alıcıyı, metni ve gönderim amacını onaylayın')
    if (c.body.trim().length < 10) throw new Error('Mesaj metni çok kısa')
    const g = this.gate(m.company_id, m.purpose)
    if (!g.ok) throw new Error(g.reasons.join(' '))
    const rec = this.recipient(m.company_id)!
    if (rec.key !== c.recipientKey) throw new Error('Alıcı numarası değişmiş. Yeni numarayı kontrol edip tekrar onaylayın.')
    const s = this.settings.get().outreach
    const to = s.testMode ? phoneKey(s.testRecipientPhone) : rec.key
    if (!to) throw new Error('Test modu açık ama test telefonu tanımlı değil (Ayarlar → Mesaj gönderimi)')
    const body = c.body.trim()
    this.db.run('UPDATE seller_messages SET body = ? WHERE id = ?', body, id)
    await this.open(s.whatsappChannel === 'desktop' ? whatsappDesktopUrl(to, body) : clickToChatUrl(to, body))
    if (s.testMode) return { test: true } // test numarasında açıldı; satıcıya yazılmış sayılmaz
    this.db.run("UPDATE seller_messages SET status = 'opened', recipient_key = ?, opened_at = ?, confirmed_by = ? WHERE id = ?", rec.key, nowIso(), this.actor(), id)
    this.companies.log(m.company_id, 'WhatsApp mesajı onaylandı ve açıldı', `${m.purpose === 'first' ? 'İlk temas' : 'Takip'} · ${rec.display} — göndermek kullanıcıya bırakıldı`)
    this.changed()
    return { test: false }
  }

  /** Kullanıcı WhatsApp'taki sonucu bildirir; yalnızca "gönderdim" derse iletişim kurulmuş sayılır. */
  messageResult(id: number, sent: boolean) {
    const m = this.message(id)
    if (m.status !== 'opened') throw new Error('Bu mesaj sonuç bekleyen durumda değil')
    this.db.tx(() => {
      if (!sent) {
        this.db.run("UPDATE seller_messages SET status = 'cancelled' WHERE id = ?", id)
        this.companies.log(m.company_id, 'WhatsApp mesajı gönderilmedi', 'Kullanıcı bildirdi')
        return
      }
      const at = nowIso()
      this.db.run("UPDATE seller_messages SET status = 'sent', sent_at = ? WHERE id = ?", at, id)
      this.db.run("INSERT INTO communication_events(company_id, channel, direction, kind, summary, body, occurred_at) VALUES (?, 'whatsapp', 'out', 'sent', ?, ?, ?)", m.company_id, `${m.purpose === 'first' ? 'İlk temas' : 'Takip'} mesajı (kullanıcı gönderdi)`, m.body, at)
      this.db.run(`UPDATE seller_profiles SET last_contact_at = ?, reply_status = CASE WHEN reply_status = 'none' THEN 'waiting' ELSE reply_status END, updated_at = ${NOW} WHERE company_id = ?`, at, m.company_id)
      this.companies.log(m.company_id, 'WhatsApp mesajı gönderildi', 'Kullanıcı bildirdi')
      this.advance(m.company_id, 'contacted', 'mesaj gönderildi')
    })
    this.changed()
  }

  deleteMessage(id: number) {
    if (this.message(id).status !== 'draft') throw new Error('Yalnızca taslak silinebilir; gönderim geçmişi korunur')
    this.db.run('DELETE FROM seller_messages WHERE id = ?', id)
    this.emitChange('sellers')
  }

  // ---------------- Rapor ----------------
  report() {
    const today = this.today()
    const rows = this.rows()
    const channels = SELLER_CHANNELS.map((d) => {
      const o = { key: d.key, label: d.label, var: 0, var_estimate: 0, bulunamadi: 0, bulunamadi_estimate: 0, dogrulanmadi: 0, arastirilacak: 0, stale: 0 }
      for (const r of rows) {
        const c = r.channels.find((x) => x.channel === d.key)!
        const st = dataState(c, today)
        if (st === 'stale') o.stale++
        if (c.status === 'var') o[st === 'estimate' ? 'var_estimate' : 'var']++
        else if (c.status === 'bulunamadi') o[st === 'estimate' ? 'bulunamadi_estimate' : 'bulunamadi']++
        else o[c.status]++
      }
      return o
    })
    const states = { verified: 0, stale: 0, estimate: 0, unknown: 0 }
    for (const r of rows) for (const c of r.channels) states[dataState(c, today)]++
    const cats = new Map<string, number>()
    for (const r of rows) for (const c of new Set((r.categories ?? '').split(',').map((x) => x.trim()).filter(Boolean))) cats.set(c, (cats.get(c) ?? 0) + 1)
    return {
      total: rows.length,
      opportunities: rows.filter((r) => r.opportunity).length,
      dueFollowups: rows.filter((r) => r.followup_at && r.followup_at.slice(0, 10) <= today && !r.suppressed && r.stage !== 'won' && r.stage !== 'unsuitable').length,
      states, channels,
      stages: SELLER_STAGES.map((s) => ({ key: s.key, label: s.label, n: rows.filter((r) => r.stage === s.key).length })),
      levels: Object.entries(LEVELS).map(([key, l]) => ({ key, label: l.label, n: rows.filter((r) => r.potential.level === key).length })),
      categories: [...cats].map(([k, n]) => ({ k, n })).sort((a, b) => b.n - a.n).slice(0, 12)
    }
  }

  /** Dışa aktarma sayfaları. Her kanal satırında kaynak, son kontrol tarihi ve bilginin güvenilirliği yazılır. */
  exportSheets(kind: 'opportunities' | 'research', f: SellerFilters): { name: string; cols: Column[]; rows: Record<string, unknown>[] }[] {
    const today = this.today()
    const rows = this.list({ ...f, onlyOpportunities: kind === 'opportunities' || f.onlyOpportunities })
    const common = (r: SellerRow) => ({ name: r.name, brand: r.brand, website: r.website, sector: r.sector, categories: r.categories })
    const head: Column[] = [{ key: 'name', header: 'Şirket', width: 30 }, { key: 'brand', header: 'Marka', width: 20 }, { key: 'website', header: 'Web sitesi', width: 28 }, { key: 'sector', header: 'Sektör' }, { key: 'categories', header: 'Ürün kategorileri', width: 28 }]
    const summary = {
      name: kind === 'opportunities' ? 'Fırsatlar' : 'Satıcılar',
      cols: [...head,
        { key: 'stage', header: 'Aşama' }, { key: 'level', header: 'Potansiyel', width: 24 }, { key: 'score', header: 'Puan (doğrulanmış bilgi)', width: 14 }, { key: 'why', header: 'Puan gerekçesi', width: 70 },
        ...SELLER_CHANNELS.flatMap((d) => [{ key: `st_${d.key}`, header: d.label, width: 26 }]),
        { key: 'note', header: 'Fırsat notu', width: 70 }, { key: 'last_checked', header: 'Son kontrol', width: 13 }, { key: 'sources', header: 'Kaynaklar', width: 50 },
        { key: 'phone', header: 'Telefon' }, { key: 'email', header: 'E-posta', width: 26 }, { key: 'dnc', header: 'İletişim durumu', width: 22 }, { key: 'followup', header: 'Takip tarihi', width: 13 }] as Column[],
      rows: rows.map((r) => ({
        ...common(r), stage: stageLabel(r.stage), level: LEVELS[r.potential.level].label, score: r.potential.score,
        why: r.potential.reasons.map((x) => `${x.label} ${x.points}/${x.max}: ${x.note}`).join(' | '),
        ...Object.fromEntries(r.channels.map((c) => [`st_${c.channel}`, `${CHANNEL_STATUSES.find((s) => s.key === c.status)!.label} · ${DATA_STATES[dataState(c, today)].label}`])),
        note: r.note, last_checked: r.last_checked ? trDate(r.last_checked) : 'kontrol yok',
        sources: r.channels.filter((c) => c.source_url).map((c) => c.source_url).join(' '),
        phone: r.phone, email: r.email, dnc: r.suppressed ? 'İLETİŞİM KURMAYIN' : (REPLY_STATUSES.find((x) => x.key === r.reply_status)?.label ?? ''), followup: r.followup_at ? trDate(r.followup_at) : ''
      }))
    }
    const channels = {
      name: 'Kanal araştırması',
      cols: [...head, { key: 'channel', header: 'Kanal' }, { key: 'status', header: 'Durum' }, { key: 'state', header: 'Bilgi güvenilirliği', width: 26 }, { key: 'checked', header: 'Son kontrol', width: 13 }, { key: 'source', header: 'Kaynak', width: 50 }, { key: 'evidence', header: 'Kanıt / not', width: 50 }] as Column[],
      rows: rows.flatMap((r) => r.channels.map((c) => ({ ...common(r), channel: channelDef(c.channel as ChannelKey).label, status: CHANNEL_STATUSES.find((s) => s.key === c.status)!.label, state: DATA_STATES[dataState(c, today)].label, checked: c.checked_at ? trDate(c.checked_at) : 'kontrol yok', source: c.source_url ?? 'kaynak yok', evidence: c.evidence })))
    }
    return kind === 'opportunities' ? [summary, channels] : [channels, summary]
  }
}
