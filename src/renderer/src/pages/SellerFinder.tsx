// "Satıcı bul": kategoriyle Trendyol mağazası arama.
//  1) Ücretsiz yol (varsayılan): Google araması kullanıcının tarayıcısında açılır; kullanıcı sayfayı kopyalayıp buraya
//     yapıştırır, uygulama yalnızca mağaza bağlantılarını ayıklar. Seçilenler "Doğrulanmadı" olarak topluca eklenir.
//  2) Brave Search (anahtar girildiyse): sonuçlar şartlar gereği saklanmaz, mağaza açılıp bakıldıktan sonra tek tek eklenir.

import { useState } from 'react'
import { Search, ExternalLink, Plus } from 'lucide-react'
import { call, useApi } from '../lib/api'
import { Badge, Btn, Callout, Empty, Loading, Modal, useAction } from '../components/ui'
import { pastedStores } from '@shared/sellers'
import { AddSeller } from './Sellers'

interface Hit { storeId: string; name: string; url: string; existing: { id: number; name: string } | null }
interface BraveResult { items: Hit[]; queries: number; variant: number; more: boolean }
interface Added { added: number[]; skipped: { name: string; reason: string }[] }
const merge = (old: Hit[], add: Hit[]) => [...old, ...add.filter((i) => !old.some((o) => o.storeId === i.storeId))]

/** Yapıştırılan sayfadan bağlantıları okur; DOMParser belgesi etkisizdir (betik çalışmaz, görsel yüklenmez) */
function readPaste(data: DataTransfer) {
  const doc = new DOMParser().parseFromString(data.getData('text/html'), 'text/html')
  const links = [...doc.querySelectorAll('a[href]')].map((a) => ({ href: a.getAttribute('href') ?? '', title: a.querySelector('h3')?.textContent?.trim() ?? '' }))
  return pastedStores(links, data.getData('text/plain'))
}

