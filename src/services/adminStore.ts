import { products as seedProducts } from '../data/seedProducts'
import { categories as seedCategories } from '../data/categories'
import { resolveProductSizes } from '../data/sizes'
import type {
  AdminDatabase,
  AdminProduct,
  AdminCategory,
  DashboardStats,
  SalesChartPoint,
  TopProduct,
  Order,
  OrderStatus,
} from '../types/admin'
import { getSession } from './authService'
import {
  ensurePublicImages,
  fetchRemoteCatalog,
  isAdminLoggedIn,
  normalizeProductImages,
  pushCatalogToServer,
  updateRemoteProductInventory,
} from './remoteCatalog'
import { isLegacyForeignImage, localCategoryImage, stripLegacyImages } from '../utils/legacyImages'
import { normalizeProductCategory } from '../utils/productCategory'

const STORAGE_KEY = 'verissimo-admin-db-v5'
let catalogPublishQueue: Promise<void> = Promise.resolve()
/** IDs conhecidos no catálogo público (api/catalog.php) — usado para avisar produtos só no navegador */
const SERVER_SNAPSHOT_KEY = 'verissimo-server-product-ids-v1'

function uid() {
  return crypto.randomUUID()
}

function now() {
  return new Date().toISOString()
}

/** Slugs que não aparecem no grid da home (só subcategorias) */
const HOME_HIDDEN_SLUGS = new Set([
  'brincos-trios',
  'brincos-duplas',
  'pulseiras-braceletes',
  'pulseiras-infantil',
  'berloques-pulseiras',
  'personalizados-aneis',
  'personalizados-colares',
  'personalizados-pulseiras',
  'personalizados-berloques',
  'personalizados-chaveiros',
  'personalizados-pingentes',
  'masculinos-corrente',
  'masculinos-pulseira',
  'masculinos-pingente',
  'novidades',
  'promocoes',
  'acessorios',
])

function defaultShowOnHome(slug: string): boolean {
  return !HOME_HIDDEN_SLUGS.has(slug)
}

function migrateCategory(cat: AdminCategory): AdminCategory {
  return {
    ...cat,
    showOnHome: cat.showOnHome ?? defaultShowOnHome(String(cat.slug)),
  }
}

/** Garante categorias novas do código (ex.: Acessórios) no painel/catálogo */
function ensureSeedCategories(db: AdminDatabase): boolean {
  const existing = new Set(db.categories.map((c) => String(c.slug)))
  let changed = false
  const maxOrder = db.categories.reduce((m, c) => Math.max(m, c.order ?? 0), 0)
  let order = maxOrder + 1
  for (const c of seedCategories) {
    if (existing.has(c.slug)) continue
    db.categories.push({
      id: uid(),
      slug: c.slug,
      name: c.name,
      image: c.image.startsWith('/') ? c.image : `/categories/${c.slug}.png`,
      description: c.description,
      order: order++,
      active: true,
      showOnHome: defaultShowOnHome(c.slug),
    })
    changed = true
  }
  // Troca fotos antigas (MitiendaNube) pelas fotos locais da Verissimo
  for (const cat of db.categories) {
    const seed = seedCategories.find((c) => c.slug === cat.slug)
    const localImg = seed?.image || localCategoryImage(String(cat.slug))
    if (!cat.image || isLegacyForeignImage(cat.image)) {
      cat.image = localImg
      changed = true
    }
  }

  for (const p of db.products) {
    const cleaned = stripLegacyImages(p.images)
    if (cleaned.length !== (p.images?.length ?? 0)) {
      p.images = cleaned
      changed = true
    }
  }

  const acessorios = db.categories.find((c) => c.slug === 'acessorios')
  const seed = seedCategories.find((c) => c.slug === 'acessorios')
  if (acessorios && seed) {
    if (acessorios.description !== seed.description) {
      acessorios.description = seed.description
      acessorios.name = seed.name
      changed = true
    }
    if (acessorios.showOnHome !== false) {
      acessorios.showOnHome = false
      changed = true
    }
    if (!acessorios.active) {
      acessorios.active = true
      changed = true
    }
  }
  return changed
}

