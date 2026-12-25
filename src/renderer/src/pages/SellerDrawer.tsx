// Satıcı kartı: kanal araştırması, bilgiler, fırsat ve puan, danışmanlık, WhatsApp (tek tek onaylı) ve geçmiş.

import { useEffect, useRef, useState } from 'react'
import { Search, Save, ExternalLink, Pencil, Ban, FileSignature, MessageCircle, Plus, UserRound, Check, X, Trash2 } from 'lucide-react'
import { call, useApi } from '../lib/api'
import { useNav } from '../lib/nav'
import { Badge, Btn, Callout, Card, Empty, ErrorBox, Field, Loading, Modal, Tabs, useAction, useConfirm } from '../components/ui'
import { fmtDate, fmtMoney } from '../lib/format'
import {
  CHANNEL_STATUSES, DATA_STATES, FOLLOWUP_GAP_DAYS, LEVELS, MAX_FOLLOWUPS, PURPOSES, REPLY_STATUSES, SELLER_CHANNELS, SELLER_STAGES,
  channelDef, dataState, localDay, stageLabel, validateChannel, type ChannelRecord, type MessagePurpose, type Potential, type SellerStage, type Gap
} from '@shared/sellers'

export interface SellerRow {
  id: number; name: string; brand: string | null; website: string | null; sector: string | null; city: string | null; categories: string | null
  phone: string | null; email: string | null; stage: SellerStage; reply_status: string; followup_at: string | null; last_contact_at: string | null
  needs: string | null; outcome: string | null; offered_service: string | null; research_notes: string | null; suppressed: boolean
  channels: ChannelRecord[]; potential: Potential; opportunity: boolean; note: string; last_checked: string | null
}
interface Gate { ok: boolean; reasons: string[]; warnings: string[]; nextDate: string | null }
interface Msg { id: number; purpose: MessagePurpose; body: string; status: 'draft' | 'opened' | 'sent' | 'cancelled'; created_by: string | null; created_at: string; confirmed_by: string | null; opened_at: string | null; sent_at: string | null }
interface Detail extends SellerRow {
  source_links: string[]; data_origin: string | null; informed_at: string | null; created_by: string | null; created_at: string
  gaps: Gap[]; suggestions: { key: string; reason: string; serviceId: number; name: string; description: string | null }[]
  contacts: { id: number; type: string; value: string; kind: string; label: string | null; source_type: string | null }[]
  permission: { status: string; legal_basis: string | null; evidence: string | null; recorded_at: string } | null
  messages: Msg[]
  events: { id: number; channel: string; direction: string; kind: string; summary: string | null; body: string | null; occurred_at: string }[]
  offers: { id: number; number: string; title: string; status: string; total: number; currency: string; created_at: string }[]
  tasks: { id: number; title: string; status: string; due_at: string | null; assignee: string | null }[]
  activity: { id: number; actor: string; action: string; detail: string | null; created_at: string }[]
  gates: Record<MessagePurpose, Gate>
  recipient: { key: string; display: string; kind: string; mobile: boolean } | null
}

const SHORT: Record<string, string> = { trendyol: 'TY', amazon: 'AMZ', hepsiburada: 'HB', n11: 'n11', pazarama: 'PZR', ciceksepeti: 'ÇS', own_site: 'Site' }
const MARK: Record<string, string> = { var: '✓', bulunamadi: '–', dogrulanmadi: '?', arastirilacak: '·' }
const MSG: Record<Msg['status'], [string, string]> = { draft: ['Taslak', 'neutral'], opened: ['WhatsApp’ta açıldı, sonuç bekliyor', 'warning'], sent: ['Gönderildi (siz bildirdiniz)', 'success'], cancelled: ['Gönderilmedi', 'neutral'] }
const OFFER: Record<string, string> = { draft: 'Taslak', sent: 'Gönderildi', negotiation: 'Müzakere', won: 'Kazanıldı', lost: 'Kaybedildi', expired: 'Süresi doldu' }
const PERM: Record<string, string> = { unknown: 'Bilinmiyor', b2b_legitimate_interest: 'B2B — meşru menfaat değerlendirmesi', opt_in: 'Açık izin (onay) var', opted_out: 'İletişim istemiyor' }
const statusOf = (k: string) => CHANNEL_STATUSES.find((s) => s.key === k)!

/** Kanalların tek bakışta durumu. İşaret + kesik çerçeve kullanılır; anlam yalnızca renge bırakılmaz. */
export function ChannelMarks({ channels }: { channels: ChannelRecord[] }) {
  const today = localDay()
  return (
    <span className="chan-marks">
      {channels.map((c) => {
        const st = dataState(c, today)
        const text = `${channelDef(c.channel).label}: ${statusOf(c.status).label} — ${DATA_STATES[st].label}${c.checked_at ? ` (${fmtDate(c.checked_at)})` : ''}`
        return <span key={c.channel} className={`chan-mark ${c.status} ${st}`} title={text} aria-label={text}>{SHORT[c.channel]} {MARK[c.status]}</span>
      })}
    </span>
  )
}

type Tab = 'channels' | 'info' | 'opportunity' | 'consult' | 'whatsapp' | 'history'