export function SellerFinder({ onClose, onOpen }: { onClose: () => void; onOpen: (id: number) => void }) {
  const { data: brave } = useApi<boolean>('sellers:finderReady', undefined, ['integrations'])
  const [q, setQ] = useState('')
  const [mode, setMode] = useState<'paste' | 'brave'>('paste')
  const [items, setItems] = useState<Hit[]>([])
  const [picked, setPicked] = useState<string[]>([])
  const [b, setB] = useState<{ q: string; page: number; variant: number; more: boolean; used: number } | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [skipped, setSkipped] = useState<Added['skipped']>([])
  const [opened, setOpened] = useState<string[]>([])
  const [adding, setAdding] = useState<Hit | null>(null)
  const { run } = useAction()

  const ready = () => {
    setNote(null)
    setSkipped([])
    if (q.trim().length >= 2) return setErr(null), true
    setErr('Aranacak kategori veya ürünü yazın.')
    return false
  }
  const google = () => ready() && run(() => call('sellers:openStoreSearch', { q: q.trim() }))

  const paste = async (e: React.ClipboardEvent) => {
    e.preventDefault()
    setErr(null)
    setSkipped([])
    const found = readPaste(e.clipboardData).slice(0, 500)
    if (!found.length) return setNote(null), setErr('Yapıştırdığınız içerikte Trendyol mağaza bağlantısı yok. Google sonuç sayfasında Ctrl+A ile tümünü seçip Ctrl+C ile kopyalayın.')
    try {
      const hits = await call<Hit[]>('sellers:markStores', { stores: found })
      const old = mode === 'paste' ? items : []
      const fresh = hits.filter((h) => !old.some((o) => o.storeId === h.storeId))
      setMode('paste')
      setItems(merge(old, hits))
      setPicked((p) => [...(mode === 'paste' ? p : []), ...fresh.filter((h) => !h.existing).map((h) => h.storeId)])
      setNote(`${found.length} mağaza bulundu${fresh.length < found.length ? ` (${found.length - fresh.length} tanesi zaten listede)` : ''}. Eklemek istediklerinizi seçin. Google'da sonraki sayfayı da kopyalayıp yapıştırabilirsiniz.`)
    } catch (x) {
      setErr((x as Error).message)
    }
  }

  const addPicked = async () => {
    const stores = items.filter((i) => picked.includes(i.storeId) && !i.existing).slice(0, 200)
    setBusy(true)
    setErr(null)
    try {
      const r = await call<Added>('sellers:addStores', { stores: stores.map(({ name, url }) => ({ name, url })), category: q.trim() || null })
      setItems(await call<Hit[]>('sellers:markStores', { stores: items.map(({ storeId, name, url }) => ({ storeId, name, url })) }))
      setPicked([])
      setSkipped(r.skipped)
      setNote(`${r.added.length} satıcı eklendi.${r.skipped.length ? ` ${r.skipped.length} tanesi eklenmedi.` : ''}`)
    } catch (x) {
      setErr((x as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const searchBrave = async (next: boolean) => {
    if (!next && !ready()) return
    const query = next && b ? b.q : q.trim()
    setErr(null)
    setBusy(true)
    if (!next) setItems([])
    setMode('brave')
    try {
      const page = next && b ? b.page + 1 : 0
      const x = await call<BraveResult>('sellers:discover', { q: query, page, ...(next && b ? { variant: b.variant } : {}) })
      setB({ q: query, page, variant: x.variant, more: x.more, used: (next && b ? b.used : 0) + x.queries })
      setItems((o) => (next ? merge(o, x.items) : x.items))
    } catch (e) {
      setErr((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const free = items.filter((i) => !i.existing)
  const allOn = free.length > 0 && free.every((i) => picked.includes(i.storeId))
  return (
    <>
      <Modal
        title="Satıcı bul" sub="Google'da arayın, sonuçları yapıştırın, istediklerinizi topluca ekleyin. Ücretsizdir." onClose={onClose} size="xl"
        footer={mode === 'paste' && items.length > 0 ? <><Btn onClick={onClose}>Kapat</Btn><Btn variant="primary" icon={<Plus />} disabled={busy || !picked.length} onClick={addPicked}>{busy ? 'Ekleniyor…' : `Seçilenleri ekle (${picked.length})`}</Btn></> : undefined}
      >
        <div className="col" style={{ gap: 14 }}>
          <form className="row wrap" onSubmit={(e) => (e.preventDefault(), void google())}>
            <input className="input" style={{ flex: '1 1 260px' }} autoFocus aria-label="Kategori veya ürün" placeholder="ör. ev tekstili, ahşap oyuncak, doğal sabun" maxLength={120} value={q} onChange={(e) => setQ(e.target.value)} />
            <Btn type="submit" variant="primary" icon={<ExternalLink />}>Google'da ara</Btn>
            {brave && <Btn icon={<Search />} disabled={busy} onClick={() => searchBrave(false)}>Brave ile ara</Btn>}
          </form>
          <textarea
            className="textarea" style={{ minHeight: 84, resize: 'none' }} readOnly value="" aria-label="Google sonuçlarını yapıştırın" onPaste={paste}
            placeholder={'Açılan Google sayfasında Ctrl+A, sonra Ctrl+C yapın. Buraya tıklayıp Ctrl+V ile yapıştırın.\nYalnızca Trendyol mağaza bağlantıları okunur, sayfanın geri kalanı saklanmaz.'}
          />
          {err && <Callout tone="danger">{err}</Callout>}
          {note && <Callout tone="brand">{note}</Callout>}
          {skipped.length > 0 && <Callout tone="warn">{skipped.map((s) => <div key={s.name} className="small"><b>{s.name}:</b> {s.reason}</div>)}</Callout>}
          {busy && !items.length && <Loading />}
          {mode === 'brave' && b && !busy && (
            <>
              <div className="small muted">“{b.q}” için {items.length} mağaza · {b.used} Brave araması kullanıldı</div>
              {items.length ? <Callout>Brave sonuçları kaydedilmez. Mağazayı açıp baktıktan sonra "Satıcı olarak ekle" düğmesi açılır.</Callout> : <Empty title="Mağaza çıkmadı">Başka bir kategori veya ürün adıyla deneyin.</Empty>}
            </>
          )}
          {mode === 'paste' && items.length > 0 && (
            <div className="row wrap">
              <label className="check"><input type="checkbox" checked={allOn} disabled={!free.length} onChange={() => setPicked(allOn ? [] : free.map((i) => i.storeId))} />Tümünü seç</label>
              <span className="small muted">{items.length} mağaza · {items.length - free.length} kayıtlı. Eklenenler "Doğrulanmadı" başlar; mağazaya bakınca satıcı kartından onaylarsınız.</span>
            </div>
          )}
          {items.length > 0 && (
            <div>
              {items.map((h) => (
                <div key={h.storeId} className="find-hit">
                  <label className="row" style={{ minWidth: 0, gap: 10, flexWrap: 'nowrap' }}>
                    {mode === 'paste' && <input type="checkbox" aria-label={`Seç: ${h.name}`} disabled={!!h.existing} checked={picked.includes(h.storeId)} onChange={() => setPicked((p) => (p.includes(h.storeId) ? p.filter((x) => x !== h.storeId) : [...p, h.storeId]))} />}
                    <span style={{ minWidth: 0 }}>
                      <b>{h.name}</b>{h.existing && <> <Badge tone="success">Kayıtlı</Badge></>}
                      <div className="tiny muted ellipsis" title={h.url}>{h.url}</div>
                    </span>
                  </label>
                  <div className="actions">
                    <Btn size="sm" icon={<ExternalLink />} onClick={() => (void run(() => call('shell:openExternal', { url: h.url })), setOpened((o) => [...o, h.storeId]))}>Mağazayı aç</Btn>
                    {h.existing
                      ? <Btn size="sm" onClick={() => onOpen(h.existing!.id)}>Kaydı aç</Btn>
                      : mode === 'brave' && <Btn size="sm" variant="primary" icon={<Plus />} disabled={!opened.includes(h.storeId)} title={opened.includes(h.storeId) ? undefined : 'Önce mağazayı açıp bakın'} onClick={() => setAdding(h)}>Satıcı olarak ekle</Btn>}
                  </div>
                </div>
              ))}
            </div>
          )}
          {mode === 'brave' && b?.more && <Btn disabled={busy} onClick={() => searchBrave(true)}>{busy ? 'Aranıyor…' : 'Daha fazla mağaza ara'}</Btn>}
        </div>
      </Modal>
      {adding && (
        <AddSeller
          initial={{ name: adding.name, trendyolUrl: adding.url, categories: b?.q }} onClose={() => setAdding(null)} onOpen={onOpen}
          onSaved={(id) => {
            setItems((x) => x.map((i) => (i.storeId === adding.storeId ? { ...i, existing: { id, name: i.name } } : i)))
            setAdding(null)
          }}
        />
      )}
    </>
  )
}
