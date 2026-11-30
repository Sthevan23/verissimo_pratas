import type { CategorySlug } from '../types'
import { categorySlugMatchesFilter } from './categoryNav'

export function isPersonalizadosCategory(category: string): boolean {
  return category === 'personalizados' || category.startsWith('personalizados-')
}

/** Preserve the administrator's category choice; never infer it from product copy. */
export function normalizeProductCategory(input: {
  category: string
  name?: string
  slug?: string
  description?: string
}): CategorySlug {
  return String(input.category ?? '').trim().toLowerCase() as CategorySlug
}

/** Match the stored category slug against a category page or its family page. */
export function matchesStoreCategoryFilter(
  product: { category: string; isNew?: boolean },
  category: string
): boolean {
  if (category === 'novidades') return Boolean(product.isNew)
  return categorySlugMatchesFilter(product.category, category)
}

const PERSONALIZED_NAME_PATTERN = /personaliz|com nome|nome manuscrito|letr[ãa]o|com foto|com data|com dados/i
const MASCULINE_NAME_PATTERN = /masculin/i

/**
 * Aviso (não bloqueia) quando o nome do produto indica uma linha que a categoria não representa.
 * Evita que personalizados caiam em "Colares" e masculinos em "Pingentes", como aconteceu em 2026-11.
 */
export function categoryMismatchWarning(name: string, category: string): string | null {
  const cat = String(category ?? '').toLowerCase()
  if (PERSONALIZED_NAME_PATTERN.test(name) && !isPersonalizadosCategory(cat)) {
    return 'O nome parece personalizado (sob encomenda), mas a categoria não é de Personalizados. Na vitrine ele vai aparecer na lista comum.'
  }
  if (MASCULINE_NAME_PATTERN.test(name) && !cat.startsWith('masculinos')) {
    return 'O nome indica linha masculina, mas a categoria não é Masculinos. Ele vai aparecer na lista feminina.'
  }
  return null
}
