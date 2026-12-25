// Pazaryeri Satıcıları: araştırma listesi, fırsatlar, satış hunisi ve rapor. Kayıt ayrıntısı SellerDrawer'dadır.

import { useEffect, useMemo, useState } from 'react'
import { Store, Plus, Search, Download, Target, CalendarClock, ShieldCheck, FilterX } from 'lucide-react'
import { call, useApi } from '../lib/api'
import { useNav } from '../lib/nav'
import { Badge, Btn, Callout, Card, Empty, ErrorBox, Field, Loading, Modal, Stat, Tabs, useAction, useConfirm } from '../components/ui'
import { DataTable, type Col } from '../components/DataTable'
import { SellerFinder } from './SellerFinder'
import { ChannelMarks, SellerDrawer, type SellerRow } from './SellerDrawer'
import { fmtDate } from '../lib/format'
import type { PageProps } from '../lib/page'
import { CHANNEL_STATUSES, DATA_STATES, LEVELS, REPLY_STATUSES, SELLER_CHANNELS, SELLER_STAGES, STALE_DAYS, localDay, stageLabel, type SellerStage } from '@shared/sellers'

type Tab = 'list' | 'opportunities' | 'funnel' | 'report'
interface Filters { q: string; category: string; stage: string; level: string; channel: string; channelStatus: string; researched: string }
const NO_FILTER: Filters = { q: '', category: '', stage: '', level: '', channel: '', channelStatus: '', researched: '' }
interface Similar { id: number; name: string; city: string | null; domain: string | null; brand: string | null; seller: number; reason: string; certain: boolean }

/** Dar pencerede tablo yerine kart listesi gösterilir */
function useNarrow() {
  const [n, setN] = useState(() => window.matchMedia('(max-width: 900px)').matches)
  useEffect(() => {
    const m = window.matchMedia('(max-width: 900px)')
    const h = () => setN(m.matches)
    m.addEventListener('change', h)
    return () => m.removeEventListener('change', h)
  }, [])
  return n
}