/** Corrige slug inválido ou erro grosseiro — não troca categoria escolhida no admin */
function reconcileProductCategories(db: AdminDatabase): boolean {
  let changed = false
  for (const p of db.products) {
    const next = normalizeProductCategory({
      name: p.name,
      slug: p.slug,
      description: p.description,
      category: String(p.category),
    })
    if (next !== p.category) {
      p.category = next
      p.updatedAt = now()
      changed = true
    }
  }
  return changed
}

function toAdminProduct(p: (typeof seedProducts)[0], index: number): AdminProduct {
  const cost = Math.round(p.price * 0.42)
  return {
    id: p.id,
    slug: p.slug,
    sku: `VP-${String(index + 1).padStart(4, '0')}`,
    name: p.name,
    shortDescription: p.description.slice(0, 120) + '...',
    description: p.description,
    category: p.category,
    brand: 'Verissimo Pratas',
    price: p.price,
    salePrice: p.salePrice,
    costPrice: cost,
    images: p.images,
    badge: p.badge,
    rating: p.rating,
    reviewCount: p.reviewCount,
    stock: p.inStock ? 1 : 0,
    minStock: 0,
    trackStock: true,
    inStock: p.inStock,
    material: p.material,
    silverType: 'Prata 925',
    warranty: p.warranty,
    care: p.care,
    shippingDays: p.shippingDays,
    sizes: resolveProductSizes(p.category, p.sizes),
    seoTitle: `${p.name} | Verissimo Pratas 925`,
    seoDescription: p.description.slice(0, 160),
    status: 'active',
    isNew: p.isNew,
    isFeatured: p.isFeatured,
    isOnSale: p.isOnSale,
    createdAt: now(),
    updatedAt: now(),
  }
}

function createSeedDatabase(): AdminDatabase {
  const adminProducts = seedProducts.map(toAdminProduct)

  const categories: AdminCategory[] = [
    ...seedCategories.map((c, i) => ({
      id: uid(),
      slug: c.slug,
      name: c.name,
      image: c.image,
      description: c.description,
      order: i,
      active: true,
      showOnHome: defaultShowOnHome(c.slug),
    })),
    {
      id: uid(),
      slug: 'promocoes',
      name: 'Promoções',
      image: seedCategories[0].image,
      description: 'Peças em oferta especial',
      order: seedCategories.length,
      active: true,
      showOnHome: false,
    },
  ]

  const customers = [
    { id: uid(), name: 'Camila Ribeiro', email: 'camila@email.com', phone: '(19) 99999-1234', cpf: '123.456.789-00', totalOrders: 0, totalSpent: 0, lastPurchase: '', createdAt: daysAgo(90) },
    { id: uid(), name: 'Juliana Martins', email: 'juliana@email.com', phone: '(19) 98888-5678', totalOrders: 0, totalSpent: 0, lastPurchase: '', createdAt: daysAgo(120) },
    { id: uid(), name: 'Fernanda Lima', email: 'fernanda@email.com', phone: '(19) 97777-9012', totalOrders: 0, totalSpent: 0, lastPurchase: '', createdAt: daysAgo(60) },
  ]

  const orders: Order[] = []

  return {
    products: adminProducts,
    categories,
    orders,
    customers,
    coupons: [
      { id: uid(), code: 'VERISSIMO10', type: 'percentual', value: 10, minPurchase: 100, usageLimit: 100, usageCount: 0, startsAt: daysAgo(30), expiresAt: daysFromNow(60), active: true },
      { id: uid(), code: 'PRATA15', type: 'percentual', value: 15, minPurchase: 200, usageLimit: 50, usageCount: 0, startsAt: daysAgo(10), expiresAt: daysFromNow(20), active: true },
    ],
    reviews: [],
    transactions: [],
    payables: [],
    receivables: [],
    inventoryMovements: [],
    adminUsers: [
      { id: uid(), name: 'Administrador', email: import.meta.env.VITE_ADMIN_EMAIL || 'verissimopratass@gmail.com', role: 'administrador', active: true, createdAt: now() },
      { id: uid(), name: 'Gerente Loja', email: 'gerente@verissimopratas.com.br', role: 'gerente', active: true, createdAt: now() },
      { id: uid(), name: 'Editor Conteúdo', email: 'editor@verissimopratas.com.br', role: 'editor', active: true, createdAt: now() },
    ],
    settings: {
      storeName: 'Verissimo Pratas 925',
      logo: '',
      favicon: '/favicon.svg',
      email: 'verissimopratass@gmail.com',
      phone: '(35) 99124-0681',
      whatsapp: '5535991240681',
      // link oficial: api.whatsapp.com/message/UJC2GNIKLZX4K1
      address: 'Boa Esperança — Brasil',
      instagram: '@verissimopratas',
      facebook: 'verissimopratas',
      tiktok: '@verissimopratas',
      freeShippingMin: 499,
      minOrder: 0,
      maxInstallments: 6,
      heroTitle: 'Elegância que permanece.',
      heroSubtitle: 'Descubra peças em prata pensadas para transformar momentos em memórias.',
      heroImage: '',
    },
    auditLog: [],
  }
}

