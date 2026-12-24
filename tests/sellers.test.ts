// Pazaryeri satıcıları: puanlama, fırsat, mesaj kuralları (saf) + servis (kayıt, tekrar, birleştirme, huni, WhatsApp onayı, dışa aktarma)
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import ExcelJS from 'exceljs'
import { Db } from '../src/main/database/db'
import { MIGRATIONS } from '../src/main/database/migrations'
import { CompanyService } from '../src/main/services/companies'
import { OfferService } from '../src/main/services/offers'
import { SellerService } from '../src/main/services/sellers'
import { SettingsService } from '../src/main/services/settings'
import { SecretStore } from '../src/main/security/secrets'
import { OutreachService } from '../src/main/outreach/outreach-service'
import { FileStore } from '../src/main/files/folders'
import { writeCsv, writeXlsx } from '../src/main/services/exports'
import {
  channelGaps, contactGate, dataState, isOpportunity, opportunityNote, sellerMessage, sellerPotential, suggestServices, unverifiedMentions, validateChannel,
  type ChannelKey, type ChannelRecord, type ChannelStatus, type GateInput
} from '../src/shared/sellers'

const T = '2026-12-24'
const ch = (channel: ChannelKey, status: ChannelStatus, o: Partial<ChannelRecord> = {}): ChannelRecord => ({ channel, status, certainty: 'verified', source_url: 'https://ornek.example/x', checked_at: '2026-12-20', evidence: null, ...o })
const est = { certainty: 'estimate' as const, checked_at: null }