export default function Sellers({ params }: PageProps) {
  const [tab, setTab] = useState<Tab>('list')
  const [f, setF] = useState<Filters>(NO_FILTER)
  const [open, setOpen] = useState<number | null>((params.open as number) ?? null)
  const [adding, setAdding] = useState<{ companyId?: number; name?: string } | null>(params.new ? { companyId: params.companyId as number | undefined, name: params.name as string | undefined } : null)
  const [finding, setFinding] = useState(false)
  const filters = useMemo(() => ({ ...f, onlyOpportunities: tab === 'opportunities' }), [f, tab])
  const { data: rows, error, reload } = useApi<SellerRow[]>('sellers:list', filters, ['sellers', 'companies'])
  const { data: report } = useApi<Report>('sellers:report', undefined, ['sellers', 'companies'])
  const { run, busy } = useAction()
  const exportFile = (kind: 'opportunities' | 'research', format: 'csv' | 'xlsx') => run(() => call<string | null>('sellers:export', { kind, format, filters: f }), (p) => (p ? `Kaydedildi: ${p}` : 'İptal edildi'))
  const filtered = Object.values(f).some(Boolean)

  return (
    <div className="col" style={{ gap: 16 }}>
      <div className="page-head">
        <div>
          <h1>Pazaryeri Satıcıları</h1>
          <p>Trendyol satıcılarının hangi kanallarda olduğunu araştırın, boşlukları fırsata çevirin. Doğrulanmamış bilgi puana ve mesajlara girmez.</p>
        </div>
        <div className="actions">
          <Btn icon={<Plus />} onClick={() => setAdding({})}>Yeni satıcı</Btn>
          <Btn variant="primary" icon={<Search />} onClick={() => setFinding(true)}>Satıcı bul</Btn>
        </div>
      </div>
      <Tabs value={tab} onChange={setTab} items={[
        { key: 'list', label: `Satıcılar${report ? ` (${report.total})` : ''}` }, { key: 'opportunities', label: `Fırsatlar${report ? ` (${report.opportunities})` : ''}` }, { key: 'funnel', label: 'Satış hunisi' }, { key: 'report', label: 'Rapor' }
      ]} />
      {tab !== 'report' && <FilterBar f={f} setF={setF} filtered={filtered} />}
      {tab === 'opportunities' && <Callout>Trendyol'da bulunan, ama başka en az bir kanalda varlığı doğrulanamayan satıcılar, puana göre sıralı. Hiçbir kanalına bakılmamış satıcılar burada görünmez.</Callout>}
      {error && <ErrorBox error={error} retry={reload} />}
      {tab === 'report' ? (report ? <ReportView r={report} onExport={exportFile} busy={busy} /> : <Loading />) : !rows ? !error && <Loading /> : tab === 'funnel' ? (
        <Funnel rows={rows} onOpen={setOpen} reload={reload} />
      ) : (
        <SellerList
          rows={rows} opportunities={tab === 'opportunities'} onOpen={setOpen}
          toolbar={<><Btn size="sm" icon={<Download />} disabled={busy || !rows.length} onClick={() => exportFile(tab === 'opportunities' ? 'opportunities' : 'research', 'xlsx')}>Excel</Btn><Btn size="sm" icon={<Download />} disabled={busy || !rows.length} onClick={() => exportFile(tab === 'opportunities' ? 'opportunities' : 'research', 'csv')}>CSV</Btn></>}
          empty={filtered ? <Empty title="Bu filtrelere uyan kayıt yok" action={<Btn icon={<FilterX />} onClick={() => setF(NO_FILTER)}>Filtreleri temizle</Btn>} />
            : tab === 'opportunities' ? <Empty title="Henüz fırsat yok">Bir satıcının Trendyol'da olduğunu, sonra diğer kanallardaki durumunu kaydettiğinizde fırsatlar burada sıralanır.</Empty>
              : <Empty title="Henüz satıcı kaydı yok" action={<div className="row"><Btn variant="primary" icon={<Search />} onClick={() => setFinding(true)}>Kategoriyle satıcı bul</Btn><Btn icon={<Plus />} onClick={() => setAdding({})}>Kendim ekleyeyim</Btn></div>}>Kategori yazarak Trendyol mağazalarını arayın veya bildiğiniz bir satıcıyı ekleyin.</Empty>}
        />
      )}
      {finding && <SellerFinder onClose={() => setFinding(false)} onOpen={(id) => (setFinding(false), setOpen(id))} />}
      {adding && <AddSeller initial={adding} onClose={() => setAdding(null)} onOpen={(id) => (setAdding(null), setOpen(id))} />}
      {open != null && <SellerDrawer id={open} onClose={() => setOpen(null)} />}
    </div>
  )
}

function FilterBar({ f, setF, filtered }: { f: Filters; setF: (f: Filters) => void; filtered: boolean }) {
  const sel = (k: keyof Filters, label: string, items: readonly { key: string; label: string }[]) => (
    <select className="select" aria-label={label} value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })}>
      <option value="">{label}: tümü</option>
      {items.map((i) => <option key={i.key} value={i.key}>{i.label}</option>)}
    </select>
  )
  return (
    <div className="filter-bar">
      <div className="search"><Search /><input aria-label="Satıcı ara" placeholder="Satıcı, marka, site, telefon…" value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} /></div>
      <input className="input" aria-label="Kategori filtresi" placeholder="Kategori veya sektör" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })} />
      {sel('channel', 'Kanal', SELLER_CHANNELS)}
      {sel('channelStatus', 'Kanal durumu', CHANNEL_STATUSES)}
      {sel('level', 'Potansiyel', Object.entries(LEVELS).map(([key, l]) => ({ key, label: l.label })))}
      {sel('stage', 'Aşama', SELLER_STAGES)}
      {sel('researched', 'Araştırma', [{ key: 'fresh', label: `Güncel (son ${STALE_DAYS} gün)` }, { key: 'stale', label: 'Eskimiş kontrol var' }, { key: 'never', label: 'Hiç kontrol edilmedi' }])}
      {filtered && <Btn size="sm" variant="ghost" icon={<FilterX />} onClick={() => setF(NO_FILTER)}>Temizle</Btn>}
    </div>
  )
}

const Score = ({ r }: { r: SellerRow }) => (
  <span className="row" style={{ gap: 6 }} title={r.potential.reasons.map((x) => `${x.label}: ${x.points}/${x.max} — ${x.note}`).join('\n')}>
    <span className={`score-pill badge ${LEVELS[r.potential.level].tone}`}>{r.potential.score}</span>
    <span className="tiny muted">{LEVELS[r.potential.level].label}</span>
  </span>
)

