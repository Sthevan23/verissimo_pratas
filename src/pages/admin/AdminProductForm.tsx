import { useState, useEffect, useRef } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { Helmet } from 'react-helmet-async'
import { X, GripVertical, Star, Loader2, ImageIcon, Camera } from 'lucide-react'
import { PageHeader } from '../../components/admin/Modal'
import {
  getAdminProduct,
  saveProduct,
  publishCatalogToServer,
  hydrateCatalogFromServer,
  getUnpublishedProductIds,
} from '../../services/adminStore'
import { getDatabase } from '../../services/adminStore'
import { useAdminToast } from '../../context/AdminToastContext'
import { calcMargin, slugify } from '../../context/AdminToastContext'
import { compressImageFile, updateRemoteProductInventory, uploadProductFile } from '../../services/remoteCatalog'
import { formatProductOptions, parseProductOptions } from '../../utils/productOptions'
import { categoryMismatchWarning, normalizeProductCategory } from '../../utils/productCategory'
import type { AdminProduct } from '../../types/admin'
import type { CategorySlug } from '../../types'

const emptyProduct = (): AdminProduct => ({
  id: crypto.randomUUID(),
  slug: '',
  sku: '',
  name: '',
  shortDescription: '',
  description: '',
  category: 'pulseiras-braceletes',
  brand: 'Verissimo Pratas',
  price: 0,
  costPrice: 0,
  images: [],
  rating: 5,
  reviewCount: 0,
  stock: 1,
  minStock: 0,
  trackStock: true,
  inStock: true,
  material: 'Prata 925',
  silverType: 'Prata 925',
  warranty: 'Garantia vitalícia com certificado',
  care: '',
  shippingDays: 'Envio em até 24h úteis',
  seoTitle: '',
  seoDescription: '',
  status: 'active',
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
})