describe('satıcı kuralları', () => {
  it('bilgi durumu: tahmin ve tarihsiz kayıt doğrulanmış sayılmaz, 90 günden eskisi eskidir', () => {
    expect(dataState(ch('amazon', 'var'), T)).toBe('verified')
    expect(dataState(ch('amazon', 'var', { certainty: 'estimate' }), T)).toBe('estimate')
    expect(dataState(ch('amazon', 'var', { checked_at: null }), T)).toBe('estimate')
    expect(dataState(ch('amazon', 'var', { checked_at: '2026-09-25' }), T)).toBe('verified')
    expect(dataState(ch('amazon', 'var', { checked_at: '2026-09-24' }), T)).toBe('stale')
    expect(dataState(ch('amazon', 'dogrulanmadi'), T)).toBe('estimate')
    expect(dataState(undefined, T)).toBe('unknown')
  })

  it('kanal doğrulaması: kaynak, tarih ve doğru site gerekir', () => {
    const ok = ch('amazon', 'var', { source_url: 'https://www.amazon.com.tr/s?me=A1' })
    expect(validateChannel(ok, T)).toEqual([])
    expect(validateChannel({ ...ok, source_url: null }, T)[0]).toMatch(/bağlantısı gerekli/)
    expect(validateChannel({ ...ok, source_url: 'https://www.trendyol.com/x' }, T)[0]).toMatch(/Amazon Türkiye adresi değil/)
    expect(validateChannel({ ...ok, source_url: 'https://sahte-amazon.com.tr/x' }, T)[0]).toMatch(/adresi değil/)
    expect(validateChannel({ ...ok, source_url: 'javascript:alert(1)' }, T)[0]).toMatch(/geçerli bir adres/)
    expect(validateChannel({ ...ok, checked_at: '2026-12-25' }, T)[0]).toMatch(/gelecekte/)
    expect(validateChannel(ch('n11', 'bulunamadi', { source_url: null, evidence: null }), T)[0]).toMatch(/arama bağlantısı/)
    expect(validateChannel(ch('n11', 'bulunamadi', { source_url: null, evidence: 'Mağaza adıyla arandı' }), T)).toEqual([])
  })

  it('puan: bilinmeyen ve tahmin puan getirmez, nedeni yazılır', () => {
    const base = { categories: null, needs: null, hasPhone: false, hasEmail: false, stage: 'to_research', suppressed: false }
    const none = sellerPotential({ ...base, channels: [] }, T)
    expect(none.score).toBe(0)
    expect(none.level).toBe('research')
    const guess = sellerPotential({ ...base, channels: [ch('trendyol', 'var', est), ch('amazon', 'bulunamadi', est), ch('hepsiburada', 'dogrulanmadi', est)] }, T)
    expect(guess.score).toBe(0)
    expect(guess.possible).toBe(60)
    expect(guess.reasons[1].note).toMatch(/Bilinmiyor, puana katılmadı: Amazon/)
    const real = sellerPotential({ ...base, hasPhone: true, hasEmail: true, categories: 'Tekstil', channels: [ch('trendyol', 'var'), ch('amazon', 'bulunamadi'), ch('hepsiburada', 'bulunamadi'), ch('n11', 'var')] }, T)
    expect(real.score).toBe(20 + 20 + 10 + 15 + 5)
    expect(real.level).toBe('high')
    expect(real.score).toBe(real.reasons.reduce((s, r) => s + r.points, 0))
    const stale = sellerPotential({ ...base, channels: [ch('trendyol', 'var', { checked_at: '2026-01-01' }), ch('amazon', 'bulunamadi', { checked_at: '2026-01-01' })] }, T)
    expect(stale.score).toBe(15)
    expect(stale.level).toBe('research')
    expect(sellerPotential({ ...base, suppressed: true, channels: [] }, T).level).toBe('out')
  })

  it('fırsat ve not: doğrulanamayan kanal kesin yok diye yazılmaz', () => {
    const c = [ch('trendyol', 'var'), ch('amazon', 'dogrulanmadi', est), ch('hepsiburada', 'bulunamadi')]
    expect(isOpportunity(c, 'to_research', false, T)).toBe(true)
    expect(isOpportunity(c, 'won', false, T)).toBe(false)
    expect(isOpportunity(c, 'ready', true, T)).toBe(false)
    expect(isOpportunity([ch('trendyol', 'var')], 'to_research', false, T)).toBe(false) // başka kanala hiç bakılmadı
    expect(isOpportunity([ch('amazon', 'bulunamadi')], 'to_research', false, T)).toBe(false) // Trendyol'da yok
    const note = opportunityNote(c, T)
    expect(note).toContain('Amazon Türkiye varlığı doğrulanamadı; ürün ve kategori araştırması gerekiyor.')
    expect(note).toContain('Hepsiburada: 20.12.2026 kontrolünde bulunamadı')
    expect(note).toContain('Henüz bakılmadı: n11, Pazarama, ÇiçekSepeti, Kendi sitesi.')
    expect(channelGaps([ch('n11', 'var')], T).some((g) => g.channel === 'n11')).toBe(false)
    expect(suggestServices(c, T).map((s) => s.key)).toEqual(['mp_audit', 'mp_expansion'])
  })

  it('mesaj: yalnızca güncel doğrulanmış bilgi geçer, ret seçeneği hep vardır', () => {
    const p = { purpose: 'first' as const, company: 'Pamuk Ev', brand: 'UCA Medya', today: T }
    const guess = sellerMessage({ ...p, channels: [ch('trendyol', 'var', est), ch('amazon', 'bulunamadi', est), ch('n11', 'bulunamadi', { checked_at: '2026-01-01' })] })
    expect(guess).not.toMatch(/Trendyol|Amazon|n11|rastlamadık/)
    expect(guess).toMatch(/bir daha mesaj göndermeyiz/)
    const real = sellerMessage({ ...p, channels: [ch('trendyol', 'var'), ch('amazon', 'bulunamadi'), ch('n11', 'bulunamadi'), ch('pazarama', 'bulunamadi')] })
    expect(real).toContain("Pamuk Ev mağazanızı Trendyol'da inceledik.")
    expect(real).toContain("Amazon Türkiye'de ve n11'de mağazanıza rastlamadık; gözümüzden kaçmış olabilir.")
    expect(real.length).toBeLessThan(450)
    expect(sellerMessage({ ...p, purpose: 'followup', channels: [] })).toMatch(/bir daha mesaj göndermeyiz/)
    expect(unverifiedMentions('Hepsiburada ve Amazon mağazanız yok', [ch('amazon', 'bulunamadi')], T)).toEqual(['Hepsiburada'])
  })

  it('iletişim kapısı: izin, ret, takip sayısı ve bekleme süresi', () => {
    const g: GateInput = { purpose: 'first', suppressed: false, permission: 'b2b_legitimate_interest', contactKind: 'corporate', hasRecipient: true, isMobile: true, stage: 'ready', replyStatus: 'none', sentCount: 0, lastContactAt: null, today: T }
    expect(contactGate(g).ok).toBe(true)
    expect(contactGate({ ...g, permission: null }).reasons[0]).toMatch(/iletişim izninin/)
    expect(contactGate({ ...g, permission: 'unknown' }).ok).toBe(false)
    expect(contactGate({ ...g, suppressed: true }).ok).toBe(false)
    expect(contactGate({ ...g, contactKind: 'personal' }).ok).toBe(false)
    expect(contactGate({ ...g, contactKind: 'personal', permission: 'opt_in' }).ok).toBe(true)
    expect(contactGate({ ...g, sentCount: 1 }).ok).toBe(false)
    const f: GateInput = { ...g, purpose: 'followup', sentCount: 1, replyStatus: 'waiting', lastContactAt: '2026-12-20T09:00:00Z' }
    const early = contactGate(f)
    expect(early.ok).toBe(false)
    expect(early.nextDate).toBe('2026-12-27')
    expect(contactGate({ ...f, today: '2026-12-27' }).ok).toBe(true)
    expect(contactGate({ ...f, today: '2027-02-01', sentCount: 3 }).reasons[0]).toMatch(/2 takip/)
    expect(contactGate({ ...f, today: '2027-02-01', replyStatus: 'negative' }).ok).toBe(false)
    expect(contactGate({ ...g, purpose: 'followup' }).ok).toBe(false)
  })
})