function SellerList({ rows, opportunities, onOpen, toolbar, empty }: { rows: SellerRow[]; opportunities: boolean; onOpen: (id: number) => void; toolbar: React.ReactNode; empty: React.ReactNode }) {
  const narrow = useNarrow()
  const today = localDay()
  const cols: Col<SellerRow>[] = [
    { key: 'name', header: 'Satıcı', width: 220, render: (r) => <><b>{r.name}</b>{r.suppressed && <> <Badge tone="danger">İletişim yok</Badge></>}<div className="tiny muted ellipsis">{[r.brand !== r.name && r.brand, r.city].filter(Boolean).join(' · ')}</div></> },
    { key: 'channels', header: 'Kanallar', width: 258, render: (r) => <ChannelMarks channels={r.channels} />, sortValue: (r) => r.channels.filter((c) => c.status === 'var').length },
    { key: 'score', header: 'Potansiyel', width: 210, render: (r) => <Score r={r} />, sortValue: (r) => r.potential.score },
    ...(opportunities ? [{ key: 'note', header: 'Fırsat notu', width: 380, wrap: true, render: (r: SellerRow) => <span className="small pre">{r.note}</span> }] : []),
    { key: 'categories', header: 'Kategori', width: 160, render: (r) => r.categories ?? r.sector ?? <span className="faint">—</span>, sortValue: (r) => r.categories ?? r.sector },
    { key: 'stage', header: 'Aşama', width: 160, render: (r) => <Badge tone={SELLER_STAGES.find((s) => s.key === r.stage)?.color}>{stageLabel(r.stage)}</Badge> },
    { key: 'last_checked', header: 'Son kontrol', width: 120, render: (r) => (r.last_checked ? fmtDate(r.last_checked) : <span className="faint">yok</span>) },
    { key: 'followup_at', header: 'Takip', width: 120, render: (r) => (r.followup_at ? <span className={r.followup_at.slice(0, 10) < today ? 'danger-text' : ''}>{fmtDate(r.followup_at)}</span> : <span className="faint">—</span>) },
    { key: 'reply_status', header: 'Yanıt', width: 150, hidden: true, render: (r) => REPLY_STATUSES.find((x) => x.key === r.reply_status)?.label }
  ]
  if (!narrow) return <Card pad={false}><DataTable id={opportunities ? 'seller-opps' : 'sellers'} cols={cols} rows={rows} onRowClick={(r) => onOpen(r.id)} toolbar={<div className="row">{toolbar}</div>} empty={empty} height="calc(100vh - 380px)" /></Card>
  return (
    <div className="col">
      <div className="row">{toolbar}<div className="spacer" /><span className="muted small">{rows.length} kayıt</span></div>
      {!rows.length && empty}
      {rows.map((r) => (
        <button key={r.id} className="card seller-card" onClick={() => onOpen(r.id)}>
          <span className="row"><b style={{ flex: 1 }}>{r.name}</b><Badge tone={SELLER_STAGES.find((s) => s.key === r.stage)?.color}>{stageLabel(r.stage)}</Badge></span>
          <span className="tiny muted">{[r.categories ?? r.sector, r.city, r.last_checked ? `kontrol ${fmtDate(r.last_checked)}` : 'kontrol edilmedi'].filter(Boolean).join(' · ')}</span>
          <ChannelMarks channels={r.channels} />
          <Score r={r} />
          {opportunities && <span className="small pre">{r.note}</span>}
        </button>
      ))}
    </div>
  )
}