function daysAgo(n: number) {
  const d = new Date()
  d.setDate(d.getDate() - n)
  return d.toISOString()
}

function daysFromNow(n: number) {
  const d = new Date()
  d.setDate(d.getDate() + n)
  return d.toISOString().split('T')[0]
}

export function getDatabase(): AdminDatabase {
  const raw = localStorage.getItem(STORAGE_KEY)
  if (raw) {
    try {
      const db = JSON.parse(raw) as AdminDatabase
      db.categories = (db.categories ?? []).map(migrateCategory)
      if (!db.settings.heroImage) db.settings.heroImage = ''
      if (ensureSeedCategories(db) || reconcileProductCategories(db)) saveDatabase(db)
      return db
    } catch {
      /* fall through */
    }
  }
  const db = createSeedDatabase()
  saveDatabase(db)
  return db
}

export function saveDatabase(db: AdminDatabase): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(db))
  } catch (e) {
    // Navegador sem espaço (fotos grandes em data URL): não perder o que foi digitado em silêncio.
    console.error('Falha ao gravar no navegador', e)
    if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('verissimo-storage-full'))
  }
}

// ─── Pendências de envio ao servidor ───
// Enquanto houver alteração local que o servidor ainda não recebeu, a flag fica ligada.
// Ela sobrevive a recarregar a página, e o painel tenta enviar de novo sozinho.
const PENDING_PUBLISH_KEY = 'verissimo-pending-publish'
export const PENDING_PUBLISH_EVENT = 'verissimo-pending-publish-changed'

export function hasPendingPublish(): boolean {
  try {
    return localStorage.getItem(PENDING_PUBLISH_KEY) === '1'
  } catch {
    return false
  }
}

function setPendingPublish(value: boolean): void {
  try {
    if (value) localStorage.setItem(PENDING_PUBLISH_KEY, '1')
    else localStorage.removeItem(PENDING_PUBLISH_KEY)
  } catch {
    /* sem storage: segue sem a flag */
  }
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(PENDING_PUBLISH_EVENT))
}

let pendingRetryStarted = false
/** Chamar uma vez no painel admin: reenvia pendências ao voltar a conexão e a cada 30s. */
export function startPendingPublishRetry(): void {
  if (pendingRetryStarted || typeof window === 'undefined') return
  pendingRetryStarted = true
  const retry = () => {
    if (hasPendingPublish() && isAdminLoggedIn()) void publishCatalogToServer()
  }
  window.addEventListener('online', retry)
  window.setInterval(retry, 30_000)
  window.addEventListener('beforeunload', (e) => {
    if (hasPendingPublish()) {
      e.preventDefault()
      e.returnValue = ''
    }
  })
}

export function addAudit(action: string, entity: string, entityId: string, details: string): void {
  const db = getDatabase()
  const session = getSession()
  db.auditLog.unshift({
    id: uid(),
    adminId: session?.userId ?? 'system',
    adminName: session?.name ?? 'Sistema',
    action,
    entity,
    entityId,
    details,
    createdAt: now(),
  })
  if (db.auditLog.length > 200) db.auditLog = db.auditLog.slice(0, 200)
  saveDatabase(db)
}

// ─── Products ───

export function getAdminProducts(): AdminProduct[] {
  return getDatabase().products.filter((p) => p.status !== 'archived')
}

export function getAdminProduct(id: string): AdminProduct | undefined {
  return getDatabase().products.find((p) => p.id === id)
}