describe('satıcı servisi', () => {
  let dir: string, db: Db, cs: CompanyService, offers: OfferService, settings: SettingsService, sel: SellerService, opened: string[], today: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'uca-seller-'))
    db = new Db(join(dir, 's.sqlite'))
    db.migrate()
    const files = new FileStore(db, () => dir)
    cs = new CompanyService(db, files)
    settings = new SettingsService(db)
    offers = new OfferService(db, files, cs, settings, () => undefined)
    opened = []
    today = new Date().toISOString().slice(0, 10)
    sel = new SellerService(db, cs, offers, settings, () => undefined, async (u) => void opened.push(u), () => today)
    settings.update({ outreach: { ...settings.get().outreach, testMode: false } })
  })
  afterEach(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const TY = 'https://www.trendyol.com/magaza/pamuk-ev-m-12345'
  const make = (o = {}) => sel.create({ name: 'Pamuk Ev Tekstil', brand: 'Pamuk Ev', phone: '0532 111 22 33', trendyolUrl: TY, categories: 'Ev tekstili, Havlu', ...o })
  const permit = (id: number) => db.run("INSERT INTO outreach_permissions(company_id, channel, status, legal_basis) VALUES (?, 'whatsapp', 'b2b_legitimate_interest', 'Tacir')", id)
  const ok = { recipientKey: '905321112233', recipientOk: true, textOk: true, purposeOk: true }

  it('kayıt: Trendyol bağlantısı doğrulanmış, web sitesi doğrulanmamış başlar; hatalı girdi reddedilir', () => {
    const id = make({ website: 'pamukev.com.tr' })
    const d = sel.detail(id)
    expect(dataState(d.channels.find((c) => c.channel === 'trendyol'), today)).toBe('verified')
    expect(d.channels.find((c) => c.channel === 'own_site')!.status).toBe('dogrulanmadi')
    expect(d.channels.find((c) => c.channel === 'amazon')!.status).toBe('arastirilacak')
    expect(d.channels.length).toBe(7)
    expect(() => sel.create({ name: 'X' })).toThrow(/adı gerekli/)
    expect(() => sel.create({ name: 'Yeni', website: 'https://www.amazon.com.tr/x' })).toThrow(/kendi sitesini/)
    expect(() => sel.create({ name: 'Yeni', trendyolUrl: 'https://n11.com/x' })).toThrow(/Trendyol adresi değil/)
    expect(() => sel.create({ name: 'Yeni', phone: '12' })).toThrow(/Telefon/)
    expect(() => sel.create({ name: 'Yeni', sourceLinks: ['abc'] })).toThrow(/Kaynak bağlantısı/)
    expect(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM companies')!.n).toBe(1)
  })

  it('tekrar: aynı mağaza/telefon engellenir, yalnızca marka benzerliği onaya düşer; havuzdaki şirkete profil eklenir', () => {
    const id = make()
    expect(() => sel.create({ name: 'Başka Ad AŞ', trendyolUrl: `${TY}?sst=0` })).toThrow(/aynı Trendyol mağazası/)
    expect(() => sel.create({ name: 'Başka Ad AŞ', phone: '+90 532 111 22 33' })).toThrow(/aynı telefon/)
    const other = sel.create({ name: 'Pamuk Ev' })
    expect(db.get('SELECT 1 FROM match_candidates WHERE company_id = ? AND candidate_id = ?', id, other)).toBeTruthy()
    const pool = cs.create({ name: 'Havuz Ltd', city: 'Bursa', source: 'manual' } as never)
    expect(sel.findSimilar({ name: 'Havuz Ltd' })[0]).toMatchObject({ id: pool, seller: 0 })
    sel.create({ name: 'Havuz Ltd', companyId: pool, city: 'İzmir', sector: 'Tekstil' })
    expect(sel.detail(pool)).toMatchObject({ city: 'Bursa', sector: 'Tekstil' })
    expect(() => sel.create({ name: 'Havuz Ltd', companyId: pool })).toThrow(/zaten var/)
  })

  it('birleştirme: kanalda doğrulanmış olan kazanır, mesaj ve metinler taşınır, ret kararı kaybolmaz', () => {
    const a = make({ researchNotes: 'A notu' })
    const b = sel.create({ name: 'Pamuk Ev Mağazası', categories: 'Havlu, Nevresim', researchNotes: 'B notu' })
    sel.saveChannel(a, ch('amazon', 'bulunamadi', { certainty: 'estimate', checked_at: today }))
    sel.saveChannel(b, ch('amazon', 'var', { source_url: 'https://www.amazon.com.tr/x', checked_at: today }))
    sel.saveChannel(b, ch('n11', 'bulunamadi', { checked_at: today }))
    sel.setStage(b, 'meeting')
    db.run("INSERT INTO seller_messages(company_id, purpose, body) VALUES (?, 'first', 'x')", b)
    db.run("INSERT INTO outreach_permissions(company_id, channel, status) VALUES (?, 'whatsapp', 'opted_out')", b)
    cs.merge(a, b)
    const d = sel.detail(a)
    expect(d.categories).toBe('Ev tekstili, Havlu, Nevresim')
    expect(d.research_notes).toBe('A notu\nB notu')
    expect(d.stage).toBe('meeting')
    expect(d.channels.find((c) => c.channel === 'amazon')!.status).toBe('var')
    expect(d.channels.find((c) => c.channel === 'n11')!.status).toBe('bulunamadi')
    expect(d.messages.length).toBe(1)
    expect(d.suppressed).toBe(true)
    expect(sel.list().length).toBe(1)
    expect(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM seller_profiles')!.n).toBe(1)
  })

  it('süzme ve fırsat listesi', () => {
    const a = make()
    const b = sel.create({ name: 'Kuzey Oyuncak', categories: 'Oyuncak' })
    sel.saveChannel(a, ch('amazon', 'bulunamadi', { checked_at: today }))
    expect(sel.list({ onlyOpportunities: true }).map((r) => r.id)).toEqual([a])
    expect(sel.list({ q: 'pamuk' }).length).toBe(1)
    expect(sel.list({ category: 'oyuncak' })[0].id).toBe(b)
    expect(sel.list({ channel: 'amazon', channelStatus: 'bulunamadi' }).map((r) => r.id)).toEqual([a])
    expect(sel.list({ researched: 'never' }).map((r) => r.id)).toEqual([b])
    expect(sel.list({ level: 'research' }).length).toBe(2)
    cs.archive([a], true)
    expect(sel.list().map((r) => r.id)).toEqual([b])
  })

  it('huni: müşteri havuzunda yalnızca ileri gider, geçmişe kim yaptığı yazılır; teklif gönderilince ilerler', () => {
    cs.actorName = () => 'Ayşe'
    const id = make()
    sel.setStage(id, 'meeting')
    expect(db.get<{ stage_key: string }>('SELECT stage_key FROM companies WHERE id = ?', id)!.stage_key).toBe('meeting')
    sel.setStage(id, 'contacted')
    expect(db.get<{ stage_key: string }>('SELECT stage_key FROM companies WHERE id = ?', id)!.stage_key).toBe('meeting')
    expect(sel.detail(id).activity[0]).toMatchObject({ actor: 'Ayşe', action: 'Satıcı aşaması değişti', detail: 'Görüşme planlandı → İletişim kuruldu' })
    sel.onOfferSaved(id, 'draft')
    expect(sel.detail(id).stage).toBe('contacted')
    sel.onOfferSaved(id, 'sent')
    expect(sel.detail(id).stage).toBe('offer_sent')
  })

  it('takip tarihi tek hatırlatma görevi oluşturur; görüşme kaydı ve ret', () => {
    const id = make()
    sel.update(id, { followup_at: '2027-01-05', needs: 'Amazon' })
    sel.update(id, { followup_at: '2027-01-08' })
    const t = db.all<{ due_at: string; status: string }>("SELECT due_at, status FROM tasks WHERE company_id = ? AND kind = 'seller_followup'", id)
    expect(t.map((x) => ({ ...x }))).toEqual([{ due_at: '2027-01-08', status: 'open' }])
    sel.update(id, { followup_at: null })
    expect(db.get<{ status: string }>("SELECT status FROM tasks WHERE company_id = ? AND kind = 'seller_followup'", id)!.status).toBe('cancelled')
    expect(() => sel.logContact(id, { channel: 'phone', direction: 'out', summary: 'x', occurredAt: '2099-01-01' })).toThrow(/gelecekte/)
    sel.logContact(id, { channel: 'phone', direction: 'in', summary: 'Aradı, bilgi istedi', replyStatus: 'positive' })
    expect(sel.detail(id)).toMatchObject({ stage: 'replied', reply_status: 'positive' })
    sel.logContact(id, { channel: 'whatsapp', direction: 'in', summary: 'Yazmayın', optOut: true })
    expect(sel.detail(id).suppressed).toBe(true)
    expect(sel.gate(id, 'first').ok).toBe(false)
  })

  it('WhatsApp: izin yokken taslak yok; onaysız açılmaz; açmak gönderildi sayılmaz; takip bekler', async () => {
    const id = make()
    expect(() => sel.draftMessage(id, 'first')).toThrow(/iletişim izninin/)
    permit(id)
    const m = sel.draftMessage(id, 'first')
    expect(sel.draftMessage(id, 'first')).toBe(m) // taslak birikmez
    const body = sel.previewMessage(m).body
    await expect(sel.openMessage(m, { ...ok, body, textOk: false })).rejects.toThrow(/onaylayın/)
    await expect(sel.openMessage(m, { ...ok, body, recipientKey: '905000000000' })).rejects.toThrow(/değişmiş/)
    expect(opened).toEqual([])
    await sel.openMessage(m, { ...ok, body })
    expect(opened.length).toBe(1)
    expect(decodeURIComponent(opened[0])).toContain('905321112233')
    expect(sel.detail(id)).toMatchObject({ stage: 'to_research', reply_status: 'none' })
    await expect(sel.openMessage(m, { ...ok, body })).rejects.toThrow(/zaten/)
    expect(sel.gate(id, 'first').ok).toBe(false) // sonuç işaretlenmese de ikinci ilk temas yazılmaz
    sel.messageResult(m, true)
    expect(sel.detail(id)).toMatchObject({ stage: 'contacted', reply_status: 'waiting' })
    expect(sel.gate(id, 'followup').reasons[0]).toMatch(/en az 7 gün/)
    today = new Date(Date.now() + 8 * 86400000).toISOString().slice(0, 10)
    expect(sel.gate(id, 'followup').ok).toBe(true)
    expect(() => sel.deleteMessage(m)).toThrow(/geçmişi korunur/)
  })

  it('test modunda satıcı numarası açılmaz ve yazılmış sayılmaz', async () => {
    const id = make()
    permit(id)
    settings.update({ outreach: { ...settings.get().outreach, testMode: true, testRecipientPhone: '0555 000 11 22' } })
    const m = sel.draftMessage(id, 'first')
    expect(await sel.openMessage(m, { ...ok, body: 'Deneme metni burada' })).toEqual({ test: true })
    expect(opened[0]).toContain('905550001122')
    expect(opened[0]).not.toContain('905321112233')
    expect(sel.detail(id).messages[0].status).toBe('draft')
  })

  it('satıcılar toplu/otomatik WhatsApp kuyruğuna alınamaz', () => {
    const cipher = { available: () => true, encrypt: (s: string) => Buffer.from(s), decrypt: (b: Buffer) => b.toString() }
    const out = new OutreachService(db, cs, settings, new SecretStore(db, cipher), new FileStore(db, () => dir), () => null, () => undefined)
    settings.update({ outreach: { ...settings.get().outreach, whatsappChannel: 'desktop' } })
    const id = make()
    permit(id)
    const d = db.run("INSERT INTO outreach_drafts(company_id, channel, body, generator, status) VALUES (?, 'whatsapp', 'x', 'manual', 'approved')", id).lastInsertRowid
    const q = out.enqueue([d])
    expect(q.queued).toBe(0)
    expect(q.skipped[0].reasons.join()).toMatch(/tek tek onaylanır/)
    db.run('DELETE FROM seller_profiles WHERE company_id = ?', id)
    expect(out.enqueue([d]).queued).toBe(1) // satıcı olmayan kayıtlarda eski davranış aynen sürer
  })

  it('teklif taslağı: fiyat uydurulmaz, yalnızca doğrulanmış bilgi yazılır', () => {
    const id = make()
    sel.saveChannel(id, ch('amazon', 'bulunamadi', { checked_at: today }))
    sel.saveChannel(id, ch('n11', 'var', { certainty: 'estimate' }))
    const s = sel.detail(id).suggestions
    expect(s.map((x) => x.key)).toEqual(['mp_audit', 'mp_amazon'])
    const o = offers.get(sel.createOffer(id, s.map((x) => x.serviceId))) as unknown as { status: string; total: number; analysis_summary: string }
    expect(o).toMatchObject({ status: 'draft', total: 0 })
    expect(o.analysis_summary).toMatch(/Amazon Türkiye: yaptığımız aramada rastlanmadı/)
    expect(o.analysis_summary).not.toMatch(/n11/)
  })

  it('rapor ve dışa aktarma: kaynak, tarih ve güvenilirlik yazılır', async () => {
    const id = make()
    sel.saveChannel(id, ch('amazon', 'bulunamadi', { source_url: 'https://www.amazon.com.tr/s?k=pamuk', checked_at: today, evidence: '=HYPERLINK("x")' }))
    db.run("UPDATE seller_channels SET checked_at = '2025-01-01' WHERE channel = 'trendyol'")
    const r = sel.report()
    expect(r.total).toBe(1)
    expect(r.states).toEqual({ verified: 1, stale: 1, estimate: 0, unknown: 5 })
    expect(r.channels.find((c) => c.key === 'trendyol')).toMatchObject({ var: 1, stale: 1 })
    const sheets = sel.exportSheets('research', {})
    expect(sheets[0].rows.length).toBe(7)
    const csv = join(dir, 'a.csv'), xlsx = join(dir, 'a.xlsx')
    writeCsv(csv, sheets[0].cols, sheets[0].rows)
    const text = readFileSync(csv, 'utf8')
    expect(text).toContain('Eski – yeniden kontrol;01.01.2025')
    expect(text).toContain('kaynak yok')
    expect(text).not.toMatch(/;"?=HYPERLINK/)
    await writeXlsx(xlsx, sheets)
    const wb = new ExcelJS.Workbook()
    await wb.xlsx.readFile(xlsx)
    expect(wb.worksheets.map((w) => [w.name, w.rowCount])).toEqual([['Kanal araştırması', 8], ['Satıcılar', 2]])
  })

  it('v4 veritabanı v5e geçer: müşteriler korunur, hizmetler eklenir, özelleştirilmiş katalog ezilmez', () => {
    const file = join(dir, 'v4.sqlite')
    const old = new Db(file)
    for (const m of MIGRATIONS.filter((x) => x.version <= 4)) old.raw.exec(m.sql)
    old.raw.exec('PRAGMA user_version = 4')
    old.run("INSERT INTO stages(key, label, position) VALUES ('new', 'Yeni', 0)")
    old.run("INSERT INTO companies(name, name_key, source) VALUES ('Eski Müşteri', 'eski musteri', 'manual')")
    old.run("INSERT INTO services(key, name, price, position) VALUES ('ecommerce', 'Benim hizmetim', 9000, 0)")
    expect(old.migrate()).toBe(old.latestVersion())
    expect(old.lastPreMigrationBackup).toBeTruthy()
    expect(old.get<{ n: number }>('SELECT COUNT(*) AS n FROM companies')!.n).toBe(1)
    expect(old.get<{ price: number }>("SELECT price FROM services WHERE key = 'ecommerce'")!.price).toBe(9000)
    expect(old.all("SELECT 1 FROM services WHERE key LIKE 'mp_%' AND price IS NULL AND uid = 'sv-' || key").length).toBe(5)
    old.close()
  })
})
