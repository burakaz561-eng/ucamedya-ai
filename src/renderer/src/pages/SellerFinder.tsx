// "Satıcı bul": kategoriyle Trendyol mağazası arama. Sonuçlar yalnızca bu pencerede durur; kullanıcı mağazayı açıp
// baktıktan sonra tek tek kaydeder (Brave Search şartları sonuçların toplu saklanmasına izin vermez).

import { useState } from 'react'
import { Search, ExternalLink, Plus, Plug } from 'lucide-react'
import { call, useApi } from '../lib/api'
import { useNav } from '../lib/nav'
import { Badge, Btn, Callout, Empty, Loading, Modal } from '../components/ui'
import { AddSeller } from './Sellers'

interface Hit { storeId: string; name: string; url: string; existing: { id: number; name: string } | null }
interface Result { items: Hit[]; queries: number; variant: number; more: boolean }

export function SellerFinder({ onClose, onOpen }: { onClose: () => void; onOpen: (id: number) => void }) {
  const { data: ready, error: readyErr } = useApi<boolean>('sellers:finderReady', undefined, ['integrations'])
  const { go } = useNav()
  const [q, setQ] = useState('')
  const [r, setR] = useState<{ q: string; page: number; variant: number; more: boolean; used: number; items: Hit[] } | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [opened, setOpened] = useState<string[]>([])
  const [adding, setAdding] = useState<Hit | null>(null)

  const search = async (next: boolean) => {
    const query = next && r ? r.q : q.trim()
    if (query.length < 2) return setErr('Aranacak kategori veya ürünü yazın.')
    setErr(null)
    setBusy(true)
    if (!next) setR(null)
    try {
      const page = next && r ? r.page + 1 : 0
      const x = await call<Result>('sellers:discover', { q: query, page, ...(next && r ? { variant: r.variant } : {}) })
      const old = next && r ? r.items : []
      setR({ q: query, page, variant: x.variant, more: x.more, used: (next && r ? r.used : 0) + x.queries, items: [...old, ...x.items.filter((i) => !old.some((o) => o.storeId === i.storeId))] })
    } catch (e) {
      setErr((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
    <Modal title="Satıcı bul" sub="Kategori veya ürün yazın; web aramasında çıkan Trendyol mağazaları listelenir." onClose={onClose} size="xl">
      <div className="col" style={{ gap: 14 }}>
        {readyErr && <Callout tone="danger">{readyErr}</Callout>}
        {ready === null && !readyErr && <Loading />}
        {ready === false && (
          <Callout tone="warn">
            <b>Önce Brave Search anahtarı gerekiyor</b>
            <div className="small" style={{ margin: '6px 0 10px' }}>api-dashboard.search.brave.com adresinde hesap açın, "Search" planını seçin ve oluşturduğunuz anahtarı Entegrasyonlar ekranındaki Brave Search API kartına yapıştırın. Kart bilgisi istenir. Aralık 2026 fiyatı: 1.000 arama 5 $; her ay 5 $ kredi verilir.</div>
            <Btn variant="primary" icon={<Plug />} onClick={() => (onClose(), go('integrations'))}>Entegrasyonları aç</Btn>
          </Callout>
        )}
        {ready && (
          <>
            <form className="row wrap" onSubmit={(e) => (e.preventDefault(), void search(false))}>
              <input className="input" style={{ flex: '1 1 260px' }} autoFocus aria-label="Kategori veya ürün" placeholder="ör. ev tekstili, ahşap oyuncak, doğal sabun" maxLength={120} value={q} onChange={(e) => setQ(e.target.value)} />
              <Btn type="submit" variant="primary" icon={<Search />} disabled={busy}>Ara</Btn>
            </form>
            {err && <Callout tone="danger">{err}</Callout>}
            {busy && !r && <Loading />}
            {!r && !busy && !err && <div className="small muted">Liste, Trendyol'daki bütün satıcıları göstermez; yalnızca web aramasında çıkanları gösterir. Daha çok mağaza için kategoriyi daraltıp yeniden arayın.</div>}
            {r && (
              <>
                <div className="row wrap small muted"><span>“{r.q}” için {r.items.length} mağaza · {r.used} arama kullanıldı</span></div>
                {!r.items.length && <Empty title="Mağaza çıkmadı">{r.more ? 'Bu sayfada mağaza sayfası yoktu. Sonraki sayfaya bakabilir veya başka bir kelime deneyebilirsiniz.' : 'Başka bir kategori veya ürün adıyla deneyin.'}</Empty>}
                {r.items.length > 0 && <Callout>Sonuçlar kaydedilmez. Mağazayı açıp baktıktan sonra "Satıcı olarak ekle" düğmesi açılır.</Callout>}
                <div>
                  {r.items.map((h) => (
                    <div key={h.storeId} className="find-hit">
                      <div style={{ minWidth: 0 }}>
                        <b>{h.name}</b>{h.existing && <> <Badge tone="success">Kayıtlı</Badge></>}
                        <div className="tiny muted ellipsis" title={h.url}>{h.url}</div>
                      </div>
                      <div className="actions">
                        <Btn size="sm" icon={<ExternalLink />} onClick={() => (void call('shell:openExternal', { url: h.url }), setOpened((o) => [...o, h.storeId]))}>Mağazayı aç</Btn>
                        {h.existing
                          ? <Btn size="sm" onClick={() => onOpen(h.existing!.id)}>Kaydı aç</Btn>
                          : <Btn size="sm" variant="primary" icon={<Plus />} disabled={!opened.includes(h.storeId)} title={opened.includes(h.storeId) ? undefined : 'Önce mağazayı açıp bakın'} onClick={() => setAdding(h)}>Satıcı olarak ekle</Btn>}
                      </div>
                    </div>
                  ))}
                </div>
                {r.more && <Btn disabled={busy} onClick={() => search(true)}>{busy ? 'Aranıyor…' : 'Daha fazla mağaza ara'}</Btn>}
              </>
            )}
          </>
        )}
      </div>
    </Modal>
      {adding && (
        <AddSeller
          initial={{ name: adding.name, trendyolUrl: adding.url, categories: r?.q }} onClose={() => setAdding(null)} onOpen={onOpen}
          onSaved={(id) => {
            setR((x) => x && { ...x, items: x.items.map((i) => (i.storeId === adding.storeId ? { ...i, existing: { id, name: i.name } } : i)) })
            setAdding(null)
          }}
        />
      )}
    </>
  )
}