function ensureUniqueProductSlug(db: AdminDatabase, product: AdminProduct): string {
  const base = (product.slug || product.name || 'produto')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'produto'
  let slug = base
  let n = 2
  while (db.products.some((p) => p.id !== product.id && p.slug === slug && p.status !== 'archived')) {
    slug = `${base}-${n}`
    n += 1
  }
  return slug
}

function readServerProductIds(): Set<string> {
  try {
    const raw = localStorage.getItem(SERVER_SNAPSHOT_KEY)
    if (!raw) return new Set()
    const ids = JSON.parse(raw) as unknown
    if (!Array.isArray(ids)) return new Set()
    return new Set(ids.filter((id): id is string => typeof id === 'string'))
  } catch {
    return new Set()
  }
}

function writeServerProductIds(products: AdminProduct[]): void {
  const ids = products.filter((p) => p.status !== 'archived').map((p) => p.id)
  localStorage.setItem(SERVER_SNAPSHOT_KEY, JSON.stringify(ids))
}

/** Produtos salvos neste aparelho que ainda não constam no catálogo do servidor */
export function getUnpublishedProductIds(): string[] {
  const serverIds = readServerProductIds()
  if (serverIds.size === 0) return []
  return getDatabase()
    .products.filter((p) => p.status !== 'archived' && !serverIds.has(p.id))
    .map((p) => p.id)
}

function mergeProductLists(local: AdminProduct[], remote: AdminProduct[]): AdminProduct[] {
  const map = new Map<string, AdminProduct>()
  for (const p of remote) {
    map.set(p.id, normalizeProductImages(p))
  }
  for (const p of local) {
    const norm = normalizeProductImages(p)
    const existing = map.get(p.id)
    if (!existing) {
      map.set(p.id, norm)
      continue
    }
    const localAt = String(norm.updatedAt ?? norm.createdAt ?? '')
    const remoteAt = String(existing.updatedAt ?? existing.createdAt ?? '')
    if (localAt > remoteAt) {
      map.set(p.id, { ...norm, stock: existing.stock, inStock: existing.inStock })
    }
  }
  return Array.from(map.values())
}

export function saveProduct(product: AdminProduct): AdminProduct {
  const db = getDatabase()
  const idx = db.products.findIndex((p) => p.id === product.id)
  if (!db.categories.some((category) => category.slug === String(product.category))) {
    throw new Error('Selecione uma categoria cadastrada antes de salvar o produto.')
  }
  product.slug = ensureUniqueProductSlug(db, product)
  product.category = normalizeProductCategory({
    name: product.name,
    slug: product.slug,
    description: product.description,
    category: String(product.category),
  })
  product.updatedAt = now()
  if (idx >= 0) {
    const old = db.products[idx]
    db.products[idx] = product
    if (old.price !== product.price) {
      addAudit('update', 'product', product.id, `Alterou o preço de ${product.name} de R$ ${old.price.toFixed(2)} para R$ ${product.price.toFixed(2)}`)
    }
  } else {
    product.createdAt = now()
    db.products.push(product)
    addAudit('create', 'product', product.id, `Criou o produto ${product.name}`)
  }
  saveDatabase(db)
  return product
}