function Funnel({ rows, onOpen, reload }: { rows: SellerRow[]; onOpen: (id: number) => void; reload: () => void }) {
  const { run } = useAction()
  const { ask, node } = useConfirm()
  const [drag, setDrag] = useState<number | null>(null)
  const [over, setOver] = useState<string | null>(null)
  const today = localDay()
  const move = async (id: number | null, stage: SellerStage) => {
    setOver(null)
    setDrag(null)
    const r = rows.find((x) => x.id === id)
    if (!r || r.stage === stage) return
    if (stage === 'won' && !(await ask('Müşteri oldu olarak işaretlensin mi?', `${r.name} fırsat listesinden çıkar; Müşteri Havuzu’ndaki aşaması da güncellenir.`))) return
    await run(() => call('sellers:setStage', { id: r.id, stage }), `${r.name} → ${stageLabel(stage)}`)
    reload()
  }
  return (
    <div className="kanban">
      {SELLER_STAGES.map((s) => {
        const list = rows.filter((r) => r.stage === s.key)
        return (
          <div key={s.key} className={`kanban-col${over === s.key ? ' over' : ''}`} onDragOver={(e) => (e.preventDefault(), setOver(s.key))} onDragLeave={() => setOver((o) => (o === s.key ? null : o))} onDrop={(e) => (e.preventDefault(), void move(drag, s.key))}>
            <div className="kanban-head"><Badge tone={s.color} dot>{s.label}</Badge><span className="muted small">{list.length}</span></div>
            <div className="kanban-list">
              {list.slice(0, 150).map((r) => (
                <div key={r.id} className="kanban-card" draggable onDragStart={() => setDrag(r.id)} onDragEnd={() => setDrag(null)} onClick={() => onOpen(r.id)}>
                  <div className="row" style={{ gap: 6 }}><b className="small" style={{ flex: 1, minWidth: 0 }}>{r.name}</b><span className={`badge ${LEVELS[r.potential.level].tone}`} title={LEVELS[r.potential.level].label}>{r.potential.score}</span></div>
                  <ChannelMarks channels={r.channels} />
                  {r.reply_status !== 'none' && <div className="tiny muted">{REPLY_STATUSES.find((x) => x.key === r.reply_status)?.label}</div>}
                  {r.followup_at && <div className={`tiny ${r.followup_at.slice(0, 10) < today ? 'danger-text' : 'muted'}`}>Takip: {fmtDate(r.followup_at)}</div>}
                  <select className="select stage-pick" aria-label={`${r.name} aşaması`} value={r.stage} onClick={(e) => e.stopPropagation()} onChange={(e) => void move(r.id, e.target.value as SellerStage)}>
                    {SELLER_STAGES.map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}
                  </select>
                </div>
              ))}
              {!list.length && <div className="tiny faint" style={{ padding: 6 }}>Kayıt yok</div>}
              {list.length > 150 && <div className="tiny muted" style={{ padding: 6 }}>+{list.length - 150} kayıt daha; filtre kullanın</div>}
            </div>
          </div>
        )
      })}
      {node}
    </div>
  )
}

// ---------------- Rapor ----------------
interface Report {
  total: number; opportunities: number; dueFollowups: number
  states: Record<keyof typeof DATA_STATES, number>
  channels: { key: string; label: string; var: number; var_estimate: number; bulunamadi: number; bulunamadi_estimate: number; dogrulanmadi: number; arastirilacak: number; stale: number }[]
  stages: { key: string; label: string; n: number }[]
  levels: { key: string; label: string; n: number }[]
  categories: { k: string; n: number }[]
}
const SEG = [
  { k: 'var', label: 'Var (doğrulandı)', cls: 'ok' }, { k: 'var_estimate', label: 'Var (tahmin)', cls: 'ok est' }, { k: 'bulunamadi', label: 'Bulunamadı (kontrol edildi)', cls: 'gap' },
  { k: 'bulunamadi_estimate', label: 'Bulunamadı (tahmin)', cls: 'gap est' }, { k: 'dogrulanmadi', label: 'Doğrulanmadı', cls: 'maybe' }, { k: 'arastirilacak', label: 'Araştırılacak', cls: 'none' }
] as const

function Rows({ items, total }: { items: { k: string; n: number }[]; total: number }) {
  if (!items.length) return <div className="muted small">Veri yok.</div>
  return <div className="col" style={{ gap: 8 }}>{items.map((i) => <div key={i.k}><div className="row small"><span style={{ flex: 1 }}>{i.k}</span><b>{i.n}</b></div><div className="progress"><i style={{ width: `${total ? (i.n / total) * 100 : 0}%` }} /></div></div>)}</div>
}