export function SellerDrawer({ id, onClose }: { id: number; onClose: () => void }) {
  const { data: d, error, reload } = useApi<Detail>('sellers:get', { id }, ['sellers', 'companies', 'offers', 'tasks', 'outreach'])
  const [tab, setTab] = useState<Tab>('channels')
  const { run } = useAction()
  const { ask, node } = useConfirm()
  const { openCompany } = useNav()
  if (!d) return <Modal title="Satıcı" onClose={onClose} size="xl">{error ? <ErrorBox error={error} retry={reload} /> : <Loading />}</Modal>
  const lv = LEVELS[d.potential.level]
  return (
    <Modal
      size="xl" onClose={onClose}
      title={<span className="row wrap">{d.brand && d.brand !== d.name ? `${d.brand} (${d.name})` : d.name}<span className={`score-pill badge ${lv.tone}`} title="Danışmanlık potansiyeli">{d.potential.score}</span><Badge tone={lv.tone}>{lv.label}</Badge>{d.suppressed && <Badge tone="danger">Bir daha iletişim kurma</Badge>}</span>}
      sub={[d.categories ?? d.sector, d.city, d.website].filter(Boolean).join(' · ')}
    >
      <div className="row wrap" style={{ marginBottom: 12 }}>
        <select className="select" style={{ width: 200 }} aria-label="Satıcı aşaması" value={d.stage} onChange={(e) => run(() => call('sellers:setStage', { id, stage: e.target.value }), `Aşama: ${stageLabel(e.target.value)}`).then(reload)}>
          {SELLER_STAGES.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
        </select>
        <Btn size="sm" icon={<UserRound />} onClick={() => openCompany(id)}>Müşteri kartı</Btn>
        <div className="spacer" />
        {!d.suppressed && <Btn size="sm" variant="danger" icon={<Ban />} onClick={async () => (await ask('Bir daha iletişim kurulmasın mı?', 'Şirketin telefonu, e-postası ve alan adı ret listesine eklenir; tüm kanallarda mesaj engellenir. Kayıt silinmez.', { danger: true, confirm: 'Ret listesine al' })) && run(() => call('companies:suppress', { id, reason: 'Bir daha iletişim kurma' }), 'Ret listesine alındı').then(reload)}>Bir daha iletişim kurma</Btn>}
      </div>
      <Tabs value={tab} onChange={setTab} items={[
        { key: 'channels', label: 'Kanal araştırması' }, { key: 'info', label: 'Bilgiler' }, { key: 'opportunity', label: 'Fırsat ve puan' }, { key: 'consult', label: 'Danışmanlık' }, { key: 'whatsapp', label: 'WhatsApp' }, { key: 'history', label: 'Geçmiş' }
      ]} />
      {tab === 'channels' && <Channels d={d} reload={reload} />}
      {tab === 'info' && <Info d={d} reload={reload} />}
      {tab === 'opportunity' && <Opportunity d={d} />}
      {tab === 'consult' && <Consult d={d} reload={reload} close={onClose} />}
      {tab === 'whatsapp' && <WhatsApp d={d} reload={reload} />}
      {tab === 'history' && (
        <div className="timeline">
          {d.activity.map((a) => <div key={a.id} className="ev small"><b>{a.action}</b>{a.detail && <> — {a.detail}</>}<div className="tiny muted">{fmtDate(a.created_at, true)} · {a.actor === 'system' ? 'Sistem' : a.actor === 'user' ? 'Kullanıcı' : a.actor}</div></div>)}
        </div>
      )}
      {node}
    </Modal>
  )
}

// ---------------- Kanal araştırması ----------------
type Found = { title: string; url: string }[]
function Channels({ d, reload }: { d: Detail; reload: () => void }) {
  const [edit, setEdit] = useState<string | null>(null)
  const [seen, setSeen] = useState<string | null>(null)
  const [found, setFound] = useState<Record<string, Found>>({})
  const [opened, setOpened] = useState<string[]>([])
  const [searching, setSearching] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const { data: ready } = useApi<boolean>('sellers:finderReady', undefined, ['integrations'])
  const { go } = useNav()
  const live = useRef(true)
  useEffect(() => (live.current = true, () => void (live.current = false)), [])
  const today = localDay()
  // Güncel ve doğrulanmış kanallar yeniden aranmaz; her kanal bir ücretli sorgudur
  const todo = d.channels.filter((c) => c.channel !== 'trendyol' && dataState(c, today) !== 'verified').map((c) => c.channel)
  const findAll = async () => {
    setErr(null)
    setFound({})
    for (const ch of todo) {
      if (!live.current) return
      setSearching(ch)
      try {
        const r = await call<Found>('sellers:findChannel', { id: d.id, channel: ch })
        if (live.current) setFound((x) => ({ ...x, [ch]: r }))
      } catch (e) {
        if (live.current) setErr((e as Error).message)
        break
      }
    }
    if (live.current) setSearching(null)
  }
  return (
    <div className="col" style={{ gap: 12 }}>
      <Callout>Uygulama pazaryerlerini kendisi taramaz. "Ara" düğmesi, sitenin arama sayfasını tarayıcınızda açar; gördüğünüzü siz kaydedersiniz.</Callout>
      <div className="row wrap">
        {ready ? <Btn icon={<Search />} disabled={!!searching || !todo.length} onClick={findAll}>{searching ? `Aranıyor: ${channelDef(searching).label}…` : 'Bağlantıları benim için ara'}</Btn> : <Btn icon={<Search />} onClick={() => go('integrations')}>Otomatik bağlantı araması için anahtar ekle</Btn>}
        <span className="small muted">{ready ? (todo.length ? `${todo.length} arama kullanır. Bulunanlar kaydedilmez; açıp baktıktan sonra siz kaydedersiniz.` : 'Bütün kanallar güncel ve doğrulanmış.') : 'Brave Search ile diğer kanallardaki mağaza bağlantılarını arar.'}</span>
      </div>
      {err && <Callout tone="danger">{err}</Callout>}
      <div className="grid g2">
        {d.channels.map((c) => {
          const def = channelDef(c.channel)
          const st = dataState(c, today)
          return edit === c.channel ? <ChannelForm key={c.channel} d={d} c={seen ? { ...c, status: 'var', certainty: 'verified', source_url: seen, evidence: 'Web aramasıyla bulundu, sayfası açılıp bakıldı.' } : c} close={() => setEdit(null)} saved={() => (setEdit(null), setFound((x) => { const { [c.channel]: _, ...rest } = x; return rest }), reload())} /> : (
            <div key={c.channel} className="card pad col" style={{ gap: 8 }}>
              <div className="row wrap"><b style={{ flex: 1 }}>{def.label}</b><Badge tone={statusOf(c.status).tone}>{statusOf(c.status).label}</Badge>{c.status !== 'arastirilacak' && <Badge tone={DATA_STATES[st].tone}>{DATA_STATES[st].label}</Badge>}</div>
              <div className="small muted">{c.checked_at ? `Kontrol: ${fmtDate(c.checked_at)}` : 'Kontrol tarihi yok'}{c.evidence ? ` · ${c.evidence}` : ''}</div>
              {found[c.channel] && !found[c.channel].length && <div className="small muted">Aramada çıkmadı. Bu, satıcının burada olmadığı anlamına gelmez; "Ara" ile kendiniz de bakın.</div>}
              {found[c.channel]?.map((h) => (
                <div key={h.url} className="find-hit">
                  <div className="small ellipsis" title={h.url}><b>{h.title}</b><div className="tiny muted ellipsis">{h.url}</div></div>
                  {opened.includes(h.url)
                    ? <Btn size="sm" variant="primary" icon={<Check />} onClick={() => (setSeen(h.url), setEdit(c.channel))}>Baktım, bu satıcı</Btn>
                    : <Btn size="sm" icon={<ExternalLink />} onClick={() => (call('shell:openExternal', { url: h.url }), setOpened((o) => [...o, h.url]))}>Aç ve bak</Btn>}
                </div>
              ))}
              <div className="row wrap">
                <SearchBtns d={d} channel={c.channel} />
                {c.source_url && <Btn size="sm" variant="ghost" icon={<ExternalLink />} title={c.source_url} onClick={() => call('shell:openExternal', { url: c.source_url })}>Kaynak</Btn>}
                <div className="spacer" />
                <Btn size="sm" icon={<Pencil />} onClick={() => (setSeen(null), setEdit(c.channel))}>Durumu kaydet</Btn>
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}

function SearchBtns({ d, channel }: { d: Detail; channel: string }) {
  const { run } = useAction()
  const q = d.brand ?? d.name
  return (
    <>
      <Btn size="sm" icon={<Search />} onClick={() => run(() => call('sellers:openSearch', { channel, q, via: 'site' }))}>Ara</Btn>
      {channel !== 'own_site' && <Btn size="sm" variant="ghost" title="Google'da yalnızca bu sitede ara" onClick={() => run(() => call('sellers:openSearch', { channel, q, via: 'google' }))}>Google</Btn>}
    </>
  )
}

function ChannelForm({ d, c, close, saved }: { d: Detail; c: ChannelRecord; close: () => void; saved: () => void }) {
  const [f, setF] = useState<ChannelRecord>({ ...c, checked_at: localDay() })
  const [tried, setTried] = useState(false)
  const { run, busy } = useAction()
  const def = channelDef(c.channel)
  const known = f.status === 'var' || f.status === 'bulunamadi'
  const rec: ChannelRecord = { ...f, certainty: known ? f.certainty : 'estimate', source_url: f.source_url?.trim() || null, checked_at: f.status === 'arastirilacak' ? null : f.checked_at || null, evidence: f.evidence?.trim() || null }
  const errors = validateChannel(rec, localDay())
  const save = async () => {
    setTried(true)
    if (errors.length) return
    if (await run(() => call('sellers:saveChannel', { id: d.id, channel: rec }).then(() => true), `${def.label} kaydedildi`)) saved()
  }
  return (
    <div className="card pad col" style={{ borderColor: 'var(--brand)' }}>
      <div className="row"><b style={{ flex: 1 }}>{def.label}</b><SearchBtns d={d} channel={c.channel} /></div>
      <Field label="Durum" hint={statusOf(f.status).hint}><select className="select" value={f.status} onChange={(e) => setF({ ...f, status: e.target.value as ChannelRecord['status'] })}>{CHANNEL_STATUSES.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}</select></Field>
      {known && (
        <Field label="Bu bilgi ne kadar kesin?">
          <select className="select" aria-label="Kesinlik" value={f.certainty} onChange={(e) => setF({ ...f, certainty: e.target.value as ChannelRecord['certainty'] })}><option value="verified">Doğrulandı — kendim kontrol ettim</option><option value="estimate">Tahmin — emin değilim</option></select>
        </Field>
      )}
      {f.status !== 'arastirilacak' && (
        <>
          <Field label="Kaynak bağlantısı" hint={f.status === 'var' ? 'Mağaza veya ürün sayfası' : 'Aradığınız sayfa'}><input className="input" value={f.source_url ?? ''} onChange={(e) => setF({ ...f, source_url: e.target.value })} placeholder="https://" /></Field>
          <Field label="Kontrol tarihi"><input className="input" type="date" max={localDay()} value={f.checked_at ?? ''} onChange={(e) => setF({ ...f, checked_at: e.target.value })} /></Field>
        </>
      )}
      <Field label="Kısa kanıt / not"><input className="input" value={f.evidence ?? ''} onChange={(e) => setF({ ...f, evidence: e.target.value })} placeholder="ör. mağaza adı ve marka adıyla arandı" /></Field>
      {tried && errors.map((e) => <Callout key={e} tone="danger">{e}</Callout>)}
      <div className="row"><div className="spacer" /><Btn size="sm" onClick={close}>Vazgeç</Btn><Btn size="sm" variant="primary" icon={<Save />} disabled={busy} onClick={save}>Kaydet</Btn></div>
    </div>
  )
}

/** Yalnızca değiştirilen alanlar tutulur: kayıt arkada yenilense de yazılmakta olan metin kaybolmaz. */
function useEdits<K extends string>(d: Detail, reload: () => void) {
  const [e, setE] = useState<Partial<Record<K, string>>>({})
  const { run, busy } = useAction()
  const val = (k: K) => e[k] ?? (((d as unknown as Record<string, unknown>)[k] as string | null) ?? '')
  const bind = (k: K) => ({ value: val(k), onChange: (ev: { target: { value: string } }) => setE((x) => ({ ...x, [k]: ev.target.value })) })
  const save = async (extra: Record<string, unknown> = {}) => {
    const patch: Record<string, unknown> = { ...Object.fromEntries(Object.entries(e).map(([k, v]) => [k, v === '' && k !== 'name' ? null : v])), ...extra }
    if (await run(() => call('sellers:update', { id: d.id, patch }).then(() => true), 'Kaydedildi')) {
      setE({})
      reload()
      return true
    }
    return false
  }
  return { bind, save, busy, dirty: Object.keys(e).length > 0 }
}

// ---------------- Bilgiler ----------------
function Info({ d, reload }: { d: Detail; reload: () => void }) {
  const { bind, save, busy, dirty } = useEdits<'name' | 'brand' | 'website' | 'sector' | 'city' | 'categories' | 'research_notes'>(d, reload)
  const [links, setLinks] = useState<string | null>(null)
  const [c, setC] = useState({ type: 'phone', value: '', kind: 'corporate' })
  const { run } = useAction()
  const doSave = async () => (await save(links != null ? { source_links: links.split(/\s+/).filter(Boolean) } : {})) && setLinks(null)
  return (
    <div className="grid g2" style={{ alignItems: 'start' }}>
      <Card title="Şirket ve ürün" actions={<Btn size="sm" variant="primary" icon={<Save />} disabled={busy || (!dirty && links == null)} onClick={doSave}>Kaydet</Btn>}>
        <div className="col">
          <Field label="Şirket / marka adı *"><input className="input" {...bind('name')} /></Field>
          <Field label="Mağaza veya marka adı"><input className="input" {...bind('brand')} /></Field>
          <Field label="Web sitesi"><input className="input" {...bind('website')} /></Field>
          <div className="grid g2"><Field label="Sektör"><input className="input" {...bind('sector')} /></Field><Field label="Şehir"><input className="input" {...bind('city')} /></Field></div>
          <Field label="Ürün kategorileri" hint="Virgülle ayırın"><input className="input" {...bind('categories')} /></Field>
          <Field label="Araştırma notları"><textarea className="textarea" {...bind('research_notes')} /></Field>
          <Field label="Kaynak bağlantıları" hint="Her satıra bir bağlantı"><textarea className="textarea" style={{ minHeight: 70 }} value={links ?? d.source_links.join('\n')} onChange={(e) => setLinks(e.target.value)} /></Field>
          {links == null && d.source_links.map((l) => <a key={l} href="#" className="small ellipsis" onClick={(e) => (e.preventDefault(), void call('shell:openExternal', { url: l }))}>{l}</a>)}
        </div>
      </Card>
      <div className="col" style={{ gap: 14 }}>
        <Card title="İletişim bilgileri">
          {d.contacts.map((x) => <div key={x.id} className="list-item small"><span style={{ flex: 1, minWidth: 0 }} className="ellipsis">{x.value}</span><Badge>{x.type === 'email' ? 'E-posta' : x.type === 'phone' ? 'Telefon' : x.type === 'whatsapp' ? 'WhatsApp' : x.type}</Badge>{x.kind === 'personal' && <Badge tone="warning">Kişisel</Badge>}<Btn size="sm" variant="ghost" icon={<X />} aria-label={`${x.value} sil`} onClick={() => run(() => call('companies:removeContact', { contactId: x.id }), 'Kaldırıldı').then(reload)} /></div>)}
          {!d.contacts.length && <div className="muted small">Kayıtlı telefon veya e-posta yok.</div>}
          <div className="row wrap" style={{ marginTop: 10 }}>
            <select className="select" style={{ width: 120 }} aria-label="İletişim türü" value={c.type} onChange={(e) => setC({ ...c, type: e.target.value })}><option value="phone">Telefon</option><option value="whatsapp">WhatsApp</option><option value="email">E-posta</option></select>
            <select className="select" style={{ width: 120 }} aria-label="Kurumsal mı kişisel mi" value={c.kind} onChange={(e) => setC({ ...c, kind: e.target.value })}><option value="corporate">Kurumsal</option><option value="personal">Kişisel</option></select>
            <input className="input" style={{ flex: 1, minWidth: 150 }} aria-label="İletişim değeri" placeholder="0532… veya e-posta" value={c.value} onChange={(e) => setC({ ...c, value: e.target.value })} />
            <Btn icon={<Plus />} disabled={c.value.trim().length < 5} onClick={() => run(() => call('companies:addContact', { id: d.id, ...c }).then(() => true), 'Eklendi').then((ok) => ok && (setC({ ...c, value: '' }), reload()))}>Ekle</Btn>
          </div>
        </Card>
        <Privacy d={d} reload={reload} />
      </div>
    </div>
  )
}

function Privacy({ d, reload }: { d: Detail; reload: () => void }) {
  const [p, setP] = useState<{ status: string; basis: string; evidence: string } | null>(null)
  const cur = p ?? { status: d.permission?.status ?? 'unknown', basis: d.permission?.legal_basis ?? '', evidence: d.permission?.evidence ?? '' }
  const { bind, save, busy, dirty } = useEdits<'data_origin' | 'informed_at'>(d, reload)
  const { run } = useAction()
  const submit = async () => {
    if (dirty && !(await save())) return
    if (p && (await run(() => call('outreach:setPermission', { companyId: d.id, channel: 'whatsapp', status: p.status, legalBasis: p.basis || null, evidence: p.evidence || null }).then(() => true), 'İzin kaydedildi'))) (setP(null), reload())
  }
  return (
    <Card title="İzin ve kişisel veri" actions={<Btn size="sm" variant="primary" icon={<Save />} disabled={busy || (!p && !dirty)} onClick={submit}>Kaydet</Btn>}>
      <div className="col">
        <Field label="WhatsApp iletişim izni"><select className="select" value={cur.status} onChange={(e) => setP({ ...cur, status: e.target.value })}>{Object.entries(PERM).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
        <Field label="Dayanak / not"><input className="input" value={cur.basis} onChange={(e) => setP({ ...cur, basis: e.target.value })} placeholder="ör. tacire ilk tanıtım, ret hakkı sunuldu" /></Field>
        <Field label="Kanıt"><input className="input" value={cur.evidence} onChange={(e) => setP({ ...cur, evidence: e.target.value })} placeholder="ör. onay e-postası, form kaydı" /></Field>
        <Field label="İletişim bilgisi nereden alındı?"><input className="input" {...bind('data_origin')} /></Field>
        <Field label="Aydınlatma yapıldığı tarih"><input className="input" type="date" {...bind('informed_at')} /></Field>
        <div className="tiny muted">Bu alanlar kararınızı belgelemek içindir; KVKK veya ticari ileti kurallarına uygunluğu garanti etmez. Emin olmadığınızda hukuk danışmanınıza sorun.</div>
      </div>
    </Card>
  )
}

// ---------------- Fırsat ----------------
function Opportunity({ d }: { d: Detail }) {
  const p = d.potential
  return (
    <div className="grid g2" style={{ alignItems: 'start' }}>
      <Card title={`Danışmanlık potansiyeli: ${p.score} / 100`}>
        <div className="col">
          {p.level === 'research' && <Callout tone="warn">Henüz yeterli doğrulanmış bilgi yok ({p.verifiedCount} / {SELLER_CHANNELS.length} kanal). Bu puanla karar vermeden önce kanalları kontrol edin.</Callout>}
          {p.reasons.map((r) => (
            <div key={r.label}>
              <div className="row small"><span style={{ flex: 1 }}>{r.label}</span><b>{r.points}</b><span className="muted">/ {r.max}</span></div>
              <div className="progress" style={{ margin: '4px 0' }}><i style={{ width: `${(r.points / r.max) * 100}%` }} /></div>
              <div className="tiny muted">{r.note}</div>
            </div>
          ))}
          {p.possible > 0 && <div className="small muted">Bilinmeyen kanallar kontrol edilirse puan en fazla {p.possible} artabilir. Bu miktar puana eklenmedi.</div>}
          <div className="tiny faint">Puan yalnızca doğrulanmış bilgiden hesaplanır; satıcının bütçesini veya satın alma isteğini göstermez.</div>
        </div>
      </Card>
      <Card title="Fırsat notu">
        <div className="col">
          {d.gaps.filter((g) => g.kind !== 'unchecked').map((g) => <div key={g.channel} className="row small" style={{ alignItems: 'flex-start' }}><Badge tone={DATA_STATES[g.state].tone}>{DATA_STATES[g.state].label}</Badge><span>{g.note}</span></div>)}
          {!d.gaps.length && <div className="small">{d.note}</div>}
          {d.gaps.some((g) => g.kind === 'unchecked') && <div className="small muted">Henüz bakılmadı: {d.gaps.filter((g) => g.kind === 'unchecked').map((g) => g.label).join(', ')}.</div>}
        </div>
      </Card>
    </div>
  )
}

// ---------------- Danışmanlık ----------------
function Consult({ d, reload, close }: { d: Detail; reload: () => void; close: () => void }) {
  const { bind, save, busy, dirty } = useEdits<'needs' | 'offered_service' | 'followup_at' | 'outcome' | 'reply_status'>(d, reload)
  const { data: services } = useApi<{ id: number; name: string; price: number | null; currency: string }[]>('services:list', undefined, ['offers'])
  const [pick, setPick] = useState<number[] | null>(null)
  const chosen = pick ?? d.suggestions.map((s) => s.serviceId)
  const [task, setTask] = useState({ title: '', due: '' })
  const { run, busy: acting } = useAction()
  const { go } = useNav()
  const toggle = (id: number) => setPick(chosen.includes(id) ? chosen.filter((x) => x !== id) : [...chosen, id])
  const list = [...(services ?? [])].sort((a, b) => Number(d.suggestions.some((s) => s.serviceId === b.id)) - Number(d.suggestions.some((s) => s.serviceId === a.id)))
  return (
    <div className="grid g2" style={{ alignItems: 'start' }}>
      <div className="col" style={{ gap: 14 }}>
        <Card title="Görüşme bilgileri" actions={<Btn size="sm" variant="primary" icon={<Save />} disabled={busy || !dirty} onClick={() => save()}>Kaydet</Btn>}>
          <div className="col">
            <Field label="İhtiyaçlar"><textarea className="textarea" style={{ minHeight: 70 }} {...bind('needs')} /></Field>
            <Field label="Sunulan hizmet"><input className="input" {...bind('offered_service')} /></Field>
            <div className="grid g2">
              <Field label="Takip tarihi" hint="O gün 09.00’da hatırlatılır"><input className="input" type="date" {...bind('followup_at')} /></Field>
              <Field label="Yanıt durumu"><select className="select" {...bind('reply_status')}>{REPLY_STATUSES.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}</select></Field>
            </div>
            <Field label="Sonuç"><textarea className="textarea" style={{ minHeight: 60 }} {...bind('outcome')} /></Field>
          </div>
        </Card>
        <ContactLog d={d} reload={reload} />
      </div>
      <div className="col" style={{ gap: 14 }}>
        <Card title="Hizmet önerisi ve teklif" actions={<Btn size="sm" variant="ghost" onClick={() => (close(), go('offers', { tab: 'catalog' }))}>Hizmetleri düzenle</Btn>}>
          <div className="col">
            {!services ? <Loading /> : list.map((s) => {
              const sug = d.suggestions.find((x) => x.serviceId === s.id)
              return (
                <label key={s.id} className="check small">
                  <input type="checkbox" checked={chosen.includes(s.id)} onChange={() => toggle(s.id)} />
                  <span>{s.name} <span className="muted">· {s.price != null ? fmtMoney(s.price, s.currency) : 'fiyat girilmedi'}</span>{sug && <div className="tiny" style={{ color: 'var(--brand-600)' }}>Öneri: {sug.reason}</div>}</span>
                </label>
              )
            })}
            <Btn variant="primary" icon={<FileSignature />} disabled={!chosen.length || acting} onClick={async () => { const oid = await run(() => call<number>('sellers:createOffer', { id: d.id, serviceIds: chosen }), 'Teklif taslağı hazır'); if (oid) (close(), go('offers', { offerId: oid })) }}>Teklif taslağı oluştur</Btn>
            <div className="tiny muted">Fiyatı girilmemiş hizmet 0 gelir; fiyatlar tamamlanmadan teklif "gönderildi" yapılamaz.</div>
            {d.offers.map((o) => <button key={o.id} className="am-item" onClick={() => (close(), go('offers', { offerId: o.id }))}><b>{o.title}</b><span className="muted">{OFFER[o.status] ?? o.status} · {fmtMoney(o.total, o.currency)} · {fmtDate(o.created_at)}</span></button>)}
          </div>
        </Card>
        <Card title="Görev ve hatırlatmalar">
          {d.tasks.map((t) => (
            <div key={t.id} className="list-item small">
              <span style={{ flex: 1 }}>{t.status === 'done' || t.status === 'cancelled' ? <s className="muted">{t.title}</s> : t.title}<span className="muted">{t.due_at ? ` · ${fmtDate(t.due_at)}` : ''}</span></span>
              {t.status !== 'done' && t.status !== 'cancelled' && <Btn size="sm" icon={<Check />} onClick={() => run(() => call('tasks:save', { id: t.id, title: t.title, status: 'done' }), 'Tamamlandı').then(reload)}>Bitti</Btn>}
            </div>
          ))}
          <div className="row wrap" style={{ marginTop: 10 }}>
            <input className="input" style={{ flex: 1, minWidth: 160 }} aria-label="Yeni görev" placeholder="Yeni görev" value={task.title} onChange={(e) => setTask({ ...task, title: e.target.value })} />
            <input className="input" style={{ width: 150 }} type="date" aria-label="Görev tarihi" value={task.due} onChange={(e) => setTask({ ...task, due: e.target.value })} />
            <Btn icon={<Plus />} disabled={task.title.trim().length < 2} onClick={() => run(() => call('tasks:save', { title: task.title.trim(), companyId: d.id, dueAt: task.due || null, remindAt: task.due ? `${task.due}T09:00` : null }).then(() => true), task.due ? 'Görev eklendi, 09.00’da hatırlatılacak' : 'Görev eklendi').then((ok) => ok && (setTask({ title: '', due: '' }), reload()))}>Ekle</Btn>
          </div>
        </Card>
      </div>
    </div>
  )
}

const CH: Record<string, string> = { phone: 'Telefon', whatsapp: 'WhatsApp', email: 'E-posta', meeting: 'Toplantı' }
function ContactLog({ d, reload }: { d: Detail; reload: () => void }) {
  const EMPTY = { channel: 'phone', direction: 'out', summary: '', replyStatus: '', optOut: false }
  const [f, setF] = useState(EMPTY)
  const { run, busy } = useAction()
  return (
    <Card title="Görüşme geçmişi">
      <div className="col">
        <div className="grid g2">
          <Field label="Kanal"><select className="select" value={f.channel} onChange={(e) => setF({ ...f, channel: e.target.value })}>{Object.entries(CH).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
          <Field label="Yön"><select className="select" value={f.direction} onChange={(e) => setF({ ...f, direction: e.target.value })}><option value="out">Biz ulaştık</option><option value="in">Satıcı yanıt verdi</option><option value="note">Yalnızca not</option></select></Field>
        </div>
        <Field label="Görüşme özeti"><textarea className="textarea" style={{ minHeight: 60 }} maxLength={300} value={f.summary} onChange={(e) => setF({ ...f, summary: e.target.value })} /></Field>
        {f.direction === 'in' && (
          <>
            <Field label="Yanıt nasıldı?"><select className="select" value={f.replyStatus} onChange={(e) => setF({ ...f, replyStatus: e.target.value })}><option value="">Belirsiz</option><option value="positive">Olumlu</option><option value="negative">İlgilenmiyor</option></select></Field>
            <label className="check small"><input type="checkbox" checked={f.optOut} onChange={(e) => setF({ ...f, optOut: e.target.checked })} />Bir daha iletişim istemiyor (ret listesine alınır)</label>
          </>
        )}
        <Btn variant="primary" icon={<Plus />} disabled={busy || f.summary.trim().length < 2} onClick={() => run(() => call('sellers:logContact', { id: d.id, contact: { ...f, replyStatus: f.direction === 'in' && f.replyStatus ? f.replyStatus : null, optOut: f.direction === 'in' && f.optOut } }).then(() => true), 'Görüşme kaydedildi').then((ok) => ok && (setF(EMPTY), reload()))}>Görüşmeyi kaydet</Btn>
        <div>{d.events.map((e) => <div key={e.id} className="list-item small" style={{ alignItems: 'flex-start' }}><Badge tone={e.direction === 'in' ? 'success' : 'neutral'}>{CH[e.channel] ?? e.channel}</Badge><span style={{ flex: 1 }}>{e.summary}<div className="tiny muted">{fmtDate(e.occurred_at, true)} · {e.direction === 'in' ? 'satıcıdan' : e.direction === 'out' ? 'bizden' : 'not'}</div></span></div>)}</div>
        {!d.events.length && <div className="muted small">Henüz görüşme kaydı yok.</div>}
      </div>
    </Card>
  )
}

// ---------------- WhatsApp ----------------
function WhatsApp({ d, reload }: { d: Detail; reload: () => void }) {
  const [open, setOpen] = useState<number | null>(null)
  const { run, busy } = useAction()
  const create = async (purpose: MessagePurpose) => {
    const id = await run(() => call<number>('sellers:draft', { id: d.id, purpose }))
    if (id) (setOpen(id), reload())
  }
  return (
    <div className="col" style={{ gap: 14 }}>
      <Callout>WhatsApp Business bağlantısı yok; uygulama satıcılara mesaj <b>göndermez</b>. Onayladığınız metin WhatsApp'ta açılır, göndermek size aittir. Toplu gönderim bu ekranda bilerek yoktur.</Callout>
      <div className="grid g3" style={{ alignItems: 'start' }}>
        <Card title="Alıcı ve tercih">
          <div className="col small">
            <div>Numara: <b>{d.recipient?.display ?? 'kayıtlı değil'}</b>{d.recipient?.kind === 'personal' && <> <Badge tone="warning">Kişisel</Badge></>}</div>
            <div>İzin: <b>{PERM[d.permission?.status ?? 'unknown']}</b></div>
            <div>Son iletişim: <b>{d.last_contact_at ? fmtDate(d.last_contact_at, true) : 'yok'}</b></div>
            <div>Yanıt: <b>{REPLY_STATUSES.find((r) => r.key === d.reply_status)?.label}</b></div>
          </div>
        </Card>
        {PURPOSES.map((p) => {
          const g = d.gates[p.key]
          return (
            <Card key={p.key} title={p.key === 'first' ? 'İlk temas mesajı' : 'Takip mesajı'}>
              <div className="col">
                {g.reasons.map((r) => <div key={r} className="small muted">• {r}</div>)}
                {g.ok && <div className="small muted">{p.key === 'first' ? 'Kısa tanıtım; yalnızca doğrulanmış kanal bilgisi kullanılır.' : `Yanıt gelmezse en fazla ${MAX_FOLLOWUPS} takip, en az ${FOLLOWUP_GAP_DAYS} gün arayla.`}</div>}
                <Btn variant="primary" icon={<MessageCircle />} disabled={!g.ok || busy} onClick={() => create(p.key)}>Taslak hazırla</Btn>
              </div>
            </Card>
          )
        })}
      </div>
      <Card title="Mesajlar">
        {!d.messages.length && <Empty title="Henüz mesaj yok" />}
        {d.messages.map((m) => (
          <div key={m.id} className="list-item" style={{ alignItems: 'flex-start', flexWrap: 'wrap' }}>
            <div style={{ flex: 1, minWidth: 220 }}>
              <div className="row wrap"><Badge>{PURPOSES.find((p) => p.key === m.purpose)?.label}</Badge><Badge tone={MSG[m.status][1]}>{MSG[m.status][0]}</Badge></div>
              <div className="small pre" style={{ marginTop: 6 }}>{m.body}</div>
              <div className="tiny muted">{fmtDate(m.sent_at ?? m.opened_at ?? m.created_at, true)}{m.confirmed_by ? ` · onaylayan: ${m.confirmed_by}` : m.created_by ? ` · hazırlayan: ${m.created_by}` : ''}</div>
            </div>
            {m.status === 'draft' && <><Btn size="sm" variant="primary" onClick={() => setOpen(m.id)}>Kontrol et ve aç</Btn><Btn size="sm" variant="ghost" icon={<Trash2 />} aria-label="Taslağı sil" onClick={() => run(() => call('sellers:deleteMessage', { messageId: m.id }), 'Taslak silindi').then(reload)} /></>}
            {m.status === 'opened' && <><Btn size="sm" variant="primary" icon={<Check />} onClick={() => run(() => call('sellers:messageResult', { messageId: m.id, sent: true }), 'Gönderildi olarak kaydedildi').then(reload)}>Gönderdim</Btn><Btn size="sm" onClick={() => run(() => call('sellers:messageResult', { messageId: m.id, sent: false }), 'Gönderilmedi olarak kaydedildi').then(reload)}>Göndermedim</Btn></>}
          </div>
        ))}
      </Card>
      {open != null && <ConfirmMessage id={open} name={d.brand ?? d.name} onClose={() => (setOpen(null), reload())} />}
    </div>
  )
}

interface Preview { id: number; purpose: MessagePurpose; body: string; recipient: Detail['recipient']; gate: Gate; unverified: string[]; testMode: boolean; testRecipient: string | null }
function ConfirmMessage({ id, name, onClose }: { id: number; name: string; onClose: () => void }) {
  const [body, setBody] = useState<string | null>(null)
  const [q, setQ] = useState<string | undefined>(undefined)
  const { data: p, error } = useApi<Preview>('sellers:previewMessage', { messageId: id, body: q }, ['sellers', 'companies'])
  const [ok, setOk] = useState({ recipientOk: false, textOk: false, purposeOk: false })
  const { run, busy } = useAction()
  // Metin değişince doğrulanmamış ifade kontrolü yeniden yapılır
  useEffect(() => {
    if (body == null) return
    const t = setTimeout(() => setQ(body), 400)
    return () => clearTimeout(t)
  }, [body])
  if (!p) return <Modal title="Mesajı kontrol edin" onClose={onClose}>{error ? <ErrorBox error={error} /> : <Loading />}</Modal>
  const text = body ?? p.body
  const all = ok.recipientOk && ok.textOk && ok.purposeOk
  const purpose = PURPOSES.find((x) => x.key === p.purpose)!.label
  const openIt = async () => {
    const r = await run(() => call<{ test: boolean }>('sellers:openMessage', { messageId: id, recipientKey: p.recipient?.key ?? '', body: text, ...ok }), (x) => (x.test ? 'Test numarasında açıldı; satıcıya yazılmış sayılmadı' : 'WhatsApp açıldı. Gönderdikten sonra sonucu işaretleyin'))
    if (r) onClose()
  }
  return (
    <Modal title="Mesajı kontrol edin" sub="Üç kutuyu da işaretlemeden WhatsApp açılmaz." onClose={onClose} footer={<><Btn disabled={busy || body == null} onClick={() => run(() => call('sellers:saveMessage', { messageId: id, body: text }).then(() => true), 'Taslak kaydedildi').then((r) => r && onClose())}>Taslak olarak sakla</Btn><Btn variant="primary" icon={<MessageCircle />} disabled={!all || !p.gate.ok || busy || text.trim().length < 10} onClick={openIt}>WhatsApp'ta aç</Btn></>}>
      <div className="col" style={{ gap: 12 }}>
        {p.testMode && <Callout tone="warn">Test modu açık: mesaj satıcıya değil, test numaranıza ({p.testRecipient || 'tanımlı değil'}) açılır.</Callout>}
        {p.gate.reasons.map((r) => <Callout key={r} tone="danger">{r}</Callout>)}
        {p.gate.warnings.map((r) => <Callout key={r} tone="warn">{r}</Callout>)}
        <Field label="Mesaj metni"><textarea className="textarea" style={{ minHeight: 190 }} maxLength={4000} value={text} onChange={(e) => (setBody(e.target.value), setOk({ ...ok, textOk: false }))} /></Field>
        {p.unverified.length > 0 && <Callout tone="warn">Metinde güncel olarak doğrulanmamış kanal var: <b>{p.unverified.join(', ')}</b>. Önce kanalı kontrol edin veya bu ifadeyi çıkarın.</Callout>}
        <label className="check"><input type="checkbox" checked={ok.recipientOk} onChange={(e) => setOk({ ...ok, recipientOk: e.target.checked })} /><span>Alıcı doğru: <b>{name}</b>, {p.recipient?.display ?? 'numara yok'}</span></label>
        <label className="check"><input type="checkbox" checked={ok.textOk} onChange={(e) => setOk({ ...ok, textOk: e.target.checked })} /><span>Metni okudum, bilgiler doğru</span></label>
        <label className="check"><input type="checkbox" checked={ok.purposeOk} onChange={(e) => setOk({ ...ok, purposeOk: e.target.checked })} /><span>Amaç: <b>{purpose}</b> — pazaryeri danışmanlığı için bu kişiye yazmak istiyorum</span></label>
      </div>
    </Modal>
  )
}