/** Sobe fotos base64 e prepara dados do catálogo para publicação explícita. */
async function publishCatalogToServerNow(): Promise<{
  ok: boolean
  error?: string
  linkedImages?: number
  orphanImages?: number
}> {
  if (!isAdminLoggedIn()) {
    return {
      ok: false,
      error: 'Faça login de novo no admin para publicar no site (sessão expirada).',
    }
  }
  try {
    const db = getDatabase()
    const withUrls: AdminProduct[] = []
    for (const p of db.products) {
      const normalized = normalizeProductImages(p)
      const needsUpload = normalized.images.some((img) => img.startsWith('data:'))
      const withImages = needsUpload ? await ensurePublicImages(normalized) : normalized
      const stock = Math.max(0, Number(withImages.stock) || 0)
      // Preserva options/sizes explicitamente
      withUrls.push({
        ...withImages,
        stock,
        inStock: stock > 0,
        minStock: 0,
        options: withImages.options?.length ? withImages.options : undefined,
        sizes: withImages.sizes?.length ? withImages.sizes : undefined,
      })
    }
    db.products = withUrls
    saveDatabase(db)
    const categories = db.categories.map((c) => {
      const cat = migrateCategory(c)
      if (!cat.image || isLegacyForeignImage(cat.image)) {
        cat.image = localCategoryImage(String(cat.slug))
      }
      return cat
    })
    db.categories = categories
    saveDatabase(db)
    const pub = await pushCatalogToServer({
      products: withUrls,
      categories,
      settings: db.settings,
    })
    if (pub.ok) {
      setPendingPublish(false)
      await hydrateCatalogFromServer({ mergeLocal: true })
      writeServerProductIds(getDatabase().products.filter((p) => p.status !== 'archived'))
      return {
        ok: true,
        linkedImages: pub.linkedImages,
        orphanImages: pub.orphanImages,
      }
    }
    setPendingPublish(true)
    return {
      ok: false,
      error: 'Servidor não aceitou o catálogo. Suas alterações ficaram salvas neste navegador e serão reenviadas.',
    }
  } catch (e) {
    setPendingPublish(true)
    return { ok: false, error: e instanceof Error ? e.message : 'Erro ao publicar' }
  }
}

export function publishCatalogToServer(): Promise<{
  ok: boolean
  error?: string
  linkedImages?: number
  orphanImages?: number
}> {
  setPendingPublish(true)
  const publish = () => publishCatalogToServerNow()
  const current = catalogPublishQueue.then(publish, publish)
  catalogPublishQueue = current.then(() => undefined, () => undefined)
  return current
}

/** Baixa catálogo do servidor e atualiza o painel/vitrine local */
export async function hydrateCatalogFromServer(options?: {
  /** Só no painel admin: se o servidor estiver vazio, envia os produtos deste aparelho */
  pushIfEmpty?: boolean
  /** No admin: mantém produtos locais que ainda não foram publicados no servidor */
  mergeLocal?: boolean
}): Promise<boolean> {
  const remote = await fetchRemoteCatalog()
  if (!remote) return false

  const db = getDatabase()
  const hasRemote =
    remote.products.length > 0 ||
    remote.categories.length > 0 ||
    Boolean(remote.settings)

  if (hasRemote) {
    if (remote.products.length > 0) {
      writeServerProductIds(remote.products.map((p) => normalizeProductImages(p)))
      const mergeLocal = options?.mergeLocal !== false
      db.products = mergeLocal
        ? mergeProductLists(db.products, remote.products)
        : remote.products.map((p) => normalizeProductImages(p))
    }
    if (remote.categories.length > 0) {
      db.categories = remote.categories.map(migrateCategory)
    }
    if (remote.settings) {
      db.settings = { ...db.settings, ...remote.settings }
    }
    const categoriesAdded = ensureSeedCategories(db)
    reconcileProductCategories(db)
    saveDatabase(db)
    if (categoriesAdded && options?.pushIfEmpty) {
      void publishCatalogToServer()
    }
    return true
  }

  if (options?.pushIfEmpty && db.products.length > 0) {
    const result = await publishCatalogToServer()
    return result.ok
  }
  return false
}

export function deleteProduct(id: string): void {
  const db = getDatabase()
  const p = db.products.find((x) => x.id === id)
  db.products = db.products.filter((x) => x.id !== id)
  saveDatabase(db)
  if (p) addAudit('delete', 'product', id, `Excluiu o produto ${p.name}`)
  void publishCatalogToServer()
}

export function archiveProduct(id: string): void {
  const db = getDatabase()
  const p = db.products.find((x) => x.id === id)
  if (p) { p.status = 'archived'; p.updatedAt = now(); saveDatabase(db); addAudit('archive', 'product', id, `Arquivou ${p.name}`) }
}

export async function duplicateProduct(id: string): Promise<AdminProduct> {
  const original = getAdminProduct(id)!
  const copy: AdminProduct = {
    ...original,
    id: uid(),
    slug: original.slug + '-copia-' + Date.now(),
    sku: original.sku + '-CP',
    name: original.name + ' (Cópia)',
    status: 'draft',
    createdAt: now(),
    updatedAt: now(),
  }
  const saved = saveProduct(copy)
  const published = await publishCatalogToServer()
  if (!published.ok) console.warn('Produto duplicado localmente, mas a publicacao falhou.')
  return saved
}