export function AdminProductForm() {
  const { id } = useParams()
  const navigate = useNavigate()
  const { showToast } = useAdminToast()
  const isNew = id === 'novo' || !id
  const [product, setProduct] = useState<AdminProduct>(emptyProduct)
  /** Texto bruto do textarea — evita apagar ao digitar antes do formato "Nome: a, b" */
  const [optionsText, setOptionsText] = useState('')
  /** Texto bruto dos tamanhos — só vira array no blur/salvar (vírgula livre ao digitar) */
  const [sizesText, setSizesText] = useState('')
  /** Texto bruto dos valores da 1ª variação (ex.: Corações, Círculos) */
  const [optionValuesText, setOptionValuesText] = useState('')
  const [optionLabelText, setOptionLabelText] = useState('Modelo')
  const [uploading, setUploading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [loadingCatalog, setLoadingCatalog] = useState(!isNew)
  const galleryInputRef = useRef<HTMLInputElement>(null)
  const cameraInputRef = useRef<HTMLInputElement>(null)
  const loadedStockRef = useRef<number | null>(null)
  const categories = getDatabase().categories

  const applyProductToForm = (p: AdminProduct) => {
    loadedStockRef.current = p.stock
    setProduct(p)
    const formatted = formatProductOptions(p.options)
    setOptionsText(formatted)
    setSizesText((p.sizes ?? []).join(', '))
    const first = p.options?.[0]
    setOptionLabelText(first?.label || 'Modelo')
    setOptionValuesText(first?.values?.join(', ') || '')
  }

  useEffect(() => {
    let alive = true
    ;(async () => {
      if (!isNew) setLoadingCatalog(true)
      await hydrateCatalogFromServer({ mergeLocal: true })
      if (!alive) return
      if (!isNew && id) {
        const p = getAdminProduct(id)
        if (p) applyProductToForm(p)
      } else {
        loadedStockRef.current = null
        setOptionsText('')
        setSizesText('')
        setOptionLabelText('Modelo')
        setOptionValuesText('')
      }
      setLoadingCatalog(false)
    })()
    return () => {
      alive = false
    }
  }, [id, isNew])

  /** Grava no catálogo do servidor (fotos só aparecem na loja depois disso). */
  const persistProductToSite = async (
    next: AdminProduct
  ): Promise<{ ok: boolean; error?: string }> => {
    if (!next.name?.trim() || !(next.price > 0) || next.images.length === 0) {
      return { ok: false, error: 'incomplete' }
    }
    const saved = saveProduct({
      ...next,
      inStock: next.stock > 0,
    })
    setProduct(saved)
    const published = await publishCatalogToServer()
    if (!published.ok) return published
    if (!isNew && loadedStockRef.current !== null && saved.stock !== loadedStockRef.current) {
      const inventoryUpdated = await updateRemoteProductInventory(saved.id, saved.stock)
      if (!inventoryUpdated) {
        return { ok: false, error: 'Produto publicado, mas falhou a atualizacao do estoque no servidor.' }
      }
      loadedStockRef.current = saved.stock
      await hydrateCatalogFromServer({ mergeLocal: false })
    }
    return published
  }

  const margin = calcMargin(product.costPrice, product.salePrice ?? product.price)

  const update = (field: keyof AdminProduct, value: unknown) => {
    setProduct((p) => ({ ...p, [field]: value }))
  }

  const parseSizesText = (text: string): string[] | undefined => {
    const sizes = text
      .split(/[,;]+/)
      .map((s) => s.trim())
      .filter(Boolean)
    return sizes.length ? sizes : undefined
  }

  const syncOptionsFromFields = (label: string, values: string, restLines = '') => {
    const cleanLabel = label.trim() || 'Modelo'
    const line = `${cleanLabel}: ${values}`
    const next = [line, restLines].filter((l) => l.trim().length > 0).join('\n')
    setOptionsText(next)
    const options = parseProductOptions(next)
    update('options', options.length ? options : undefined)
  }

  const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files
    if (!files?.length) return
    setUploading(true)
    const urls: string[] = []
    const errors: string[] = []
    try {
      for (const file of Array.from(files)) {
        try {
          const compressed = await compressImageFile(file)
          const url = await uploadProductFile(compressed)
          urls.push(url)
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'falha no envio'
          errors.push(`${file.name || 'foto'}: ${msg}`)
        }
      }
      if (urls.length > 0) {
        const merged: AdminProduct = { ...product, images: [...product.images, ...urls] }
        setProduct(merged)

        const pub = await persistProductToSite(merged)
        if (pub.ok) {
          const n = urls.length
          let msg =
            n > 1
              ? `${n} fotos publicadas no site.`
              : 'Foto publicada no site.'
          if (merged.status !== 'active') {
            msg += ' Status não é Ativo — a peça ainda não aparece na loja.'
          } else if (merged.stock <= 0) {
            msg += ' Estoque zerado — libere no painel para aparecer na loja.'
          }
          showToast(msg)
          if (isNew) {
            navigate(`/admin/produtos/${merged.id}`, { replace: true })
          }
        } else if (pub.error === 'incomplete') {
          showToast(
            urls.length > 1
              ? `${urls.length} fotos no servidor. Preencha nome e preço e toque em Salvar e publicar.`
              : 'Foto no servidor. Preencha nome e preço e toque em Salvar e publicar.',
            'error'
          )
        } else {
          showToast(
            pub.error ||
              'Fotos enviadas, mas o catálogo não publicou. Toque em Salvar e publicar no site.',
            'error'
          )
        }
      }
      if (errors.length > 0) {
        showToast(
          errors.length === 1 ? errors[0] : `${errors.length} fotos com erro. ${errors[0]}`,
          'error'
        )
      }
    } finally {
      setUploading(false)
      e.target.value = ''
    }
  }

  const removeImage = (index: number) => {
    const next: AdminProduct = {
      ...product,
      images: product.images.filter((_, i) => i !== index),
    }
    setProduct(next)
    if (next.name && next.price > 0 && next.images.length > 0) {
      void persistProductToSite(next).then((pub) => {
        if (pub.ok) showToast('Foto removida do site.')
        else if (pub.error !== 'incomplete') {
          showToast('Removida aqui; use Salvar e publicar para atualizar o site.', 'error')
        }
      })
    }
  }

  const moveImage = (from: number, to: number) => {
    if (to < 0 || to >= product.images.length) return
    const imgs = [...product.images]
    const [item] = imgs.splice(from, 1)
    imgs.splice(to, 0, item)
    setProduct((p) => ({ ...p, images: imgs }))
  }

  const handleSave = async (continueEditing = false) => {
    if (!product.name || !product.price) {
      showToast('Preencha nome e preço.', 'error')
      return
    }
    if (product.images.length === 0) {
      showToast('Adicione pelo menos uma foto.', 'error')
      return
    }
    const mismatch = categoryMismatchWarning(product.name, String(product.category))
    if (mismatch && !window.confirm(`${mismatch}\n\nSalvar mesmo assim?`)) {
      return
    }
    if (!continueEditing) {
      const others = getUnpublishedProductIds().filter((id) => id !== product.id)
      if (others.length > 0) {
        const names = getDatabase()
          .products.filter((p) => others.includes(p.id))
          .map((p) => `- ${p.name}`)
          .join('\n')
        const ok = window.confirm(
          `Ao publicar, também sobem ${others.length} produto(s) que ainda não estão no site:\n${names}\n\nPublicar todos?`
        )
        if (!ok) return
      }
    }
    setSaving(true)
    try {
      // saveProduct garante slug único (evita abrir outro produto no site)
      const slug = product.slug || slugify(product.name)
      const sku = product.sku || `VP-${Date.now().toString().slice(-6)}`
      const category = normalizeProductCategory({
        name: product.name,
        slug,
        description: product.description,
        category: String(product.category),
      })
      const parsedOptions = parseProductOptions(optionsText)
      const parsedSizes = parseSizesText(sizesText)
      const salePrice =
        product.salePrice && product.salePrice > 0 && product.salePrice < product.price
          ? product.salePrice
          : undefined
      const saved = saveProduct({
        ...product,
        category,
        slug,
        sku,
        sizes: parsedSizes,
        options: parsedOptions.length ? parsedOptions : undefined,
        salePrice,
        isOnSale: Boolean(salePrice),
        seoTitle: product.seoTitle || `${product.name} | Verissimo Pratas 925`,
        inStock: product.stock > 0,
      })
      const formattedOptions = formatProductOptions(parsedOptions)
      setOptionsText(formattedOptions)
      setSizesText((parsedSizes ?? []).join(', '))
      const first = parsedOptions[0]
      setOptionLabelText(first?.label || 'Modelo')
      setOptionValuesText(first?.values?.join(', ') || '')
      setProduct(saved)
      const pub = await publishCatalogToServer()
      let publishError = pub.error
      let publishedOk = pub.ok
      if (pub.ok && !isNew && loadedStockRef.current !== null && saved.stock !== loadedStockRef.current) {
        const inventoryUpdated = await updateRemoteProductInventory(saved.id, saved.stock)
        if (inventoryUpdated) {
          loadedStockRef.current = saved.stock
          await hydrateCatalogFromServer({ mergeLocal: false })
        } else {
          publishedOk = false
          publishError = 'Produto publicado, mas falhou a atualizacao do estoque no servidor.'
        }
      }
      if (!publishedOk) {
        showToast(
          publishError ||
            'Produto salvo neste aparelho, mas não publicou no site. Entre de novo no admin e salve outra vez.',
          'error'
        )
      } else if (parsedOptions.length) {
        showToast(
          isNew
            ? `Produto publicado com ${parsedOptions[0].values.length} opções de escolha!`
            : `Atualizado no site com opções: ${parsedOptions.map((o) => o.values.join('/')).join(', ')}`
        )
      } else {
        showToast(isNew ? 'Produto publicado no site!' : 'Produto atualizado no site!')
      }
      if (continueEditing) {
        if (isNew) {
          navigate(`/admin/produtos/${saved.id}`, { replace: true })
        }
        setProduct(saved)
      } else {
        navigate('/admin/produtos')
      }
    } finally {
      setSaving(false)
    }
  }

  if (loadingCatalog) {
    return (
      <div className="flex items-center justify-center py-24">
        <Loader2 className="w-8 h-8 text-muted animate-spin" strokeWidth={1.5} />
      </div>
    )
  }

  return (
    <>
      <Helmet><title>{isNew ? 'Novo produto' : 'Editar produto'} — Verissimo Admin</title></Helmet>
      <PageHeader title={isNew ? 'Novo produto' : 'Editar produto'} subtitle={product.name || 'Preencha os dados do produto'} />

      <div className="grid lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 space-y-6">
          {/* Basic info */}
          <section className="admin-card p-6 space-y-4">
            <h2 className="font-serif text-lg font-light border-b border-border pb-3">Informações básicas</h2>
            <div className="grid sm:grid-cols-2 gap-4">
              <div className="sm:col-span-2">
                <label className="admin-label">Nome do produto</label>
                <input className="admin-input" value={product.name} onChange={(e) => update('name', e.target.value)} />
              </div>
              <div>
                <label className="admin-label">SKU</label>
                <input className="admin-input" value={product.sku} onChange={(e) => update('sku', e.target.value)} placeholder="VP-0001" />
              </div>
              <div>
                <label className="admin-label">Marca</label>
                <input className="admin-input" value={product.brand} onChange={(e) => update('brand', e.target.value)} />
              </div>
              <div>
                <label className="admin-label">Categoria</label>
                <select className="admin-input" value={product.category} onChange={(e) => update('category', e.target.value as CategorySlug)}>
                  {categories.map((c) => <option key={c.id} value={c.slug}>{c.name}</option>)}
                </select>
                {categoryMismatchWarning(product.name, String(product.category)) && (
                  <p className="mt-1 text-xs text-amber-700" role="alert">
                    {categoryMismatchWarning(product.name, String(product.category))}
                  </p>
                )}
              </div>
              <div>
                <label className="admin-label">Subcategoria</label>
                <input className="admin-input" value={product.subcategory ?? ''} onChange={(e) => update('subcategory', e.target.value)} />
              </div>
              <div className="sm:col-span-2">
                <label className="admin-label">Descrição curta</label>
                <textarea className="admin-input min-h-[80px]" value={product.shortDescription} onChange={(e) => update('shortDescription', e.target.value)} />
              </div>
              <div className="sm:col-span-2">
                <label className="admin-label">Descrição completa</label>
                <textarea className="admin-input min-h-[120px]" value={product.description} onChange={(e) => update('description', e.target.value)} />
              </div>
            </div>
          </section>

          {/* Photos */}
          <section className="admin-card p-6 space-y-4">
            <h2 className="font-serif text-lg font-light border-b border-border pb-3">Fotos</h2>
            <p className="text-xs text-muted">
              Galeria ou câmera: em produto já cadastrado, cada foto publica no site na hora. Produto
              novo: envie as fotos e depois toque em <strong>Salvar e publicar no site</strong>.
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <button
                type="button"
                disabled={uploading || saving}
                onClick={() => galleryInputRef.current?.click()}
                className={`flex flex-col items-center justify-center border-2 border-dashed border-border p-8 hover:border-silver-dark transition-colors disabled:opacity-60 ${
                  uploading ? 'pointer-events-none' : ''
                }`}
              >
                {uploading ? (
                  <Loader2 className="w-8 h-8 text-muted mb-2 animate-spin" strokeWidth={1.5} />
                ) : (
                  <ImageIcon className="w-8 h-8 text-muted mb-2" strokeWidth={1.5} />
                )}
                <span className="text-sm text-muted font-light text-center">
                  {uploading ? 'Enviando…' : 'Galeria — escolher fotos'}
                </span>
              </button>
              <button
                type="button"
                disabled={uploading || saving}
                onClick={() => cameraInputRef.current?.click()}
                className={`flex flex-col items-center justify-center border-2 border-dashed border-border p-8 hover:border-silver-dark transition-colors disabled:opacity-60 ${
                  uploading ? 'pointer-events-none' : ''
                }`}
              >
                <Camera className="w-8 h-8 text-muted mb-2" strokeWidth={1.5} />
                <span className="text-sm text-muted font-light text-center">
                  Câmera — tirar foto agora
                </span>
              </button>
            </div>
            {/* Galeria: sem capture — abre fotos salvas no celular */}
            <input
              ref={galleryInputRef}
              type="file"
              accept="image/jpeg,image/png,image/webp,image/gif,image/heic,image/heif,.heic,.heif"
              multiple
              className="sr-only"
              onChange={handleImageUpload}
              disabled={uploading || saving}
            />
            {/* Câmera: só quando quiser tirar foto na hora */}
            <input
              ref={cameraInputRef}
              type="file"
              accept="image/*"
              capture="environment"
              className="sr-only"
              onChange={handleImageUpload}
              disabled={uploading || saving}
            />
            {product.images.length > 0 && (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                {product.images.map((img, i) => (
                  <div key={i} className="relative group aspect-square bg-off-white border border-border">
                    <img src={img} alt="" className="w-full h-full object-cover" />
                    {i === 0 && (
                      <span className="absolute top-2 left-2 bg-graphite text-cream text-[9px] px-2 py-0.5 uppercase tracking-wider flex items-center gap-1">
                        <Star className="w-2.5 h-2.5" /> Principal
                      </span>
                    )}
                    <div className="absolute inset-0 bg-graphite/0 group-hover:bg-graphite/40 transition-colors flex items-center justify-center gap-2 opacity-0 group-hover:opacity-100">
                      {i > 0 && <button onClick={() => moveImage(i, 0)} className="p-1.5 bg-cream text-graphite text-[10px]">Principal</button>}
                      <button onClick={() => removeImage(i)} className="p-1.5 bg-red-900 text-cream"><X className="w-3.5 h-3.5" /></button>
                    </div>
                    <div className="absolute bottom-1 right-1 flex gap-0.5">
                      <button onClick={() => moveImage(i, i - 1)} className="p-1 bg-cream/80 text-graphite"><GripVertical className="w-3 h-3" /></button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* SEO */}
          <section className="admin-card p-6 space-y-4">
            <h2 className="font-serif text-lg font-light border-b border-border pb-3">SEO</h2>
            <div>
              <label className="admin-label">Título SEO</label>
              <input className="admin-input" value={product.seoTitle} onChange={(e) => update('seoTitle', e.target.value)} />
            </div>
            <div>
              <label className="admin-label">Meta description</label>
              <textarea className="admin-input min-h-[80px]" value={product.seoDescription} onChange={(e) => update('seoDescription', e.target.value)} maxLength={160} />
            </div>
            <div>
              <label className="admin-label">Slug</label>
              <input className="admin-input" value={product.slug} onChange={(e) => update('slug', e.target.value)} placeholder={slugify(product.name)} />
            </div>
          </section>
        </div>

        <div className="space-y-6">
          {/* Prices */}
          <section className="admin-card p-6 space-y-4">
            <h2 className="font-serif text-lg font-light border-b border-border pb-3">Preços</h2>
            <div>
              <label className="admin-label">Preço de venda (R$)</label>
              <input type="number" step="0.01" className="admin-input" value={product.price || ''} onChange={(e) => update('price', parseFloat(e.target.value) || 0)} />
            </div>
            <div>
              <label className="admin-label">Preço promocional (R$)</label>
              <input
                type="number"
                step="0.01"
                className="admin-input"
                value={product.salePrice ?? ''}
                onChange={(e) => {
                  const salePrice = e.target.value ? parseFloat(e.target.value) : undefined
                  setProduct((p) => ({
                    ...p,
                    salePrice,
                    isOnSale: Boolean(salePrice && salePrice > 0 && salePrice < p.price),
                  }))
                }}
              />
            </div>
            <div>
              <label className="admin-label">Ou desconto em % neste produto</label>
              <div className="flex gap-2">
                <input
                  type="number"
                  min={1}
                  max={90}
                  step={1}
                  className="admin-input"
                  placeholder="Ex.: 15"
                  onChange={(e) => {
                    const pct = parseFloat(e.target.value)
                    if (!pct || pct <= 0 || pct >= 100 || !product.price) return
                    const salePrice = Math.round(product.price * (1 - pct / 100) * 100) / 100
                    setProduct((p) => ({
                      ...p,
                      salePrice,
                      isOnSale: true,
                      badge: p.badge === 'novidade' ? p.badge : 'promocao',
                    }))
                  }}
                />
                <button
                  type="button"
                  className="admin-btn-secondary shrink-0 px-3"
                  onClick={() =>
                    setProduct((p) => ({
                      ...p,
                      salePrice: undefined,
                      isOnSale: false,
                      badge: p.badge === 'promocao' ? undefined : p.badge,
                    }))
                  }
                >
                  Limpar promo
                </button>
              </div>
              <p className="text-[11px] text-muted mt-1">
                Digite a % e o preço promocional é calculado automaticamente.
              </p>
            </div>
            <label className="flex items-center gap-2 text-sm cursor-pointer pt-1">
              <input
                type="checkbox"
                checked={Boolean(product.isFeatured)}
                onChange={(e) => update('isFeatured', e.target.checked)}
                className="rounded border-border"
              />
              Mostrar em “Mais desejados” na home
            </label>
            <div>
              <label className="admin-label">Preço de custo (R$)</label>
              <input type="number" step="0.01" className="admin-input" value={product.costPrice || ''} onChange={(e) => update('costPrice', parseFloat(e.target.value) || 0)} />
            </div>
            <div className="bg-off-white p-4 space-y-1 text-sm">
              <p className="text-muted">Margem de lucro</p>
              <p className="font-medium">R$ {margin.profit.toFixed(2)}</p>
              <p className="text-emerald-700">{margin.percent.toFixed(2)}%</p>
            </div>
          </section>

          {/* Stock */}
          <section className="admin-card p-6 space-y-4">
            <h2 className="font-serif text-lg font-light border-b border-border pb-3">Disponibilidade</h2>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() =>
                  setProduct((p) => ({
                    ...p,
                    stock: p.stock > 0 ? p.stock : 1,
                    inStock: true,
                  }))
                }
                className={`py-3 text-[11px] tracking-widest uppercase border transition-colors ${
                  product.stock > 0
                    ? 'bg-emerald-700 text-white border-emerald-700'
                    : 'border-border text-warm-gray hover:border-graphite'
                }`}
              >
                Disponível
              </button>
              <button
                type="button"
                onClick={() => setProduct((p) => ({ ...p, stock: 0, inStock: false }))}
                className={`py-3 text-[11px] tracking-widest uppercase border transition-colors ${
                  product.stock <= 0
                    ? 'bg-graphite text-cream border-graphite'
                    : 'border-border text-warm-gray hover:border-graphite'
                }`}
              >
                Esgotado
              </button>
            </div>
            {product.stock > 0 && (
              <div>
                <label className="admin-label">Quantas unidades? (opcional)</label>
                <input
                  type="number"
                  min={1}
                  className="admin-input"
                  value={product.stock}
                  onChange={(e) => {
                    const stock = Math.max(1, parseInt(e.target.value, 10) || 1)
                    setProduct((p) => ({ ...p, stock, inStock: true }))
                  }}
                />
                <p className="text-[11px] text-muted mt-1">
                  Na maioria das peças deixe 1. Só aumente se tiver mais de uma igual.
                </p>
              </div>
            )}
          </section>

          {/* Additional */}
          <section className="admin-card p-6 space-y-4">
            <h2 className="font-serif text-lg font-light border-b border-border pb-3">Informações adicionais</h2>
            <div>
              <label className="admin-label">Tamanhos (separados por vírgula)</label>
              <input
                type="text"
                inputMode="text"
                autoComplete="off"
                autoCorrect="off"
                spellCheck={false}
                className="admin-input"
                value={sizesText}
                onChange={(e) => setSizesText(e.target.value)}
                onBlur={() => {
                  const parsed = parseSizesText(sizesText)
                  update('sizes', parsed)
                  // Só formata depois de sair do campo — nunca enquanto digita
                  if (parsed) setSizesText(parsed.join(', '))
                }}
                placeholder="12, 13, 14, 15… até 31"
              />
              <p className="text-[11px] text-muted mt-1">
                Anéis: use de 12 a 31. Digite separados por vírgula.
              </p>
            </div>
            <div className="rounded-sm border border-brand-green/30 bg-brand-green/5 p-4 space-y-3">
              <div>
                <label className="admin-label">Variações para o cliente escolher *</label>
                <p className="text-[11px] text-muted mb-2">
                  Sem isso, o site não mostra botões de escolha (ex.: Corações / Círculos).
                  Preencha e <strong>salve estando logada</strong> para publicar.
                </p>
                <div className="grid sm:grid-cols-[8rem_1fr] gap-2 mb-2">
                  <input
                    type="text"
                    inputMode="text"
                    autoComplete="off"
                    className="admin-input"
                    value={optionLabelText}
                    onChange={(e) => {
                      const label = e.target.value
                      setOptionLabelText(label)
                      const rest = optionsText.split('\n').slice(1).join('\n')
                      syncOptionsFromFields(label, optionValuesText, rest)
                    }}
                    placeholder="Modelo"
                    aria-label="Nome da variação"
                  />
                  <input
                    type="text"
                    inputMode="text"
                    autoComplete="off"
                    autoCorrect="off"
                    spellCheck={false}
                    className="admin-input"
                    value={optionValuesText}
                    onChange={(e) => {
                      const values = e.target.value
                      setOptionValuesText(values)
                      const rest = optionsText.split('\n').slice(1).join('\n')
                      syncOptionsFromFields(optionLabelText, values, rest)
                    }}
                    onBlur={() => {
                      const parsed = parseProductOptions(
                        `${optionLabelText.trim() || 'Modelo'}: ${optionValuesText}`
                      )
                      if (parsed[0]?.values?.length) {
                        setOptionValuesText(parsed[0].values.join(', '))
                      }
                    }}
                    placeholder="Corações, Círculos"
                    aria-label="Opções separadas por vírgula"
                  />
                </div>
                <textarea
                  className="admin-input min-h-[64px] font-mono text-[12px]"
                  value={optionsText}
                  onChange={(e) => {
                    const text = e.target.value
                    setOptionsText(text)
                    const options = parseProductOptions(text)
                    update('options', options.length ? options : undefined)
                    const firstLine = text.split('\n')[0] ?? ''
                    if (firstLine.includes(':')) {
                      setOptionLabelText(firstLine.split(':')[0]?.trim() || 'Modelo')
                      setOptionValuesText(firstLine.slice(firstLine.indexOf(':') + 1))
                    } else {
                      setOptionValuesText(firstLine)
                    }
                  }}
                  placeholder={'Modelo: Corações, Círculos'}
                />
                <p className="text-[11px] text-muted mt-1">
                  Formato: <strong>Nome: opção1, opção2</strong> — uma linha por tipo.
                </p>
                {parseProductOptions(optionsText).length > 0 ? (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {parseProductOptions(optionsText).flatMap((opt) =>
                      opt.values.map((v) => (
                        <span
                          key={`${opt.id}-${v}`}
                          className="inline-flex px-2 py-1 text-[11px] border border-brand-green/40 bg-white text-graphite rounded-sm"
                        >
                          {opt.label}: {v}
                        </span>
                      ))
                    )}
                  </div>
                ) : (
                  <p className="text-[11px] text-red-700 mt-2">
                    Nenhuma opção válida ainda — o cliente não verá escolha neste produto.
                  </p>
                )}
              </div>
            </div>
            {(['material', 'silverType', 'weight', 'size', 'dimensions', 'warranty'] as const).map((field) => (
              <div key={field}>
                <label className="admin-label capitalize">{field === 'silverType' ? 'Tipo de prata' : field === 'weight' ? 'Peso' : field === 'size' ? 'Tamanho' : field === 'dimensions' ? 'Dimensões' : field === 'warranty' ? 'Garantia' : 'Material'}</label>
                <input className="admin-input" value={(product[field] as string) ?? ''} onChange={(e) => update(field, e.target.value)} />
              </div>
            ))}
            <div>
              <label className="admin-label">Status</label>
              <select className="admin-input" value={product.status} onChange={(e) => update('status', e.target.value)}>
                <option value="active">Ativo</option>
                <option value="draft">Rascunho</option>
                <option value="archived">Arquivado</option>
              </select>
            </div>
          </section>

          {/* Actions */}
          <div className="space-y-2">
            <button
              onClick={() => handleSave(false)}
              disabled={saving || uploading}
              className="admin-btn-primary w-full py-3 disabled:opacity-50"
            >
              {saving ? 'Publicando no site…' : 'Salvar e publicar no site'}
            </button>
            <button
              onClick={() => handleSave(true)}
              disabled={saving || uploading}
              className="admin-btn-secondary w-full py-3 disabled:opacity-50"
            >
              Salvar e continuar
            </button>
            <button onClick={() => navigate('/admin/produtos')} className="admin-btn-secondary w-full py-3 border-transparent text-muted">Cancelar</button>
          </div>
        </div>
      </div>
    </>
  )
}
