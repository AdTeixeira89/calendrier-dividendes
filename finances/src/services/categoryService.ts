import { doc, onSnapshot, orderBy, query, serverTimestamp, writeBatch } from 'firebase/firestore'
import { db } from '@/firebase/client'
import { householdCol } from '@/firebase/paths'
import type { Category, EntityInput } from '@/types'
import { DEFAULT_CATEGORIES } from '@/utils/defaultCategories'
import { PRO_CATEGORIES, findProCategory } from '@/utils/business'
import { findQuickCategory, quickCategoryId, type QuickCategory } from '@/utils/unclassified'
import { createItem, createItemOnce, deleteItem, updateItem } from './repository'

interface Actor {
  uid: string
}

/** Crée les catégories de dépenses par défaut pour un foyer tout juste créé. */
export function seedDefaultCategories(householdId: string, actor: Actor): void {
  const batch = writeBatch(db)
  DEFAULT_CATEGORIES.forEach((category, index) => {
    batch.set(doc(householdCol(householdId, 'categories')), {
      name: category.name,
      kind: category.kind,
      parentId: null,
      icon: category.icon,
      color: category.color,
      order: index,
      archived: false,
      householdId,
      createdBy: actor.uid,
      createdAt: serverTimestamp(),
      updatedBy: actor.uid,
      updatedAt: serverTimestamp(),
    })
  })
  void batch.commit()
}

export type CategoryInput = EntityInput<Category>

export function createCategory(householdId: string, data: CategoryInput, actor: Actor): Promise<string> {
  return createItem(householdId, 'categories', data, actor)
}

export function updateCategory(householdId: string, id: string, changes: Partial<CategoryInput>, actor: Actor): Promise<void> {
  return updateItem(householdId, 'categories', id, changes, actor)
}

export function deleteCategory(householdId: string, id: string, actor: Actor): Promise<void> {
  return deleteItem(householdId, 'categories', id, actor)
}

export function watchCategories(householdId: string, onChange: (categories: Category[]) => void, onError: (error: Error) => void): () => void {
  return onSnapshot(
    query(householdCol(householdId, 'categories'), orderBy('order', 'asc')),
    (snap) => onChange(snap.docs.map((d) => ({ id: d.id, ...d.data() }) as Category)),
    onError,
  )
}

/** Crée « Abonnements pro » et « Frais pro » si elles n'existent pas (identifiants fixes : jamais en double). */
export async function ensureProCategories(householdId: string, categories: Category[], actor: Actor): Promise<void> {
  for (const kind of ['subscription', 'other'] as const) {
    if (findProCategory(categories, kind)) continue
    const pro = PRO_CATEGORIES[kind]
    await createItemOnce(householdId, 'categories', pro.id, { name: pro.name, kind: 'expense', parentId: null, icon: pro.icon, color: pro.color, order: 997, archived: false }, actor)
  }
}

/** Crée la catégorie d'un raccourci de « À classer » si le foyer n'en a pas déjà une de ce nom (identifiant fixe : jamais en double). */
export async function ensureQuickCategory(householdId: string, quick: QuickCategory, categories: Category[], actor: Actor): Promise<void> {
  if (findQuickCategory(quick, categories)) return
  await createItemOnce(householdId, 'categories', quickCategoryId(quick.key), { name: quick.label, kind: 'expense', parentId: null, icon: quick.icon, color: quick.color, order: 996, archived: false }, actor)
}