export function bulkUpdateProducts(ids: string[], updates: Partial<AdminProduct>): void {
  const db = getDatabase()
  db.products = db.products.map((p) =>
    ids.includes(p.id) ? { ...p, ...updates, updatedAt: now() } : p
  )
  saveDatabase(db)
  addAudit('bulk_update', 'product', ids.join(','), `Atualização em massa de ${ids.length} produtos`)
  void publishCatalogToServer()
}

// ─── Orders ───

export function getOrders(): Order[] {
  return getDatabase().orders.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
}

export function getOrder(id: string): Order | undefined {
  return getDatabase().orders.find((o) => o.id === id)
}

export function updateOrderStatus(id: string, status: OrderStatus): void {
  const db = getDatabase()
  const o = db.orders.find((x) => x.id === id)
  if (o) { o.status = status; o.updatedAt = now(); saveDatabase(db); addAudit('update', 'order', id, `Alterou status do pedido ${o.orderNumber} para ${status}`) }
}

// ─── Dashboard ───

export function getDashboardStats(): DashboardStats {
  const db = getDatabase()
  const today = new Date().toDateString()
  const monthStart = new Date(new Date().getFullYear(), new Date().getMonth(), 1)

  const paidOrders = db.orders.filter((o) => o.paymentStatus === 'pago')
  const todayOrders = paidOrders.filter((o) => new Date(o.createdAt).toDateString() === today)
  const monthOrders = paidOrders.filter((o) => new Date(o.createdAt) >= monthStart)

  const salesToday = todayOrders.reduce((s, o) => s + o.total, 0)
  const salesMonth = monthOrders.reduce((s, o) => s + o.total, 0)
  const avgTicket = paidOrders.length ? paidOrders.reduce((s, o) => s + o.total, 0) / paidOrders.length : 0
  const lowStock = db.products.filter(
    (p) => p.status === 'active' && Number(p.stock) <= 0
  ).length

  const costs = monthOrders.reduce((s, o) => {
    return s + o.items.reduce((cs, item) => {
      const prod = db.products.find((p) => p.id === item.productId)
      return cs + (prod?.costPrice ?? 0) * item.quantity
    }, 0)
  }, 0)

  const expenses = db.transactions.filter((t) => t.type === 'saida' && new Date(t.date) >= monthStart).reduce((s, t) => s + t.amount, 0)

  return {
    salesToday,
    salesMonth,
    ordersCount: paidOrders.length,
    avgTicket,
    productsCount: db.products.filter((p) => p.status === 'active').length,
    lowStockCount: lowStock,
    salesTodayChange: 0,
    salesMonthChange: 0,
    ordersChange: 0,
    ticketChange: 0,
    grossRevenue: salesMonth,
    netRevenue: salesMonth - costs - expenses,
    costs,
    profit: salesMonth - costs - expenses,
    expenses,
  }
}

export function getSalesChart(days: number): SalesChartPoint[] {
  const db = getDatabase()
  const points: SalesChartPoint[] = []
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date()
    d.setDate(d.getDate() - i)
    const dateStr = d.toISOString().split('T')[0]
    const dayOrders = db.orders.filter(
      (o) => o.paymentStatus === 'pago' && o.createdAt.startsWith(dateStr)
    )
    points.push({
      date: dateStr,
      label: d.toLocaleDateString('pt-BR', { day: '2-digit', month: days > 30 ? 'short' : '2-digit' }),
      revenue: dayOrders.reduce((s, o) => s + o.total, 0),
      orders: dayOrders.length,
    })
  }
  return points
}

export function getTopProducts(limit = 5): TopProduct[] {
  const db = getDatabase()
  const map = new Map<string, { qty: number; rev: number }>()
  db.orders.filter((o) => o.paymentStatus === 'pago').forEach((o) => {
    o.items.forEach((item) => {
      const cur = map.get(item.productId) ?? { qty: 0, rev: 0 }
      cur.qty += item.quantity
      cur.rev += item.unitPrice * item.quantity
      map.set(item.productId, cur)
    })
  })
  return [...map.entries()]
    .map(([productId, data], i) => {
      const p = db.products.find((x) => x.id === productId)!
      return { rank: i + 1, productId, name: p?.name ?? '—', image: p?.images[0] ?? '', category: p?.category ?? '', quantitySold: data.qty, revenue: data.rev }
    })
    .sort((a, b) => b.revenue - a.revenue)
    .slice(0, limit)
    .map((p, i) => ({ ...p, rank: i + 1 }))
}