function ReportView({ r, onExport, busy }: { r: Report; onExport: (k: 'opportunities' | 'research', f: 'csv' | 'xlsx') => void; busy: boolean }) {
  if (!r.total) return <Empty title="Rapor için kayıt yok">Satıcı ekledikçe kanal dağılımı ve araştırma durumu burada özetlenir.</Empty>
  const cells = r.total * SELLER_CHANNELS.length
  return (
    <div className="col" style={{ gap: 16 }}>
      <div className="grid g4">
        <Stat label="Satıcı" value={r.total} icon={<Store />} />
        <Stat label="Fırsat" value={r.opportunities} icon={<Target />} accent />
        <Stat label="Günü gelen takip" value={r.dueFollowups} icon={<CalendarClock />} />
        <Stat label="Doğrulanmış kanal bilgisi" value={`%${Math.round((r.states.verified / cells) * 100)}`} sub={`${r.states.verified} güncel · ${r.states.stale} eski · ${r.states.estimate} tahmin · ${r.states.unknown} bakılmadı`} icon={<ShieldCheck />} />
      </div>
      <Card title="Kanal dağılımı">
        <div className="col" style={{ gap: 12 }}>
          <div className="row wrap small">{SEG.map((s) => <span key={s.k} className="row" style={{ gap: 6 }}><i className={`chan-key ${s.cls}`} />{s.label}</span>)}</div>
          {r.channels.map((c) => (
            <div key={c.key} className="chan-row">
              <b className="small">{c.label}</b>
              <div className="chan-bar" role="img" aria-label={`${c.label}: ${SEG.map((s) => `${s.label} ${c[s.k]}`).join(', ')}`}>
                {SEG.filter((s) => c[s.k] > 0).map((s) => <i key={s.k} className={s.cls} style={{ flexGrow: c[s.k] }} title={`${s.label}: ${c[s.k]}`}>{c[s.k]}</i>)}
              </div>
              <span className="tiny muted">{c.stale ? `${c.stale} eski kontrol` : ''}</span>
            </div>
          ))}
          <div className="tiny muted">{STALE_DAYS} günden eski kontroller "eski" sayılır ve yeniden bakılması önerilir.</div>
        </div>
      </Card>
      <div className="grid g3" style={{ alignItems: 'start' }}>
        <Card title="Satış hunisi"><Rows items={r.stages.map((s) => ({ k: s.label, n: s.n }))} total={r.total} /></Card>
        <Card title="Danışmanlık potansiyeli"><Rows items={r.levels.map((s) => ({ k: s.label, n: s.n }))} total={r.total} /></Card>
        <Card title="Ürün kategorileri"><Rows items={r.categories} total={r.total} /></Card>
      </div>
      <Card title="Dışa aktar">
        <div className="col">
          <div className="muted small">Her kanal satırında kaynak bağlantısı, son kontrol tarihi ve bilginin doğrulanmış, tahmin veya eski olduğu yazılır. Dosyada telefon ve e-posta bulunur; paylaşırken dikkat edin.</div>
          <div className="row wrap">
            <Btn icon={<Download />} disabled={busy} onClick={() => onExport('research', 'xlsx')}>Araştırma sonuçları (Excel)</Btn>
            <Btn icon={<Download />} disabled={busy} onClick={() => onExport('research', 'csv')}>Araştırma sonuçları (CSV)</Btn>
            <Btn icon={<Download />} disabled={busy || !r.opportunities} onClick={() => onExport('opportunities', 'xlsx')}>Fırsat listesi (Excel)</Btn>
            <Btn icon={<Download />} disabled={busy || !r.opportunities} onClick={() => onExport('opportunities', 'csv')}>Fırsat listesi (CSV)</Btn>
          </div>
        </div>
      </Card>
    </div>
  )
}

// ---------------- Yeni kayıt ----------------
export function AddSeller({ initial, onClose, onOpen, onSaved }: { initial: { companyId?: number; name?: string; trendyolUrl?: string; categories?: string }; onClose: () => void; onOpen: (id: number) => void; onSaved?: (id: number) => void }) {
  const [f, setF] = useState({ name: initial.name ?? '', brand: '', trendyolUrl: initial.trendyolUrl ?? '', website: '', sector: '', categories: initial.categories ?? '', city: '', phone: '', email: '', sourceLinks: '', researchNotes: '', dataOrigin: '' })
  const [companyId, setCompanyId] = useState(initial.companyId)
  const [similar, setSimilar] = useState<Similar[]>([])
  const [err, setErr] = useState<string | null>(null)
  const { run, busy } = useAction()
  const { go } = useNav()
  const key = JSON.stringify([f.name, f.brand, f.trendyolUrl, f.website, f.phone, f.email, f.city])
  useEffect(() => {
    if (companyId || f.name.trim().length < 2) return setSimilar([])
    let live = true
    const t = setTimeout(() => {
      call<Similar[]>('sellers:similar', { name: f.name, brand: f.brand, trendyolUrl: f.trendyolUrl, website: f.website, phone: f.phone, email: f.email, city: f.city }).then((r) => live && setSimilar(r)).catch(() => undefined)
    }, 400)
    return () => { live = false; clearTimeout(t) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, companyId])
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value })
  const submit = async () => {
    setErr(null)
    if (f.name.trim().length < 2) return setErr('Şirket veya marka adı gerekli.')
    const id = await run(async () => {
      try {
        return await call<number>('sellers:create', { ...f, companyId, sourceLinks: f.sourceLinks.split(/\s+/).filter(Boolean) })
      } catch (e) {
        setErr((e as Error).message)
        throw e
      }
    }, 'Satıcı kaydedildi')
    if (id) (onSaved ?? onOpen)(id)
  }
  const block = similar.some((s) => s.certain)
  return (
    <Modal title="Yeni satıcı" sub="Yalnızca ad zorunlu. Diğer bilgileri araştırdıkça ekleyebilirsiniz." onClose={onClose} size="wide" footer={<><Btn onClick={onClose}>Vazgeç</Btn><Btn variant="primary" disabled={busy || block} onClick={submit}>{onSaved ? 'Kaydet' : 'Kaydet ve araştırmaya başla'}</Btn></>}>
      <div className="col" style={{ gap: 14 }}>
        {err && <Callout tone="danger">{err}</Callout>}
        {companyId && <Callout tone="brand">Satıcı bilgileri, Müşteri Havuzu'ndaki <b>{f.name}</b> kaydına eklenecek. Oradaki dolu bilgiler değişmez.</Callout>}
        {similar.length > 0 && (
          <Callout tone="warn">
            <b>{block ? 'Bu satıcı zaten kayıtlı görünüyor' : 'Benzer kayıtlar var'}</b>
            {similar.map((s) => (
              <div key={s.id} className="row wrap" style={{ marginTop: 6 }}>
                <span>{s.name}{s.city ? ` · ${s.city}` : ''} <span className="muted">({s.reason})</span></span>
                {s.seller ? <Btn size="sm" onClick={() => onOpen(s.id)}>Kaydı aç</Btn> : <Btn size="sm" onClick={() => (setCompanyId(s.id), setF({ ...f, name: s.name }))}>Bu kayda ekle</Btn>}
              </div>
            ))}
            {!block && <div className="small" style={{ marginTop: 6 }}>Farklı bir satıcıysa kaydedebilirsiniz; çift, <a href="#" onClick={(e) => (e.preventDefault(), go('companies'))}>Müşteri Havuzu</a>'nda birleştirme onayına düşer.</div>}
          </Callout>
        )}
        <div className="grid g2">
          <Field label="Şirket / marka adı *"><input className="input" autoFocus disabled={!!companyId} value={f.name} onChange={set('name')} /></Field>
          <Field label="Mağaza veya marka adı (farklıysa)"><input className="input" value={f.brand} onChange={set('brand')} /></Field>
          <Field label="Trendyol mağaza bağlantısı" hint="Yazarsanız Trendyol “Var, doğrulandı” olarak kaydedilir; önce mağazayı açıp kontrol edin."><input className="input" placeholder="https://www.trendyol.com/magaza/…" value={f.trendyolUrl} onChange={set('trendyolUrl')} /></Field>
          <Field label="Web sitesi"><input className="input" value={f.website} onChange={set('website')} /></Field>
          <Field label="Sektör"><input className="input" value={f.sector} onChange={set('sector')} /></Field>
          <Field label="Ürün kategorileri" hint="Virgülle ayırın"><input className="input" value={f.categories} onChange={set('categories')} /></Field>
          <Field label="Telefon"><input className="input" value={f.phone} onChange={set('phone')} /></Field>
          <Field label="E-posta"><input className="input" value={f.email} onChange={set('email')} /></Field>
          <Field label="Şehir"><input className="input" value={f.city} onChange={set('city')} /></Field>
          <Field label="İletişim bilgisi nereden alındı?" hint="Kişisel verilerin korunması için kaynağı yazın."><input className="input" placeholder="ör. şirketin web sitesi" value={f.dataOrigin} onChange={set('dataOrigin')} /></Field>
        </div>
        <Field label="Kaynak bağlantıları" hint="Her satıra bir bağlantı"><textarea className="textarea" style={{ minHeight: 60 }} value={f.sourceLinks} onChange={set('sourceLinks')} /></Field>
        <Field label="Araştırma notları"><textarea className="textarea" style={{ minHeight: 70 }} value={f.researchNotes} onChange={set('researchNotes')} /></Field>
      </div>
    </Modal>
  )
}