// ─── Inventory ───

export function adjustStock(productId: string, delta: number, reason: string): void {
  const db = getDatabase()
  const p = db.products.find((x) => x.id === productId)
  if (!p) return
  const prev = p.stock
  p.stock = Math.max(0, Math.trunc(p.stock + delta))
  p.inStock = p.stock > 0
  p.updatedAt = now()
  db.inventoryMovements.unshift({
    id: uid(),
    productId,
    productName: p.name,
    type: delta > 0 ? 'entrada' : delta < 0 ? 'saida' : 'ajuste',
    quantity: Math.abs(delta),
    previousStock: prev,
    newStock: p.stock,
    reason,
    adminName: getSession()?.name ?? 'Admin',
    createdAt: now(),
  })
  saveDatabase(db)
  void updateRemoteProductInventory(productId, p.stock).then((ok) => {
    if (!ok) console.warn('Falha ao sincronizar ajuste de estoque com o servidor.')
  })
}

export function setStock(productId: string, quantity: number, reason: string): void {
  const db = getDatabase()
  const p = db.products.find((x) => x.id === productId)
  if (!p) return
  const prev = p.stock
  p.stock = Math.max(0, Math.trunc(quantity))
  p.inStock = p.stock > 0
  p.updatedAt = now()
  db.inventoryMovements.unshift({
    id: uid(),
    productId,
    productName: p.name,
    type: 'ajuste',
    quantity,
    previousStock: prev,
    newStock: p.stock,
    reason,
    adminName: getSession()?.name ?? 'Admin',
    createdAt: now(),
  })
  saveDatabase(db)
  void updateRemoteProductInventory(productId, p.stock).then((ok) => {
    if (!ok) console.warn('Falha ao sincronizar ajuste de estoque com o servidor.')
  })
}

// ─── Generic getters ───

export function getDb() { return getDatabase() }
export function saveDb(db: AdminDatabase) { saveDatabase(db) }

export function saveCategory(category: AdminCategory): AdminCategory {
  const db = getDatabase()
  const cat = migrateCategory({
    ...category,
    name: category.name.trim(),
    slug: category.slug.trim().toLowerCase().replace(/\s+/g, '-'),
  })
  if (!cat.id || !cat.name || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(cat.slug)) {
    throw new Error('Informe nome e slug válido para a categoria.')
  }
  if (db.categories.some((c) => c.id !== cat.id && c.slug === cat.slug)) {
    throw new Error('Já existe uma categoria com este slug.')
  }
  const idx = db.categories.findIndex((c) => c.id === cat.id)
  if (idx >= 0) {
    const oldSlug = db.categories[idx].slug
    if (oldSlug !== cat.slug) {
      db.products = db.products.map((product) =>
        product.category === oldSlug
          ? { ...product, category: cat.slug as AdminProduct['category'], updatedAt: now() }
          : product
      )
    }
    db.categories[idx] = cat
  }
  else db.categories.push(cat)
  saveDatabase(db)
  addAudit('update', 'category', cat.id, `Atualizou categoria ${cat.name}`)
  return cat
}

export function deleteCategory(id: string): void {
  const db = getDatabase()
  const cat = db.categories.find((c) => c.id === id)
  if (cat && db.products.some((product) => product.category === cat.slug)) {
    throw new Error('Esta categoria ainda tem produtos. Reassocie os produtos antes de excluí-la.')
  }
  if (cat && seedCategories.some((seed) => seed.slug === cat.slug)) {
    // Keep the stable category identity so seed reconciliation cannot recreate
    // it after deletion and historical product/category references stay valid.
    db.categories = db.categories.map((current) =>
      current.id === id ? { ...current, active: false, showOnHome: false } : current
    )
  } else {
    db.categories = db.categories.filter((c) => c.id !== id)
  }
  saveDatabase(db)
  if (cat) addAudit('delete', 'category', id, `Excluiu categoria ${cat.name}`)
}
